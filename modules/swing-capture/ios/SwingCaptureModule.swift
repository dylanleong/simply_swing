import AVFoundation
import ExpoModulesCore

/// JS bridge for the iOS capture engine; API matches src/SwingCaptureModule.ts and the Android module.
public class SwingCaptureModule: Module, CaptureEngineListener {
  private var engine: CaptureEngine { CaptureEngine.shared }

  public func definition() -> ModuleDefinition {
    Name("SwingCapture")

    Events(
      "onStateChange",
      "onTrigger",
      "onClipReady",
      "onSound",
      "onMotion",
      "onExposure",
      "onWatchStatus",
      "onWristSwing",
      "onThermalDowngrade",
      "onPeerStatus",
      "onPeersFound",
      "onAngleReady",
      "onError"
    )

    OnCreate {
      CaptureEngine.shared.listener = self
    }

    OnDestroy {
      CaptureEngine.shared.stop()
      // Don't leave a listener advertising (or a link pinging) after the JS side is gone.
      CaptureEngine.shared.peers.stop()
      if CaptureEngine.shared.listener === self { CaptureEngine.shared.listener = nil }
    }

    AsyncFunction("getPermissionsAsync") { () -> [String: Any] in
      Self.permissionResponse()
    }

    AsyncFunction("requestPermissionsAsync") { () async -> [String: Any] in
      if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
        _ = await AVCaptureDevice.requestAccess(for: .video)
      }
      if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
        _ = await AVCaptureDevice.requestAccess(for: .audio)
      }
      return Self.permissionResponse()
    }

    AsyncFunction("getCapabilitiesAsync") { (camera: String?) -> [String: Any] in
      let fps = self.engine.supportedFps(front: camera == "front")
      var volumeKeys = false
      if #available(iOS 17.2, *) { volumeKeys = true }
      return ["supportedFps": fps, "highSpeed": fps.contains { $0 >= 120 }, "volumeKeyTrigger": volumeKeys]
    }

    AsyncFunction("startAsync") { (config: CaptureConfigRecord) in
      self.engine.start(config.toConfig())
    }

    AsyncFunction("stopAsync") {
      self.engine.stop()
    }

    Function("trigger") { (source: String) -> Bool in
      guard let trigger = TriggerSource(rawValue: source) else {
        throw CaptureException("Unknown trigger source: \(source)")
      }
      return self.engine.trigger(trigger)
    }

    Function("setAutoTrigger") { (enabled: Bool) in
      self.engine.autoTrigger = enabled
    }

    Function("setImpactTrigger") { (enabled: Bool) in
      self.engine.impactTrigger = enabled
    }

    Function("setStandby") { (on: Bool) in
      self.engine.setStandby(on)
    }

    Function("setRoi") { (roi: RoiRecord) in
      self.engine.setRoi(roi.toRoi())
    }

    AsyncFunction("exportSlowMotionAsync") { (uri: String, factor: Int) async throws -> String in
      guard let source = URL(string: uri), source.isFileURL else {
        throw CaptureException("Not a file URI: \(uri)")
      }
      try ClipExporter.checkSlowMotionFactor(factor)
      let dir = SwingFiles.exportsDir
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      let output = dir.appendingPathComponent("\(source.deletingPathExtension().lastPathComponent)_slowmo_x\(factor).mp4")
      if !Self.isUpToDate(output, comparedTo: source) {
        try await ClipExporter.exportSlowMotion(source: source, factor: factor, to: output)
      }
      return output.absoluteString
    }

    AsyncFunction("exportSideBySideAsync") { (uri: String, angleUri: String, shiftMs: Double, factor: Int) async throws -> String in
      guard let main = URL(string: uri), main.isFileURL, let angle = URL(string: angleUri), angle.isFileURL else {
        throw CaptureException("Not a file URI: \(uri) / \(angleUri)")
      }
      try ClipExporter.checkSlowMotionFactor(factor)
      // Int(_: Double) traps on NaN / infinity; a shift beyond a minute is no alignment at all.
      guard shiftMs.isFinite, abs(shiftMs) <= 60_000 else {
        throw CaptureException("Bad angle shift: \(shiftMs) ms")
      }
      let dir = SwingFiles.exportsDir
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      // Both clips and the alignment are in the name: another pairing or a nudge makes a fresh export.
      let shiftUs = Int((shiftMs * 1000).rounded())
      let stems = "\(main.deletingPathExtension().lastPathComponent)_\(angle.deletingPathExtension().lastPathComponent)"
      let name = "\(stems)_sbs_\(shiftUs)_x\(factor).mp4"
      let output = dir.appendingPathComponent(name)
      if !Self.isUpToDate(output, comparedTo: main) || !Self.isUpToDate(output, comparedTo: angle) {
        try await ClipExporter.exportSideBySide(main: main, angle: angle, shiftSec: shiftMs / 1000, factor: factor, to: output)
      }
      return output.absoluteString
    }

    Function("startMainLink") {
      self.engine.peers.startMain()
    }

    Function("connectPeer") { (idOrAddress: String, code: String) in
      self.engine.peers.connect(idOrAddress, code: code)
    }

    Function("startCameraLink") { (view: String) in
      self.engine.peers.startCamera(view: view)
    }

    Function("stopPeerLink") {
      self.engine.peers.stop()
    }

    View(SwingCaptureView.self) {}
  }

  // MARK: - CaptureEngineListener

  func engineStateChanged(_ state: EngineState, format: [String: Any]?) {
    sendEvent("onStateChange", ["state": state.rawValue, "format": format])
  }

  func engineTriggered(_ source: TriggerSource, timeMs: Double) {
    sendEvent("onTrigger", ["source": source.rawValue, "tImpactMs": timeMs])
  }

  func engineClipReady(_ info: [String: Any?]) {
    sendEvent("onClipReady", info)
  }

  func engineHeardSound(levelDb: Double, minLevelDb: Double, accepted: Bool, reason: String?, motion: MotionGate.Verdict?) {
    sendEvent("onSound", [
      "levelDb": levelDb,
      "minLevelDb": minLevelDb,
      "accepted": accepted,
      "reason": reason,
      "motionPeak": motion?.peak,
      "motionThreshold": motion?.threshold,
    ])
  }

  func engineMotion(level: Double, threshold: Double) {
    sendEvent("onMotion", ["level": level, "threshold": threshold])
  }

  func engineExposure(shutterSec: Double, iso: Double?) {
    sendEvent("onExposure", ["shutterSec": shutterSec, "iso": iso])
  }

  func engineThermalDowngrade(from: Int, to: Int) {
    sendEvent("onThermalDowngrade", ["fromFps": from, "toFps": to])
  }

  func engineWatchStatus(connected: Bool, sensing: Bool) {
    sendEvent("onWatchStatus", ["connected": connected, "sensing": sensing])
  }

  func engineWristSwing(peakDps: Int, tempo: WristTempo?) {
    sendEvent("onWristSwing", [
      "peakDps": peakDps,
      "backswingMs": tempo?.backswingMs,
      "downswingMs": tempo?.downswingMs,
    ])
  }

  func enginePeerStatus(_ status: PeerLink.Status) {
    sendEvent("onPeerStatus", [
      "role": status.role.rawValue,
      "state": status.state,
      "peerName": status.peerName,
      "peerState": status.peerState,
      "syncMs": status.syncMs,
      "address": status.address,
      "code": status.code,
    ])
  }

  func enginePeersFound(_ peers: [PeerLink.PeerInfo]) {
    sendEvent("onPeersFound", [
      "peers": peers.map { peer -> [String: Any] in
        ["id": peer.id, "name": peer.name, "host": peer.host, "port": peer.port]
      },
    ])
  }

  func engineAngleReady(id: String) {
    sendEvent("onAngleReady", ["id": id])
  }

  func engineError(code: String, message: String) {
    sendEvent("onError", ["code": code, "message": message])
  }

  // MARK: - Helpers

  /// Same shape as expo-modules-core's PermissionResponse, for camera + microphone together.
  /// The camera is what's required: with the microphone refused the engine records video only (no
  /// impact trigger), so that still counts as granted. A microphone not asked yet keeps it undetermined
  /// so the request asks for both.
  private static func permissionResponse() -> [String: Any] {
    let video = AVCaptureDevice.authorizationStatus(for: .video)
    let audio = AVCaptureDevice.authorizationStatus(for: .audio)
    let granted = video == .authorized && audio != .notDetermined
    let undetermined = video == .notDetermined || audio == .notDetermined
    let status = granted ? "granted" : (undetermined ? "undetermined" : "denied")
    return ["status": status, "granted": granted, "canAskAgain": granted || undetermined, "expires": "never"]
  }

  private static func isUpToDate(_ output: URL, comparedTo source: URL) -> Bool {
    let fm = FileManager.default
    guard let out = try? fm.attributesOfItem(atPath: output.path)[.modificationDate] as? Date,
          let src = try? fm.attributesOfItem(atPath: source.path)[.modificationDate] as? Date
    else { return false }
    return out >= src
  }
}
