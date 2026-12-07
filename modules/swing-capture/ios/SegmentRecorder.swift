import AVFoundation
import UniformTypeIdentifiers

/**
 iOS rolling buffer: one AVAssetWriter encodes the whole session continuously into fragmented-MP4
 segments of about half a second (`.mpeg4AppleHLS` profile). Each segment is written to a small file
 as it arrives; the oldest are deleted.

 Why one writer: this used to be a new AVAssetWriter (so new encoders) every second, stitched at save
 time. On an iPad at 120 fps every join lost a frame or two and exactly one AAC packet (a 21 ms hole in
 the sound, heard as a click). Android keeps one encoder running for the same reason (EncodedRing).

 A clip's source is the writer's initialization segment followed by the media segments covering its
 window: a valid fragmented MP4 on one continuous timeline (Plan.write), which ClipExporter trims.

 Threads: everything runs on the capture queue except segment delivery. The writer calls its delegate
 on its own thread; the segment file is written there, then registered on the queue.
 */
final class SegmentRecorder: NSObject, AVAssetWriterDelegate {
  struct Segment {
    let url: URL
    /// Which writer made it: only segments of one writer can follow its initialization segment.
    let generation: Int
    /// Capture-clock seconds of the first video frame and the end of the last one.
    let start: Double
    let end: Double
  }

  /// A playable file made from segments. Capture-clock seconds of its first video frame and its end.
  struct Source {
    let url: URL
    let start: Double
    let end: Double
  }

  /// What a clip needs, picked on the queue; `write` does the file work and is safe anywhere
  /// (the files are held: see hold()).
  struct Plan {
    let initURL: URL
    let segments: [Segment]

    func write(to url: URL) throws -> Source {
      let fm = FileManager.default
      try? fm.removeItem(at: url)
      guard fm.createFile(atPath: url.path, contents: nil) else {
        throw CaptureException("Couldn't create the clip source")
      }
      let out = try FileHandle(forWritingTo: url)
      defer { try? out.close() }
      try out.write(contentsOf: Data(contentsOf: initURL))
      for segment in segments {
        try out.write(contentsOf: Data(contentsOf: segment.url))
      }
      return Source(url: url, start: segments.first?.start ?? 0, end: segments.last?.end ?? 0)
    }
  }

  private final class Writer {
    let writer: AVAssetWriter
    let video: AVAssetWriterInput
    let audio: AVAssetWriterInput?
    let generation: Int
    /// Capture-clock time of the first frame (the session start).
    let firstPts: CMTime
    var initURL: URL?
    /// Capture-clock seconds minus the writer's segment-report time, from the first media segment.
    var offset: Double?
    var frames = 0

    init(writer: AVAssetWriter, video: AVAssetWriterInput, audio: AVAssetWriterInput?, generation: Int, firstPts: CMTime) {
      self.writer = writer
      self.video = video
      self.audio = audio
      self.generation = generation
      self.firstPts = firstPts
    }
  }

  /// Segment length the writer aims for; it cuts at the next keyframe after it (keyframes every 0.5 s).
  static let segmentInterval = 0.5

  private let dir: URL
  private let queue: DispatchQueue
  private let videoSettings: [String: Any]
  private let audioSettings: [String: Any]?
  private let onSegment: (Segment) -> Void
  private let onError: (_ code: String, _ message: String) -> Void

  private(set) var segments: [Segment] = []
  private var current: Writer?
  /// Writers by identity, for the delegate (queue only).
  private var writers: [ObjectIdentifier: Writer] = [:]
  private var generation = 0
  private var stopped = false
  /// Out of storage: nothing more is written until the engine makes a new recorder.
  private var storageFull = false
  /// After a writer fails for another reason, the next one is tried no sooner than this (not every frame).
  private var retryAfter = -Double.infinity
  /// Writers whose finishWriting hasn't called back yet.
  private var finishing = 0
  /// Exports reading our files (see hold()); the directory outlives stop() until they're done.
  private var holds = 0
  private var discarded = false
  /// stop(keeping:)'s callback, delivered once the writer has finished.
  private var flushed: (([Segment]) -> Void)?
  /// Frames the writer wasn't ready for (encoder behind) since takeNotReadyFrames().
  private var notReadyFrames = 0

