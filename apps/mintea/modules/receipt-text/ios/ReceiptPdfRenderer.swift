import CoreGraphics
import Foundation

enum ReceiptPdfError: Error {
  case invalidDocument
}

enum ReceiptPdfRenderer {
  private static let maxPdfBytes = 5 * 1024 * 1024
  private static let maxEdge = 1800
  private static let maxPagePoints: CGFloat = 14_400

  static func render(_ base64: String, pageNumber: Int) throws -> (image: CGImage, pageCount: Int) {
    let encodedLength = base64.utf8.count
    guard pageNumber >= 1, encodedLength >= 8, encodedLength % 4 == 0,
      encodedLength <= 4 * ((maxPdfBytes + 2) / 3),
      let data = Data(base64Encoded: base64), data.count <= maxPdfBytes,
      data.starts(with: "%PDF-".utf8),
      let lastByte = data.lastIndex(where: { !isPdfSpace($0) }),
      data.prefix(through: lastByte).suffix(5).elementsEqual("%%EOF".utf8),
      let provider = CGDataProvider(data: data as CFData),
      let document = CGPDFDocument(provider), !document.isEncrypted,
      pageNumber <= document.numberOfPages, let page = document.page(at: pageNumber)
    else { throw ReceiptPdfError.invalidDocument }

    let box = page.getBoxRect(.cropBox)
    guard abs(box.origin.x) <= maxPagePoints, abs(box.origin.y) <= maxPagePoints,
      box.width >= 1, box.height >= 1,
      box.width <= maxPagePoints, box.height <= maxPagePoints, page.rotationAngle % 90 == 0
    else { throw ReceiptPdfError.invalidDocument }
    let sideways = page.rotationAngle % 180 != 0
    let pageWidth = sideways ? box.height : box.width
    let pageHeight = sideways ? box.width : box.height
    let scale = CGFloat(maxEdge) / max(pageWidth, pageHeight)
    let width = max(1, min(maxEdge, Int((pageWidth * scale).rounded())))
    let height = max(1, min(maxEdge, Int((pageHeight * scale).rounded())))
    // Both dimensions are capped, limiting the raster to 3.24 million pixels.
    guard let canvas = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
      bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { throw ReceiptPdfError.invalidDocument }

    let rect = CGRect(x: 0, y: 0, width: width, height: height)
    canvas.setFillColor(CGColor(gray: 1, alpha: 1))
    canvas.fill(rect)
    // Core Graphics only scales pages down. Apply the raster scale first,
    // then let it fit the rotated crop in the rounded canvas's point bounds.
    canvas.scaleBy(x: scale, y: scale)
    let points = CGRect(x: 0, y: 0, width: rect.width / scale, height: rect.height / scale)
    canvas.concatenate(page.getDrawingTransform(.cropBox, rect: points, rotate: 0, preserveAspectRatio: true))
    canvas.drawPDFPage(page)
    guard let image = canvas.makeImage() else { throw ReceiptPdfError.invalidDocument }
    return (image, document.numberOfPages)
  }

  private static func isPdfSpace(_ byte: UInt8) -> Bool {
    switch byte {
    case 0, 9, 10, 12, 13, 32: return true
    default: return false
    }
  }
}
