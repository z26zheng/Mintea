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
      try self.readRegions(self.decode(bytes))
    }

    AsyncFunction("recognizeWithPicture") { (bytes: NativeArrayBuffer) -> [String: Any] in
      let image = try self.decode(bytes)
      let regions = try self.readRegions(image)
      var result: [String: Any] = ["regions": regions]
      if !regions.isEmpty, let picture = self.encodePicture(image) {
        result["picture"] = picture
      }
      return result
    }

    AsyncFunction("renderPdfPage") { (base64: String, pageNumber: Int) -> [String: Any] in
      try autoreleasepool {
        let page = try ReceiptPdfRenderer.render(base64, pageNumber: pageNumber)
        guard var jpeg = self.encodePicture(page.image) else { throw ReceiptPdfError.invalidDocument }
        jpeg["pageCount"] = page.pageCount
        return jpeg
      }
    }
  }

  private func decode(_ bytes: NativeArrayBuffer) throws -> CGImage {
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
    return image
  }

  private func readRegions(_ image: CGImage) throws -> [[String: Any]] {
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

  private func encodePicture(_ image: CGImage) -> [String: Any]? {
    // Serialize the upright image in memory without retaining source metadata.
    for quality in [0.85, 0.65] {
      let output = NSMutableData()
      guard let destination = CGImageDestinationCreateWithData(output as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil)
      else { return nil }
      let properties: [CFString: Any] = [
        kCGImageDestinationLossyCompressionQuality: quality,
        kCGImageDestinationBackgroundColor: CGColor(gray: 1, alpha: 1)
      ]
      CGImageDestinationAddImage(destination, image, properties as CFDictionary)
      if CGImageDestinationFinalize(destination), output.length > 0, output.length <= 2 * 1024 * 1024 {
        return ["base64": output.base64EncodedString(), "width": image.width, "height": image.height]
      }
    }
    return nil
  }
}
