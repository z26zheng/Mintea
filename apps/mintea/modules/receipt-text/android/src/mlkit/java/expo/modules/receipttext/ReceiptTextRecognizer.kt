package expo.modules.receipttext

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import expo.modules.kotlin.Promise
import java.io.ByteArrayInputStream

internal object ReceiptTextRecognizer {
  const val available = true
  private const val maxBytes = 5 * 1024 * 1024
  private const val maxPixels = 50_000_000L
  private const val targetDimension = 2400

  fun recognize(bytes: ByteArray, promise: Promise) {
    val bitmap = try {
      decode(bytes)
    } catch (_: Exception) {
      reject(promise)
      return
    }
    val recognizer = try {
      TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    } catch (_: Exception) {
      bitmap.recycle()
      reject(promise)
      return
    }

    try {
      recognizer.process(InputImage.fromBitmap(bitmap, 0)).addOnCompleteListener { task ->
        try {
          if (!task.isSuccessful) {
            reject(promise)
            return@addOnCompleteListener
          }
          val lines = task.result.textBlocks.flatMap { it.lines }
          if (lines.size > 300 || lines.sumOf { it.text.length.toLong() } > 16_000L) {
            reject(promise)
            return@addOnCompleteListener
          }
          promise.resolve(lines.mapNotNull { line ->
            val bounds = line.boundingBox ?: return@mapNotNull null
            mapOf(
              "text" to line.text,
              "x" to bounds.left.toDouble() / bitmap.width,
              "y" to bounds.top.toDouble() / bitmap.height,
              "width" to bounds.width().toDouble() / bitmap.width,
              "height" to bounds.height().toDouble() / bitmap.height,
            )
          })
        } catch (_: Exception) {
          reject(promise)
        } finally {
          recognizer.close()
          bitmap.recycle()
        }
      }
    } catch (_: Exception) {
      recognizer.close()
      bitmap.recycle()
      reject(promise)
    }
  }

  private fun reject(promise: Promise) {
    promise.reject("ERR_RECEIPT_SCAN", "Could not read item prices from this picture.", null)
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
    val options = BitmapFactory.Options()
    while ((edge + options.inSampleSize.coerceAtLeast(1) - 1) / options.inSampleSize.coerceAtLeast(1) > targetDimension) {
      options.inSampleSize = options.inSampleSize.coerceAtLeast(1) * 2
    }
    val original = requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options))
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