  init(
    dir: URL,
    queue: DispatchQueue,
    videoSettings: [String: Any],
    audioSettings: [String: Any]?,
    onSegment: @escaping (Segment) -> Void,
    onError: @escaping (_ code: String, _ message: String) -> Void
  ) {
    self.dir = dir
    self.queue = queue
    self.videoSettings = videoSettings
    self.audioSettings = audioSettings
    self.onSegment = onSegment
    self.onError = onError
    super.init()
    try? FileManager.default.removeItem(at: dir)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  }

  func appendVideo(_ sample: CMSampleBuffer, time: Double) {
    guard !stopped, !storageFull else { return }
    if let w = current, w.writer.status == .failed {
      current = nil
      writerFailed(w.writer.error, at: time)
      if storageFull { return }
    }
    if current == nil, time >= retryAfter {
      current = makeWriter(startingAt: sample, time: time)
    }
    guard let w = current, w.writer.status == .writing else { return }
    if w.video.isReadyForMoreMediaData {
      if w.video.append(sample) { w.frames += 1 }
    } else {
      notReadyFrames += 1
    }
  }

  func appendAudio(_ sample: CMSampleBuffer, time: Double) {
    guard !stopped, !storageFull, let w = current, w.writer.status == .writing,
          time >= w.firstPts.seconds, let input = w.audio, input.isReadyForMoreMediaData
    else { return }
    input.append(sample)
  }

  /// Frames dropped because the writer wasn't ready, since the last call.
  func takeNotReadyFrames() -> Int {
    defer { notReadyFrames = 0 }
    return notReadyFrames
  }

  /// Deletes segments that ended before `cutoff` (capture-clock seconds), and the initialization
  /// segments of earlier writers once none of their segments are left.
  func prune(before cutoff: Double) {
    var removed = false
    while let first = segments.first, first.end < cutoff {
      segments.removeFirst()
      try? FileManager.default.removeItem(at: first.url)
      removed = true
    }
    guard removed else { return }
    for (key, w) in writers where w !== current && !segments.contains(where: { $0.generation == w.generation }) {
      if w.writer.status != .writing {
        if let url = w.initURL { try? FileManager.default.removeItem(at: url) }
        writers[key] = nil
      }
    }
  }

  /// The segments covering [start, end] from one writer (the one holding `end`; a window across a
  /// writer restart keeps only the newer part), or nil if there's nothing to make a clip from.
  func plan(from start: Double, to end: Double) -> Plan? {
    let overlapping = segments.filter { $0.end > start && $0.start < end }
    guard let last = overlapping.last,
          let w = writers.values.first(where: { $0.generation == last.generation }),
          let initURL = w.initURL
    else { return nil }
    return Plan(initURL: initURL, segments: overlapping.filter { $0.generation == last.generation })
  }

  /// Where a clip's source file goes: inside our folder, so it's cleaned up with it.
  func sourceURL(for id: String) -> URL {
    dir.appendingPathComponent("\(id)-source.mp4")
  }

  /// An export is reading our files: keep them (and the directory) until the matching release().
  func hold() {
    holds += 1
  }

  func release() {
    holds = max(0, holds - 1)
    discardIfDone()
  }

  /// Stops recording and deletes the segments (once no export holds them).
  func stop() {
    guard !stopped else { return }
    stopped = true
    if let w = current, w.writer.status == .writing { w.writer.cancelWriting() }
    current = nil
    discardIfDone()
  }

  /// Stops recording but finishes the writer (its last, partial segment is delivered), then calls `done`
  /// (on the queue) with every segment. Holds the files for the caller, who calls release() when done.
  func stop(keeping done: @escaping ([Segment]) -> Void) {
    guard !stopped else {
      queue.async { done([]) }
      return
    }
    stopped = true
    holds += 1
    flushed = done
    if let w = current { finish(w) }
    current = nil
    deliverFlushIfDone()
  }

  // MARK: - AVAssetWriterDelegate (the writer's thread)

