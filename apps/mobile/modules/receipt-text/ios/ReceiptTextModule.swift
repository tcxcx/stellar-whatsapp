import ExpoModulesCore
import ImageIO
import Vision

/// Reads print with Apple Vision, which runs on the phone, so the photo is not sent anywhere.
public final class ReceiptTextModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ReceiptText")

    AsyncFunction("readRows") { (uri: URL) -> [String] in
      guard let source = CGImageSourceCreateWithURL(uri as CFURL, nil),
        let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
      else { throw UnreadablePhoto() }
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
      let turned = (properties?[kCGImagePropertyOrientation] as? UInt32)
        .flatMap(CGImagePropertyOrientation.init(rawValue:))
      return try rows(in: image, turned: turned ?? .up)
    }.runOnQueue(.global(qos: .userInitiated))
  }
}

private final class UnreadablePhoto: Exception, @unchecked Sendable {
  override var reason: String { "The photo could not be opened" }
}

private struct Piece {
  let x: Double
  let y: Double
  let height: Double
  let text: String
}

/// Vision finds a name and its price as separate pieces, so pieces at one height are joined into a row.
private func rows(in image: CGImage, turned: CGImagePropertyOrientation) throws -> [String] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  request.automaticallyDetectsLanguage = true
  try VNImageRequestHandler(cgImage: image, orientation: turned).perform([request])

  let sideways = turned.rawValue >= 5
  let width = Double(sideways ? image.height : image.width)
  let height = Double(sideways ? image.width : image.height)
  let seen = request.results ?? []
  // A bill is rarely straight in a photo. The middle slope of the longer pieces says how far to turn it.
  let slopes = seen.filter { $0.boundingBox.width > 0.12 }
    .map {
      atan2(($0.topRight.y - $0.topLeft.y) * height, ($0.topRight.x - $0.topLeft.x) * width)
    }
    .sorted()
  let tilt = slopes.isEmpty ? 0 : slopes[slopes.count / 2]
  let pieces = seen.compactMap { box -> Piece? in
    guard let text = box.topCandidates(1).first?.string else { return nil }
    let x = (box.topLeft.x + box.bottomLeft.x) / 2 * width
    let y = (box.topLeft.y + box.bottomLeft.y) / 2 * height
    return Piece(
      x: x * cos(tilt) + y * sin(tilt),
      y: y * cos(tilt) - x * sin(tilt),
      height: hypot(
        (box.topLeft.x - box.bottomLeft.x) * width, (box.topLeft.y - box.bottomLeft.y) * height),
      text: text)
  }
  var rows: [[Piece]] = []
  for piece in pieces.sorted(by: { $0.y > $1.y }) {
    if let last = rows.last?.last, abs(last.y - piece.y) < min(last.height, piece.height) * 0.55 {
      rows[rows.count - 1].append(piece)
    } else {
      rows.append([piece])
    }
  }
  return rows.map { $0.sorted { $0.x < $1.x }.map(\.text).joined(separator: "  ") }
}
