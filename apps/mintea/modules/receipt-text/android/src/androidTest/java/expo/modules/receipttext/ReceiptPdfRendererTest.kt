package expo.modules.receipttext

import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import android.util.Base64
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ReceiptPdfRendererTest {
  private val context by lazy { InstrumentationRegistry.getInstrumentation().targetContext }

  @Test
  fun rendersOnlyTheRequestedPageAndLeavesNoCacheCopy() {
    val before = namedPdfFiles()
    val pdf = encode(makePdf())
    for (number in 1..2) {
      val page = ReceiptPdfRenderer.render(context, pdf, number)
      val portrait = number == 1
      assertEquals(2, page["pageCount"])
      assertEquals(if (portrait) 900 else 1800, page["width"])
      assertEquals(if (portrait) 1800 else 900, page["height"])
      val bytes = Base64.decode(page["base64"] as String, Base64.NO_WRAP)
      val bitmap = requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size))
      try {
        assertEquals(page["width"], bitmap.width)
        assertEquals(page["height"], bitmap.height)
        val mark = bitmap.getPixel(bitmap.width / 2, bitmap.height / 2)
        assertTrue(if (portrait) Color.red(mark) > 200 && Color.blue(mark) < 50
          else Color.blue(mark) > 200 && Color.red(mark) < 50)
        val background = bitmap.getPixel(10, 10)
        assertTrue(Color.red(background) > 240 && Color.green(background) > 240 && Color.blue(background) > 240)
      } finally {
        bitmap.recycle()
      }
    }
    assertEquals(before, namedPdfFiles())
  }

  @Test
  fun rendersUnencryptedDocumentWithHarmlessEncryptText() {
    for (stream in listOf(false, true)) {
      val pdf = syntheticPdf(
        stream,
        metadata = """
          /Example (/Encrypt << example >>, /Encrypt 7 0 R)
          /Escaped (parentheses \(example\), nested (/Encrypt 7 0 R))
          /Nested << /Encrypt 7 0 R >>
          /Name /Encrypt
          /Array [(/Encrypt 7 0 R) <2F456E6372797074>]
          % /Encrypt 7 0 R
        """.trimIndent() + "\n% " + "/Encrypt % ".repeat(20_000),
        footerComment = "% /Encrypt 7 0 R\n",
        page = "BT /F1 12 Tf 20 30 Td (/Encrypt << example >>) Tj ET\n% trailer << /Encrypt 7 0 R >>\n",
      )
      assertEquals(1, ReceiptPdfRenderer.render(context, encode(pdf), 1)["pageCount"])
    }
  }

  @Test
  fun rejectsEncryptionMetadataInReachableCrossReferences() {
    fun assertProtected(pdf: ByteArray) {
      val error = assertThrows(IllegalArgumentException::class.java) { ReceiptPdfRenderer.checkUnencryptedPdf(pdf) }
      assertEquals("Protected PDFs are unsupported", error.message)
    }
    for (stream in listOf(false, true)) {
      for (entry in listOf("/Encr#79pt % encryption reference\n7 0 R", "/Encrypt << /Filter /Standard >>")) {
        val pdf = syntheticPdf(stream, metadata = entry)
        assertProtected(pdf)
        assertProtected(appendCrossReference(pdf, "Prev"))
      }
      val plain = syntheticPdf(stream, metadata = "")
      ReceiptPdfRenderer.checkUnencryptedPdf(appendCrossReference(plain, "Prev"))
    }
    val supplemental = syntheticPdf(stream = true, metadata = "/Encrypt 7 0 R")
    assertProtected(appendCrossReference(supplemental, "XRefStm"))
    val plain = syntheticPdf(stream = true, metadata = "")
    ReceiptPdfRenderer.checkUnencryptedPdf(appendCrossReference(plain, "XRefStm"))
  }

  @Test
  fun rejectsMalformedCrossReferenceBeforeOpeningRenderer() {
    for (metadata in listOf("/Prev 99999", "/XRefStm -1", "/Malformed [<< /Other (unclosed) >>")) {
      val pdf = syntheticPdf(stream = false, metadata = metadata)
      assertThrows(IllegalArgumentException::class.java) { ReceiptPdfRenderer.checkUnencryptedPdf(pdf) }
    }
  }

  @Test
  fun boundsIncrementalCrossReferenceTraversal() {
    var pdf = syntheticPdf(stream = false, metadata = "")
    repeat(63) { pdf = appendCrossReference(pdf, "Prev") }
    ReceiptPdfRenderer.checkUnencryptedPdf(pdf)
    val tooMany = appendCrossReference(pdf, "Prev")
    assertThrows(IllegalArgumentException::class.java) { ReceiptPdfRenderer.checkUnencryptedPdf(tooMany) }
  }

  @Test
  fun rejectsTooLargeDamagedEncryptedOrOutOfRangeInputAndCanRetry() {
    val before = namedPdfFiles()
    val bytes = makePdf()
    for (invalid in listOf("%PDF-1.7\n%%EOF".toByteArray(), bytes.copyOf(bytes.size - 10), ByteArray(5 * 1024 * 1024 + 1))) {
      assertThrows(Exception::class.java) { ReceiptPdfRenderer.render(context, encode(invalid), 1) }
    }
    val pdf = bytes.toString(Charsets.ISO_8859_1)
    val trailerEnd = pdf.indexOf(">>", pdf.lastIndexOf("trailer"))
    for (entry in listOf("/Encr#79pt % encryption reference\n7 0 R", "/Encrypt << /Filter /Standard >>")) {
      val changed = pdf.substring(0, trailerEnd) + "\n$entry\n" + pdf.substring(trailerEnd)
      assertThrows(IllegalArgumentException::class.java) {
        ReceiptPdfRenderer.render(context, encode(changed.toByteArray(Charsets.ISO_8859_1)), 1)
      }
    }
    assertThrows(IllegalArgumentException::class.java) { ReceiptPdfRenderer.render(context, encode(bytes), 0) }
    assertThrows(IllegalArgumentException::class.java) { ReceiptPdfRenderer.render(context, encode(bytes), 3) }
    assertEquals(2, ReceiptPdfRenderer.render(context, encode(bytes), 2)["pageCount"])
    assertEquals(before, namedPdfFiles())
  }

  private fun namedPdfFiles() = context.cacheDir.list().orEmpty().filter { it.startsWith("mintea-pdf-") }.toSet()
  private fun encode(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)

  private fun lastCrossReference(pdf: ByteArray) =
    pdf.toString(Charsets.ISO_8859_1).substringAfterLast("startxref\n").lineSequence().first().toInt()

  private fun appendCrossReference(pdf: ByteArray, pointer: String): ByteArray = pdf + """
    xref
    0 1
    0000000000 65535 f
    trailer
    << /Size 7 /Root 1 0 R /$pointer ${lastCrossReference(pdf)} >>
    startxref
    ${pdf.size}
    %%EOF
  """.trimIndent().plus('\n').toByteArray(Charsets.ISO_8859_1)

  private fun syntheticPdf(
    stream: Boolean,
    metadata: String,
    footerComment: String = "",
    page: String = "q Q\n",
  ): ByteArray {
    val document = ByteArrayOutputStream()
    val offsets = mutableListOf(0)
    fun append(value: String) = document.write(value.toByteArray(Charsets.ISO_8859_1))
    fun addObject(contents: String) {
      val number = offsets.size
      offsets.add(document.size())
      append("$number 0 obj\n$contents\nendobj\n")
    }
    append("%PDF-1.5\n")
    addObject("<< /Type /Catalog /Pages 2 0 R >>")
    addObject("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
    addObject("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 600] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>")
    addObject("<< /Length ${page.length} >>\nstream\n${page}endstream")
    addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    val xref = document.size()
    if (stream) {
      offsets.add(xref)
      val trailer = "/Size ${offsets.size} /Root 1 0 R $metadata"
      append("6 0 obj\n<< /Type /XRef /W [1 4 2] /Length ${offsets.size * 7} $trailer\n>>\nstream\n")
      val data = DataOutputStream(document)
      offsets.forEachIndexed { number, position ->
        data.writeByte(if (number == 0) 0 else 1)
        data.writeInt(position)
        data.writeShort(if (number == 0) 65535 else 0)
      }
      append("\nendstream\nendobj\n")
    } else {
      append("xref\n0 ${offsets.size}\n0000000000 65535 f \n")
      offsets.drop(1).forEach { append(String.format(Locale.ROOT, "%010d 00000 n \n", it)) }
      append("trailer\n<< /Size ${offsets.size} /Root 1 0 R $metadata\n>>\n")
    }
    append("startxref\n$xref\n${footerComment}%%EOF\n")
    return document.toByteArray()
  }

  private fun makePdf(): ByteArray {
    val document = PdfDocument()
    try {
      for (number in 1..2) {
        val width = if (number == 1) 300 else 600
        val height = if (number == 1) 600 else 300
        val page = document.startPage(PdfDocument.PageInfo.Builder(width, height, number).create())
        val paint = Paint().apply { color = if (number == 1) Color.RED else Color.BLUE }
        page.canvas.drawRect(width * 0.25f, height * 0.25f, width * 0.75f, height * 0.75f, paint)
        document.finishPage(page)
      }
      return ByteArrayOutputStream().use { stream ->
        document.writeTo(stream)
        stream.toByteArray()
      }
    } finally {
      document.close()
    }
  }
}