  func assetWriter(
    _ writer: AVAssetWriter,
    didOutputSegmentData segmentData: Data,
    segmentType: AVAssetSegmentType,
    segmentReport: AVAssetSegmentReport?
  ) {
    let url = dir.appendingPathComponent("\(segmentType == .initialization ? "init" : "seg")-\(UUID().uuidString).m4s")
    let written: Bool
    do {
      try segmentData.write(to: url)
      written = true
    } catch {
      written = false
      queue.async {
        // A full disk stops recording (reported once); anything else loses just this segment.
        if Storage.isFull(error, at: self.dir) {
          self.writerFailed(error, at: -Double.infinity)
        } else {
          NSLog("SwingCapture: couldn't write a segment: \(error)")
        }
      }
    }
    let video = segmentReport?.trackReports.first { $0.mediaType == .video }
    queue.async {
      guard written, !self.discarded, let w = self.writers[ObjectIdentifier(writer)] else {
        try? FileManager.default.removeItem(at: url)
        return
      }
      if segmentType == .initialization {
        w.initURL = url
        return
      }
      guard let video, video.earliestPresentationTimeStamp.isNumeric, video.duration.isNumeric else {
        try? FileManager.default.removeItem(at: url)
        return
      }
      let reported = video.earliestPresentationTimeStamp.seconds
      // The first segment starts with the first frame appended, whatever timeline the writer reports in.
      let offset = w.offset ?? (w.firstPts.seconds - reported)
      w.offset = offset
      let segment = Segment(
        url: url,
        generation: w.generation,
        start: reported + offset,
        end: reported + offset + video.duration.seconds
      )
      self.segments.append(segment)
      if !self.stopped { self.onSegment(segment) }
    }
  }

  // MARK: - Private

  private func makeWriter(startingAt sample: CMSampleBuffer, time: Double) -> Writer? {
    let writer = AVAssetWriter(contentType: UTType.mpeg4Movie)
    writer.outputFileTypeProfile = .mpeg4AppleHLS
    writer.preferredOutputSegmentInterval = CMTime(seconds: Self.segmentInterval, preferredTimescale: 600)
    let pts = CMSampleBufferGetPresentationTimeStamp(sample)
    writer.initialSegmentStartTime = pts
    writer.delegate = self

    let video = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
    video.expectsMediaDataInRealTime = true
    guard writer.canAdd(video) else {
      writerFailed(nil, at: time)
      return nil
    }
    writer.add(video)

    var audio: AVAssetWriterInput?
    if let settings = audioSettings {
      let input = AVAssetWriterInput(mediaType: .audio, outputSettings: settings)
      input.expectsMediaDataInRealTime = true
      if writer.canAdd(input) {
        writer.add(input)
        audio = input
      }
    }

    guard writer.startWriting() else {
      writerFailed(writer.error, at: time)
      return nil
    }
    writer.startSession(atSourceTime: pts)
    generation += 1
    let w = Writer(writer: writer, video: video, audio: audio, generation: generation, firstPts: pts)
    writers[ObjectIdentifier(writer)] = w
    return w
  }

  /// A full disk is reported once and stops recording until the engine restarts it; anything else
  /// is retried a second later rather than on every frame.
  private func writerFailed(_ error: Error?, at time: Double) {
    if Storage.isFull(error, at: dir) {
      guard !storageFull else { return }
      storageFull = true
      NSLog("SwingCapture: storage full, recording paused: \(String(describing: error))")
      onError(Storage.fullCode, Storage.fullMessage)
    } else {
      NSLog("SwingCapture: segment writer failed: \(String(describing: error))")
      current = nil
      retryAfter = time + 1
    }
  }

  private func finish(_ w: Writer) {
    guard w.writer.status == .writing, w.frames > 0 else {
      if w.writer.status == .writing { w.writer.cancelWriting() }
      return
    }
    w.video.markAsFinished()
    w.audio?.markAsFinished()
    finishing += 1
    // Strong self: a recorder the engine has let go of must still collect its last segment. The
    // delegate's last segment is queued before this completion, so it's registered first.
    w.writer.finishWriting {
      self.queue.async {
        self.finishing -= 1
        if w.writer.status == .failed { NSLog("SwingCapture: segment writer failed to finish: \(String(describing: w.writer.error))") }
        self.deliverFlushIfDone()
        self.discardIfDone()
      }
    }
  }

  private func deliverFlushIfDone() {
    guard finishing == 0, let done = flushed else { return }
    flushed = nil
    let list = segments
    queue.async { done(list) }
  }

  /// After stop(): delete everything once the writer has finished and no export holds the files.
  private func discardIfDone() {
    guard stopped, !discarded, finishing == 0, holds == 0, flushed == nil else { return }
    discarded = true
    segments.removeAll()
    writers.removeAll()
    try? FileManager.default.removeItem(at: dir)
  }
}
