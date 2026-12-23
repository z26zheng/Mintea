package expo.modules.receipttext

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.Build
import android.os.ParcelFileDescriptor
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.roundToInt

internal object ReceiptPdfRenderer {
  private const val maxPdfBytes = 5 * 1024 * 1024
  private const val maxJpegBytes = 2 * 1024 * 1024
  private const val maxEdge = 1800
  private const val maxPagePoints = 14_400
  private const val maxBase64Length = 4 * ((maxPdfBytes + 2) / 3)
  private val header = "%PDF-".toByteArray(Charsets.US_ASCII)
  private val footer = "%%EOF".toByteArray(Charsets.US_ASCII)

  @Synchronized
  fun render(context: Context, base64: String, pageNumber: Int): Map<String, Any> {
    require(pageNumber > 0 && base64.length in 8..maxBase64Length && base64.length % 4 == 0)
    val bytes = Base64.decode(base64, Base64.DEFAULT)
    require(bytes.size in 1..maxPdfBytes && bytes.matchesAt(0, header))
    val end = bytes.indexOfLast { !isPdfSpace(it) } + 1
    require(bytes.matchesAt(end - footer.size, footer) && !hasEncryptEntry(bytes))

    val descriptor = openBacking(context)
    var ownedByRenderer = false
    try {
      var offset = 0
      while (offset < bytes.size) {
        val written = Os.write(descriptor.fileDescriptor, bytes, offset, bytes.size - offset)
        check(written > 0)
        offset += written
      }
      Os.lseek(descriptor.fileDescriptor, 0, OsConstants.SEEK_SET)
      val renderer = PdfRenderer(descriptor)
      ownedByRenderer = true
      renderer.use {
        val pageCount = it.pageCount
        require(pageNumber <= pageCount)
        return it.openPage(pageNumber - 1).use { page -> renderPage(page, pageCount) }
      }
    } finally {
      if (!ownedByRenderer) descriptor.close()
    }
  }

  private fun openBacking(context: Context): ParcelFileDescriptor {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val memory = try {
        Os.memfd_create("mintea-receipt", OsConstants.MFD_CLOEXEC)
      } catch (_: ErrnoException) { null }
      if (memory != null) {
        try {
          return ParcelFileDescriptor.dup(memory)
        } finally {
          Os.close(memory)
        }
      }
    }
    // PdfRenderer needs a seekable descriptor. Where memfd is unavailable,
    // unlink an empty cache entry before writing any receipt bytes.
    val emptyFile = File.createTempFile("mintea-pdf-", ".tmp", context.cacheDir)
    var unlinked = false
    try {
      val descriptor = ParcelFileDescriptor.open(emptyFile, ParcelFileDescriptor.MODE_READ_WRITE)
      try {
        check(emptyFile.delete())
        unlinked = true
        return descriptor
      } finally {
        if (!unlinked) descriptor.close()
      }
    } finally {
      if (!unlinked) emptyFile.delete()
    }
  }

  private fun renderPage(page: PdfRenderer.Page, pageCount: Int): Map<String, Any> {
    require(page.width in 1..maxPagePoints && page.height in 1..maxPagePoints)
    val scale = maxEdge.toDouble() / maxOf(page.width, page.height)
    val width = (page.width * scale).roundToInt().coerceIn(1, maxEdge)
    val height = (page.height * scale).roundToInt().coerceIn(1, maxEdge)
    // The edge limit also bounds the bitmap to 3.24 million pixels.
    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    try {
      bitmap.eraseColor(Color.WHITE)
      page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
      val jpeg = ByteArrayOutputStream()
      for (quality in listOf(85, 65)) {
        jpeg.reset()
        if (bitmap.compress(Bitmap.CompressFormat.JPEG, quality, jpeg) && jpeg.size() in 1..maxJpegBytes) {
          return mapOf("base64" to Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP),
            "width" to width, "height" to height, "pageCount" to pageCount)
        }
      }
      error("Could not encode PDF page")
    } finally {
      bitmap.recycle()
    }
  }

  private fun ByteArray.matchesAt(offset: Int, expected: ByteArray): Boolean =
    offset >= 0 && offset <= size - expected.size && expected.indices.all { this[offset + it] == expected[it] }

  private fun isPdfSpace(value: Byte): Boolean = when (value.toInt()) {
    0, 9, 10, 12, 13, 32 -> true
    else -> false
  }

  // Android can open encrypted PDFs that need no user password. Retain a
  // conservative check for an encryption entry (a dictionary or indirect
  // reference), while leaving PDF parsing and password checks to PdfRenderer.
  private fun hasEncryptEntry(bytes: ByteArray): Boolean {
    for (start in bytes.indices) {
      if (bytes[start].toInt() != '/'.code) continue
      var index = start + 1
      val matches = "Encrypt".all { expected ->
        if (index >= bytes.size) return@all false
        val raw = bytes[index++].toInt().toChar()
        if (raw != '#') return@all raw == expected
        if (index + 1 >= bytes.size) return@all false
        val high = bytes[index++].toInt().toChar().digitToIntOrNull(16) ?: return@all false
        val low = bytes[index++].toInt().toChar().digitToIntOrNull(16) ?: return@all false
        high * 16 + low == expected.code
      }
      if (matches && isTokenEnd(bytes, index) && hasEncryptionValue(bytes, index)) {
        return true
      }
    }
    return false
  }

  private fun hasEncryptionValue(bytes: ByteArray, start: Int): Boolean {
    val value = skipPdfTrivia(bytes, start)
    if (value + 1 < bytes.size && bytes[value].toInt() == '<'.code && bytes[value + 1].toInt() == '<'.code) return true
    val objectEnd = integerEnd(bytes, value)
    if (objectEnd == value) return false
    val generation = skipPdfTrivia(bytes, objectEnd)
    if (generation == objectEnd) return false
    val generationEnd = integerEnd(bytes, generation)
    if (generationEnd == generation) return false
    val reference = skipPdfTrivia(bytes, generationEnd)
    return reference > generationEnd && reference < bytes.size && bytes[reference].toInt() == 'R'.code &&
      isTokenEnd(bytes, reference + 1)
  }

  private fun integerEnd(bytes: ByteArray, start: Int): Int {
    var index = start
    val sign = bytes.getOrNull(index)?.toInt()
    if (sign == '+'.code || sign == '-'.code) index++
    val digits = index
    while (index < bytes.size && bytes[index].toInt() in '0'.code..'9'.code) index++
    return if (index == digits) start else index
  }

  private fun skipPdfTrivia(bytes: ByteArray, start: Int): Int {
    var index = start
    while (index < bytes.size) {
      when {
        isPdfSpace(bytes[index]) -> index++
        bytes[index].toInt() == '%'.code -> {
          while (index < bytes.size && bytes[index].toInt() != '\r'.code && bytes[index].toInt() != '\n'.code) index++
        }
        else -> break
      }
    }
    return index
  }

  private fun isTokenEnd(bytes: ByteArray, index: Int): Boolean =
    index == bytes.size || isPdfSpace(bytes[index]) || bytes[index].toInt().toChar() in "()<>[]{}/%"
}
