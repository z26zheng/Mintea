package expo.modules.receipttext

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Typeface
import android.media.ExifInterface
import android.util.Base64
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ReceiptTextRecognizerTest {
  private val context = InstrumentationRegistry.getInstrumentation().targetContext

  @Test
  fun readsPricesFromPngWithoutInternetPermission() {
    // The library's test host only merges the scanner and its build dependencies.
    assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.INTERNET))
    val bitmap = receiptBitmap(transparent = true)
    try {
      val bytes = ByteArrayOutputStream().use {
        assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
        it.toByteArray()
      }
      assertPricesAndPicture(bytes, bitmap.width, bitmap.height)
    } finally {
      bitmap.recycle()
    }
  }

  @Test
  fun preservesPriceDetailAcrossPowerOfTwoSamplingBoundaries() {
    for ((width, height) in listOf(1000 to 2400, 1000 to 2401, 2000 to 4801)) {
      val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
      val receipt = receiptBitmap(transparent = true)
      val bytes = try {
        Canvas(bitmap).apply {
          scale(width / 1000f, width / 1000f)
          drawBitmap(receipt, 0f, 0f, null)
        }
        ByteArrayOutputStream().use {
          assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
          it.toByteArray()
        }
      } finally {
        receipt.recycle()
        bitmap.recycle()
      }
      assertPricesAndPicture(bytes, 1000, 2400)
    }
  }

  @Test
  fun readsPricesFromJpegWithExifRotation() {
    val bitmap = receiptBitmap(transparent = false)
    val rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height,
      Matrix().apply { setRotate(-90f) }, true)
    val file = File.createTempFile("synthetic-receipt", ".jpeg", context.cacheDir)
    try {
      file.outputStream().use { assertTrue(rotated.compress(Bitmap.CompressFormat.JPEG, 95, it)) }
      ExifInterface(file.absolutePath).apply {
        setAttribute(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_ROTATE_90.toString())
        saveAttributes()
      }
      assertPricesAndPicture(file.readBytes(), bitmap.width, bitmap.height)
    } finally {
      file.delete()
      rotated.recycle()
      bitmap.recycle()
    }
  }

  @Test
  fun replacesAnInterruptedFirstInstallBeforeReading() {
    val directory = File(context.noBackupFilesDir, "mintea-receipt-ocr-eng-4.1.0/tessdata")
    assertTrue(directory.isDirectory || directory.mkdirs())
    val base = File(directory, "eng.traineddata")
    val staging = File(directory, "eng.traineddata.partial")
    base.writeBytes(byteArrayOf(1, 2))
    staging.writeBytes(byteArrayOf(3, 4, 5))
    readsPricesFromPngWithoutInternetPermission()
    assertEquals(4_113_088L, base.length())
    assertTrue(!staging.exists())
  }

  @Test
  fun rejectsInvalidInputAndCanRetry() {
    assertThrows(IllegalArgumentException::class.java) { ReceiptTextRecognizer.recognize(context, byteArrayOf()) }
    assertThrows(IllegalArgumentException::class.java) {
      ReceiptTextRecognizer.recognize(context, ByteArray(5 * 1024 * 1024 + 1))
    }
    assertThrows(IllegalArgumentException::class.java) {
      ReceiptTextRecognizer.recognize(context, "Synthetic PDF".toByteArray())
    }
    readsPricesFromPngWithoutInternetPermission()
  }

  private fun assertPricesAndPicture(bytes: ByteArray, width: Int, height: Int) {
    val result = ReceiptTextRecognizer.recognizeWithPicture(context, bytes)
    val picture = result.getValue("picture") as Map<*, *>
    assertEquals(width, picture["width"])
    assertEquals(height, picture["height"])
    val jpeg = Base64.decode(picture["base64"] as String, Base64.NO_WRAP)
    val preview = requireNotNull(BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size))
    try {
      assertEquals(width, preview.width)
      assertEquals(height, preview.height)
      assertEquals(Color.WHITE, preview.getPixel(0, 0))
    } finally {
      preview.recycle()
    }

    val lines = result.getValue("regions") as List<*>
    assertTrue(lines.isNotEmpty())
    var previousY = 0.0
    val rows = lines.map { region ->
      val line = region as Map<*, *>
      val y = line["y"] as Double
      assertTrue(y >= previousY)
      previousY = y
      assertTrue((line["x"] as Double) in 0.0..1.0)
      assertTrue((line["width"] as Double) in 0.0..1.0)
      assertTrue((line["height"] as Double) in 0.0..1.0)
      (line["text"] as String).replace(Regex("\\s+"), " ")
    }
    assertTrue(rows.toString(), "APPLES 3.49" in rows)
    assertTrue(rows.toString(), "OAT MILK 4.75" in rows)
    assertTrue(rows.toString(), "BREAD 2.25" in rows)
    assertTrue(rows.toString(), "TOTAL 11.32" in rows)
  }

  private fun receiptBitmap(transparent: Boolean): Bitmap {
    val bitmap = Bitmap.createBitmap(1000, 900, Bitmap.Config.ARGB_8888)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.BLACK
      textSize = 50f
      typeface = Typeface.MONOSPACE
    }
    val canvas = Canvas(bitmap)
    if (!transparent) canvas.drawColor(Color.WHITE)
    canvas.drawText("SAMPLE MARKET", 280f, 145f, paint)
    listOf(
      "APPLES" to "3.49",
      "OAT MILK" to "4.75",
      "BREAD" to "2.25",
      "TAX" to "0.83",
      "TOTAL" to "11.32",
    ).forEachIndexed { index, (name, price) ->
      val baseline = 300f + 100 * index
      canvas.drawText(name, 100f, baseline, paint)
      canvas.drawText(price, 900f - paint.measureText(price), baseline, paint)
    }
    return bitmap
  }
}
