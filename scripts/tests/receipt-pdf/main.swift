// Run on macOS from the repo root, without building or installing the app.
// cat apps/mintea/modules/receipt-text/ios/ReceiptPdfRenderer.swift scripts/tests/receipt-pdf/main.swift | xcrun swift -j 1 -
import CoreGraphics
import Foundation

// Three dark corners and a white center. The white lower-left corner moves
// with /Rotate. Measuring only the output dimensions would miss a tiny page
// centered inside a correctly sized bitmap.
func receipt(width: Int, height: Int, rotation: Int, inset: Int) -> String {
  let drawing = "\(width) 0 0 \(height) \(inset) \(inset) cm\n0 g 0 .8 1 .2 re f .8 0 .2 .2 re f\n"
  let objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 \(width + 2 * inset) \(height + 2 * inset)] " +
      "/CropBox [\(inset) \(inset) \(width + inset) \(height + inset)] /Rotate \(rotation) /Contents 4 0 R /Resources << >> >>",
    "<< /Length \(drawing.utf8.count) >>\nstream\n\(drawing)endstream",
  ]
  var document = "%PDF-1.4\n"
  var xref = "xref\n0 5\n0000000000 65535 f \n"
  for (index, object) in objects.enumerated() {
    xref += String(format: "%010d 00000 n \n", document.utf8.count)
    document += "\(index + 1) 0 obj\n\(object)\nendobj\n"
  }
  document += "\(xref)trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n\(document.utf8.count)\n%%EOF\n"
  return Data(document.utf8).base64EncodedString()
}

func check(_ width: Int, _ height: Int, _ expectedWidth: Int, _ expectedHeight: Int,
           rotation: Int = 0, inset: Int = 0) throws {
  let pdf = receipt(width: width, height: height, rotation: rotation, inset: inset)
  let page = try ReceiptPdfRenderer.render(pdf, pageNumber: 1)
  let image = page.image
  guard page.pageCount == 1, image.width == expectedWidth, image.height == expectedHeight,
        image.bitsPerPixel == 32, let pixels = image.dataProvider?.data as Data?
  else { print("Unexpected bitmap for \(width)×\(height), rotation \(rotation)"); exit(1) }

  func dark(_ x: Int, _ y: Int) -> Bool {
    let row = image.height * y / 100
    let col = image.width * x / 100
    return pixels[row * image.bytesPerRow + col * 4 + 1] < 128
  }
  let corners = [dark(1, 1), dark(99, 1), dark(99, 99), dark(1, 99)]
  let whiteCorner = (3 + rotation / 90) % 4
  guard !dark(50, 50), corners == (0..<4).map({ $0 != whiteCorner }) else {
    print("Incorrect page fit or orientation for \(width)×\(height), rotation \(rotation), dark corners \(corners)")
    exit(1)
  }
}

try check(272, 360, 1360, 1800)
try check(216, 1440, 270, 1800, inset: 64)
try check(612, 792, 1391, 1800)
try check(595, 842, 1272, 1800)
try check(3600, 2400, 1800, 1200)
try check(272, 360, 1800, 1360, rotation: 90, inset: 48)
try check(272, 360, 1360, 1800, rotation: 180, inset: 48)
try check(272, 360, 1800, 1360, rotation: 270, inset: 48)
print("Receipt PDF fit and rotation checks passed.")
