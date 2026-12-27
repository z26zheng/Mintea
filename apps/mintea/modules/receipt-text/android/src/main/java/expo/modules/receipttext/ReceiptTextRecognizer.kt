package expo.modules.receipttext

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.media.ExifInterface
import android.system.Os
import android.util.Base64
import com.googlecode.tesseract.android.TessBaseAPI
import com.googlecode.tesseract.android.TessBaseAPI.PageIteratorLevel.RIL_TEXTLINE
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt

internal object ReceiptTextRecognizer {
  private const val maxBytes = 5 * 1024 * 1024
  private const val maxPixels = 50_000_000L
  private const val targetDimension = 2400
  // Bound the temporary ARGB bitmap to ~32 MB, even for nearly square photos.
  private const val maxDecodePixels = 8_000_000L
  private const val maxPictureBytes = 2 * 1024 * 1024
  private const val maxLines = 300
  private const val maxCharacters = 16_000
  private const val modelAsset = "mintea-receipt-ocr/eng.traineddata"
  private const val modelBytes = 4_113_088L
  // Use a different directory whenever the bundled model changes.
  private const val modelDirectory = "mintea-receipt-ocr-eng-4.1.0"
  private val running = AtomicBoolean(false)

  fun recognize(context: Context, bytes: ByteArray): List<Map<String, Any>> =
    scan(context, bytes, includePicture = false).lines

  fun recognizeWithPicture(context: Context, bytes: ByteArray): Map<String, Any> {
    val result = scan(context, bytes, includePicture = true)
    return buildMap {
      put("regions", result.lines)
      result.picture?.let { put("picture", it) }
    }
  }

  private data class Scan(val lines: List<Map<String, Any>>, val picture: Map<String, Any>?)

  private fun scan(context: Context, bytes: ByteArray, includePicture: Boolean): Scan {
    check(running.compareAndSet(false, true))
    try {
      val bitmap = decode(bytes)
      try {
        val lines = readLines(installModel(context), bitmap)
        val picture = if (includePicture && lines.isNotEmpty()) encodePicture(bitmap) else null
        return Scan(lines, picture)
      } finally {
        bitmap.recycle()
      }
    } finally {
      running.set(false)
    }
  }

