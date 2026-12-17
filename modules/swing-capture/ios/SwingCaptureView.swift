import AVFoundation
import AVKit
import ExpoModulesCore
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// Live preview, letterboxed ("contain") so the golfer box maps 1:1 like on Android. Also turns the
/// volume buttons (and Bluetooth camera remotes) into a SAVE on iOS 17.2+.
///
/// The preview turns with the interface: phones are locked portrait by the JS, iPads rotate freely
/// (an iPad on a tripod is often mounted landscape). The engine is told the same rotation so clips,
/// thumbnails and the golfer-box motion thumbnail come out upright for how the device is held.
class SwingCaptureView: ExpoView {
  private let previewLayer = AVCaptureVideoPreviewLayer(session: CaptureEngine.shared.session)
  private var observers: [NSObjectProtocol] = []
  private var geometryObservation: NSKeyValueObservation?
  /// Any finger on the screen, anywhere in the app (the Capture tab stays mounted behind the others).
  private let touchWatcher = TouchWatcher { CaptureEngine.shared.noteTouch() }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backgroundColor = .black
    clipsToBounds = true
    previewLayer.videoGravity = .resizeAspect
    layer.addSublayer(previewLayer)

    if #available(iOS 17.2, *) {
      let volumeKeys = AVCaptureEventInteraction { event in
        if event.phase == .began {
          CaptureEngine.shared.trigger(.volumeKey)
        }
      }
      addInteraction(volumeKeys)
    }

    // The preview has no connection until the camera runs, so a rotation applied at layout before then
    // is lost (an iPad started in landscape showed a portrait preview, and saved tilted clips). Apply
    // it again whenever the camera starts or is reconfigured.
    let center = NotificationCenter.default
    for name in [AVCaptureSession.didStartRunningNotification, CaptureEngine.didArm] {
      observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        self?.applyRotation()
      })
    }
  }

  deinit {
    observers.forEach(NotificationCenter.default.removeObserver)
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    touchWatcher.view?.removeGestureRecognizer(touchWatcher)
    newWindow?.addGestureRecognizer(touchWatcher)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    // A 180° turn (one landscape to the other) keeps the bounds, so layoutSubviews doesn't run:
    // follow the scene's orientation itself.
    geometryObservation = window?.windowScene?.observe(\.effectiveGeometry, options: [.new]) { [weak self] _, _ in
      DispatchQueue.main.async { self?.applyRotation() }
    }
    applyRotation()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    previewLayer.frame = bounds
    // A quarter turn changes the bounds, so this runs for it (a half turn: see didMoveToWindow).
    applyRotation()
  }

  /// Degrees the camera frames turn clockwise to be upright on screen, from the interface orientation.
  private func applyRotation() {
    // VERIFY: the scene's interfaceOrientation is already the new one when layoutSubviews runs after
    // a rotation (it is for full-screen apps; iOS 17's AVCaptureDevice.RotationCoordinator follows
    // the device instead, which is wrong for a portrait-locked phone on its side).
    // Off screen (being torn down or not yet shown) there's no scene to ask: keep the last rotation.
    guard let orientation = window?.windowScene?.interfaceOrientation else { return }
    let angle: Int
    switch orientation {
    case .landscapeRight: angle = 0
    case .landscapeLeft: angle = 180
    case .portraitUpsideDown: angle = 270
    default: angle = 90
    }
    CaptureEngine.shared.setPreviewRotation(angle)
    guard let connection = previewLayer.connection else { return }
    if #available(iOS 17.0, *) {
      // The front camera's preview is mirrored by the layer (like a mirror), and its landscapes are swapped.
      let turn = CaptureEngine.shared.isFront ? Orientation.frontRotation(angle) : angle
      if connection.isVideoRotationAngleSupported(CGFloat(turn)) { connection.videoRotationAngle = CGFloat(turn) }
    } else if connection.isVideoOrientationSupported {
      // videoOrientation allows for which camera it is by itself.
      // VERIFY: landscapeRight (home button on the right) is the 0° case for the back camera.
      switch angle {
      case 0: connection.videoOrientation = .landscapeRight
      case 180: connection.videoOrientation = .landscapeLeft
      case 270: connection.videoOrientation = .portraitUpsideDown
      default: connection.videoOrientation = .portrait
      }
    }
  }
}

/**
 Reports every touch on the window it's attached to and never recognises, so it can't cancel, delay or
 steal a touch from the views underneath. The microphone hears screen taps (-30 to -50 dB), so the
 engine ignores impact sounds for a moment after one, like Android's window touch hook.
 */
private final class TouchWatcher: UIGestureRecognizer, UIGestureRecognizerDelegate {
  private let onTouch: () -> Void

  init(onTouch: @escaping () -> Void) {
    self.onTouch = onTouch
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesBegan = false
    delaysTouchesEnded = false
    delegate = self
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    onTouch()
    state = .failed
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    true
  }
}
