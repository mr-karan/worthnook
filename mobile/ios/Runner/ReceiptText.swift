import Flutter
import PhotosUI
import VisionKit
import Vision

/// Takes or picks a picture of a receipt and answers with the text on it. The picture never leaves this file.
final class ReceiptText: NSObject {
  private var answer: FlutterResult?

  init(messenger: FlutterBinaryMessenger) {
    super.init()
    FlutterMethodChannel(name: "worthnook/receipt", binaryMessenger: messenger).setMethodCallHandler { call, result in
      self.handle(call, result)
    }
  }

  private func handle(_ call: FlutterMethodCall, _ result: @escaping FlutterResult) {
    switch call.method {
    case "hasCamera":
      result(VNDocumentCameraViewController.isSupported)
    case "scan":
      let camera = VNDocumentCameraViewController()
      camera.delegate = self
      show(camera, result)
    case "choose":
      var wanted = PHPickerConfiguration()
      wanted.filter = .images
      let picker = PHPickerViewController(configuration: wanted)
      picker.delegate = self
      show(picker, result)
    #if targetEnvironment(simulator)
    // For tests. A simulator has no camera.
    case "read":
      answer = result
      read([UIImage(contentsOfFile: call.arguments as! String)!])
    #endif
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func show(_ screen: UIViewController, _ result: @escaping FlutterResult) {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    guard answer == nil, var top = scenes.flatMap(\.windows).first(where: \.isKeyWindow)?.rootViewController else {
      return result(FlutterError(code: "busy", message: nil, details: nil))
    }
    while let next = top.presentedViewController { top = next }
    answer = result
    // Without this, a swipe could close the screen with no answer.
    screen.isModalInPresentation = true
    top.present(screen, animated: true)
  }

  private func finish(_ value: Any?) {
    DispatchQueue.main.async {
      self.answer?(value)
      self.answer = nil
    }
  }

  private func read(_ pages: [UIImage]) {
    DispatchQueue.global(qos: .userInitiated).async {
      do {
        self.finish(try pages.map(Self.text).joined(separator: "\n"))
      } catch {
        self.finish(FlutterError(code: "unreadable", message: error.localizedDescription, details: nil))
      }
    }
  }

  /// The words of a picture, line by line. Vision returns a receipt's names and prices as separate columns, so words at the same height are joined again.
  private static func text(of image: UIImage) throws -> String {
    guard let picture = image.cgImage else { return "" }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    // Correction turns shop names and amounts into dictionary words.
    request.usesLanguageCorrection = false
    try VNImageRequestHandler(cgImage: picture, orientation: CGImagePropertyOrientation(image.imageOrientation)).perform([request])

    var lines: [[(box: CGRect, words: String)]] = []
    for found in (request.results ?? []).sorted(by: { $0.boundingBox.midY > $1.boundingBox.midY }) {
      guard let words = found.topCandidates(1).first?.string else { continue }
      if let first = lines.last?.first, abs(first.box.midY - found.boundingBox.midY) < min(first.box.height, found.boundingBox.height) / 2 {
        lines[lines.count - 1].append((found.boundingBox, words))
      } else {
        lines.append([(found.boundingBox, words)])
      }
    }
    return lines.map { $0.sorted { $0.box.minX < $1.box.minX }.map(\.words).joined(separator: "  ") }.joined(separator: "\n")
  }
}

extension ReceiptText: VNDocumentCameraViewControllerDelegate {
  func documentCameraViewController(_ camera: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
    camera.dismiss(animated: true)
    read((0..<scan.pageCount).map(scan.imageOfPage))
  }

  func documentCameraViewControllerDidCancel(_ camera: VNDocumentCameraViewController) {
    camera.dismiss(animated: true)
    finish(nil)
  }

  func documentCameraViewController(_ camera: VNDocumentCameraViewController, didFailWithError error: Error) {
    camera.dismiss(animated: true)
    finish(FlutterError(code: "no_camera", message: error.localizedDescription, details: nil))
  }
}

extension ReceiptText: PHPickerViewControllerDelegate {
  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    guard let chosen = results.first?.itemProvider else { return finish(nil) }
    chosen.loadObject(ofClass: UIImage.self) { image, error in
      if let image = image as? UIImage {
        self.read([image])
      } else {
        self.finish(FlutterError(code: "unreadable", message: error?.localizedDescription, details: nil))
      }
    }
  }
}

private extension CGImagePropertyOrientation {
  init(_ orientation: UIImage.Orientation) {
    self = switch orientation {
    case .up: .up
    case .upMirrored: .upMirrored
    case .down: .down
    case .downMirrored: .downMirrored
    case .left: .left
    case .leftMirrored: .leftMirrored
    case .right: .right
    case .rightMirrored: .rightMirrored
    @unknown default: .up
    }
  }
}
