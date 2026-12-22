import ExpoModulesCore
import ImageIO
import UniformTypeIdentifiers
import Vision

private enum ReceiptTextError: Error {
  case invalidImage
  case tooManyLines
}

public final class ReceiptTextModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MinteaReceiptText")

    Constant("available") { true }

    AsyncFunction("recognize") { (bytes: NativeArrayBuffer) -> [[String: Any]] in
      guard bytes.byteLength > 0, bytes.byteLength <= 5 * 1024 * 1024,
        let source = CGImageSourceCreateWithData(bytes.data as CFData, nil),
        let kind = CGImageSourceGetType(source) as String?,
        kind == UTType.jpeg.identifier || kind == UTType.png.identifier,
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
        let width = properties[kCGImagePropertyPixelWidth] as? Int,
        let height = properties[kCGImagePropertyPixelHeight] as? Int,
        width > 0, height > 0, width <= 12_000, height <= 12_000,
        width * height <= 50_000_000
      else { throw ReceiptTextError.invalidImage }

      let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: 2400,
        kCGImageSourceShouldCache: false
      ]
      guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
      else { throw ReceiptTextError.invalidImage }

      let request = VNRecognizeTextRequest()
      request.recognitionLevel = .accurate
      request.usesLanguageCorrection = false
      // The ImageIO thumbnail already applies the source's EXIF orientation.
      try VNImageRequestHandler(cgImage: image, orientation: .up).perform([request])
      let observations = request.results ?? []
      guard observations.count <= 300 else { throw ReceiptTextError.tooManyLines }
      var totalCharacters = 0
      return try observations.compactMap { observation -> [String: Any]? in
        guard let text = observation.topCandidates(1).first?.string else { return nil }
        totalCharacters += text.utf16.count
        guard totalCharacters <= 16_000 else { throw ReceiptTextError.tooManyLines }
        let box = observation.boundingBox
        return ["text": text, "x": box.minX, "y": 1 - box.maxY, "width": box.width, "height": box.height]
      }
    }
  }
}
