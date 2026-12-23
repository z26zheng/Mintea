package expo.modules.receipttext

import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import android.util.Base64
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ReceiptPdfRendererTest {
  private val context = InstrumentationRegistry.getInstrumentation().targetContext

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
    val pdf = makePdf(printEncryptText = true).toString(Charsets.ISO_8859_1)
    val footer = pdf.lastIndexOf("%%EOF")
    val withComment = pdf.substring(0, footer) + "% /Encrypt is an example of a PDF name.\n" + pdf.substring(footer)
    assertEquals(2, ReceiptPdfRenderer.render(context, encode(withComment.toByteArray(Charsets.ISO_8859_1)), 1)["pageCount"])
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

  private fun makePdf(printEncryptText: Boolean = false): ByteArray {
    val document = PdfDocument()
    try {
      for (number in 1..2) {
        val width = if (number == 1) 300 else 600
        val height = if (number == 1) 600 else 300
        val page = document.startPage(PdfDocument.PageInfo.Builder(width, height, number).create())
        val paint = Paint().apply { color = if (number == 1) Color.RED else Color.BLUE }
        page.canvas.drawRect(width * 0.25f, height * 0.25f, width * 0.75f, height * 0.75f, paint)
        if (printEncryptText) page.canvas.drawText("Literal /Encrypt text", 15f, 20f, Paint().apply { textSize = 12f })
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
