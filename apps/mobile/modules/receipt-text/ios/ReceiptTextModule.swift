import ExpoModulesCore
import ImageIO
import Vision

/// Reads print with Apple Vision, which runs on the phone, so the photo is not sent anywhere.
public final class ReceiptTextModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ReceiptText")

    AsyncFunction("readPieces") { (uri: URL) -> [[String: Any]] in
      guard let source = CGImageSourceCreateWithURL(uri as CFURL, nil),
        let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
      else { throw UnreadablePhoto() }
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
      let turned = (properties?[kCGImagePropertyOrientation] as? UInt32)
        .flatMap(CGImagePropertyOrientation.init(rawValue:))
      return try pieces(in: image, turned: turned ?? .up)
    }.runOnQueue(.global(qos: .userInitiated))
  }
}

private final class UnreadablePhoto: Exception, @unchecked Sendable {
  override var reason: String { "The photo could not be opened" }
}

/// In pixels of the upright photo with y down. The ends are the middles of the left and right edges.
private func pieces(in image: CGImage, turned: CGImagePropertyOrientation) throws -> [[String: Any]]
{
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  request.automaticallyDetectsLanguage = true
  try VNImageRequestHandler(cgImage: image, orientation: turned).perform([request])

  let sideways = turned.rawValue >= 5
  let width = Double(sideways ? image.height : image.width)
  let height = Double(sideways ? image.width : image.height)
  return (request.results ?? []).compactMap { box in
    guard let text = box.topCandidates(1).first?.string else { return nil }
    return [
      "text": text,
      "x0": (box.topLeft.x + box.bottomLeft.x) / 2 * width,
      "y0": (1 - (box.topLeft.y + box.bottomLeft.y) / 2) * height,
      "x1": (box.topRight.x + box.bottomRight.x) / 2 * width,
      "y1": (1 - (box.topRight.y + box.bottomRight.y) / 2) * height,
      "height": hypot(
        (box.topLeft.x - box.bottomLeft.x) * width, (box.topLeft.y - box.bottomLeft.y) * height),
    ]
  }
}