  private fun encodePicture(bitmap: Bitmap): Map<String, Any>? {
    // Serialize the exact upright bitmap read by Tesseract without writing a file.
    val output = ByteArrayOutputStream()
    for (quality in listOf(85, 65)) {
      output.reset()
      val encoded = try {
        bitmap.compress(Bitmap.CompressFormat.JPEG, quality, output)
      } catch (_: RuntimeException) {
        return null
      }
      if (encoded && output.size() in 1..maxPictureBytes) {
        return mapOf(
          "base64" to Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP),
          "width" to bitmap.width,
          "height" to bitmap.height,
        )
      }
    }
    return null
  }

  private fun installModel(context: Context): File {
    val root = File(context.noBackupFilesDir, modelDirectory)
    val directory = File(root, "tessdata")
    check(directory.isDirectory || directory.mkdirs())
    val model = File(directory, "eng.traineddata")
    // On API 26–29, AtomicFile's first write can expose a truncated base file.
    // Recover those installs too. The process-wide scan lock serializes copies.
    if (!model.isFile || model.length() != modelBytes) {
      val staging = File(directory, "eng.traineddata.partial")
      try {
        staging.outputStream().use { output ->
          val copied = context.assets.open(modelAsset).use { it.copyTo(output) }
          check(copied == modelBytes)
          output.fd.sync()
        }
        // Both paths live in the same directory. Never publish a partial copy.
        Os.rename(staging.absolutePath, model.absolutePath)
      } finally {
        staging.delete()
      }
    }
    return root
  }

  private fun readLines(modelRoot: File, bitmap: Bitmap): List<Map<String, Any>> {
    val tess = TessBaseAPI()
    try {
      check(tess.init(modelRoot.absolutePath, "eng", TessBaseAPI.OEM_LSTM_ONLY))
      tess.pageSegMode = TessBaseAPI.PageSegMode.PSM_SINGLE_COLUMN
      tess.setImage(bitmap)
      if (tess.getUTF8Text().isNullOrBlank()) return emptyList()

      val iterator = tess.resultIterator ?: return emptyList()
      try {
        val lines = mutableListOf<Map<String, Any>>()
        var characters = 0
        iterator.begin()
        do {
          val text = iterator.getUTF8Text(RIL_TEXTLINE)?.trim() ?: continue
          val bounds = iterator.getBoundingRect(RIL_TEXTLINE) ?: continue
          if (text.isEmpty() || bounds.isEmpty) continue
          characters += text.length
          check(lines.size < maxLines && characters <= maxCharacters)
          lines.add(mapOf(
            "text" to text,
            "x" to bounds.left.toDouble() / bitmap.width,
            "y" to bounds.top.toDouble() / bitmap.height,
            "width" to bounds.width().toDouble() / bitmap.width,
            "height" to bounds.height().toDouble() / bitmap.height,
          ))
        } while (iterator.next(RIL_TEXTLINE))
        return lines
      } finally {
        iterator.delete()
      }
    } finally {
      tess.recycle()
    }
  }

  private fun decode(bytes: ByteArray): Bitmap {
    require(bytes.isNotEmpty() && bytes.size <= maxBytes)
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    require(bounds.outMimeType == "image/jpeg" || bounds.outMimeType == "image/png")
    require(bounds.outWidth in 1..12_000 && bounds.outHeight in 1..12_000 &&
      bounds.outWidth.toLong() * bounds.outHeight <= maxPixels)
    val orientation = if (bounds.outMimeType == "image/jpeg") {
      ExifInterface(ByteArrayInputStream(bytes)).getAttributeInt(
        ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL,
      )
    } else ExifInterface.ORIENTATION_NORMAL
    val edge = maxOf(bounds.outWidth, bounds.outHeight)
    // BitmapFactory samples in powers of two. Allow a bounded intermediate
    // image so a 2,401-pixel receipt doesn't lose half its line detail.
    var sample = 1
    fun pixelsAt(divisor: Int): Long =
      ((bounds.outWidth + divisor - 1L) / divisor) * ((bounds.outHeight + divisor - 1L) / divisor)
    while (edge / (sample * 2) >= targetDimension || pixelsAt(sample) > maxDecodePixels) {
      sample *= 2
    }
    val options = BitmapFactory.Options().apply {
      inPreferredConfig = Bitmap.Config.ARGB_8888
      inSampleSize = sample
    }
    val decoded = requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options))
    val decodedEdge = maxOf(decoded.width, decoded.height)
    val original = if (decoded.hasAlpha() || decodedEdge > targetDimension) {
      try {
        val scale = minOf(1.0, targetDimension.toDouble() / decodedEdge)
        val width = (decoded.width * scale).roundToInt().coerceAtLeast(1)
        val height = (decoded.height * scale).roundToInt().coerceAtLeast(1)
        // Flatten transparency against white and resize in the same pass.
        Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply {
          setHasAlpha(false)
          Canvas(this).apply {
            drawColor(Color.WHITE)
            drawBitmap(decoded, null, Rect(0, 0, width, height), Paint(Paint.FILTER_BITMAP_FLAG))
          }
        }
      } finally {
        decoded.recycle()
      }
    } else decoded
    val transform = Matrix().apply {
      when (orientation) {
        ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> setScale(-1f, 1f)
        ExifInterface.ORIENTATION_ROTATE_180 -> setRotate(180f)
        ExifInterface.ORIENTATION_FLIP_VERTICAL -> setScale(1f, -1f)
        ExifInterface.ORIENTATION_TRANSPOSE -> { setRotate(90f); postScale(-1f, 1f) }
        ExifInterface.ORIENTATION_ROTATE_90 -> setRotate(90f)
        ExifInterface.ORIENTATION_TRANSVERSE -> { setRotate(-90f); postScale(-1f, 1f) }
        ExifInterface.ORIENTATION_ROTATE_270 -> setRotate(-90f)
      }
    }
    if (transform.isIdentity) return original
    val oriented = try {
      Bitmap.createBitmap(original, 0, 0, original.width, original.height, transform, true)
    } catch (error: Exception) {
      original.recycle()
      throw error
    }
    if (oriented !== original) original.recycle()
    return oriented
  }
}
