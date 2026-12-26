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
  private const val maxCrossReferences = 64
  private const val maxMetadataDepth = 64
  private val header = "%PDF-".toByteArray(Charsets.US_ASCII)
  private val footer = "%%EOF".toByteArray(Charsets.US_ASCII)

  @Synchronized
  fun render(context: Context, base64: String, pageNumber: Int): Map<String, Any> {
    require(pageNumber > 0 && base64.length in 8..maxBase64Length && base64.length % 4 == 0)
    val bytes = Base64.decode(base64, Base64.DEFAULT)
    checkUnencryptedPdf(bytes)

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

  internal fun checkUnencryptedPdf(bytes: ByteArray) {
    require(bytes.size in 1..maxPdfBytes && bytes.matchesAt(0, header))
    val end = bytes.indexOfLast { !isPdfSpace(it) } + 1
    val eof = end - footer.size
    require(bytes.matchesAt(eof, footer))
    PdfCrossReferences(bytes).check(eof)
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

  // PdfRenderer can open some protected documents without asking for a
  // password. Check the trailers before handing it a file, without scanning
  // object bodies or decoding streams. Reject unreadable cross-references.
  private class PdfCrossReferences(private val bytes: ByteArray) {
    private var index = 0
    private var cached: Token? = null
    private var remaining = bytes.size * 2

    private enum class Kind { WORD, NAME, STRING, ARRAY_OPEN, ARRAY_CLOSE, DICT_OPEN, DICT_CLOSE }
    private data class Token(val kind: Kind, val start: Int, val end: Int)
    private data class Reference(val offset: Int, val mustBeStream: Boolean = false)

    fun check(eof: Int) {
      val pending = ArrayDeque<Reference>()
      val visited = mutableMapOf<Int, Boolean>()
      pending.addLast(Reference(finalCrossReference(eof)))
      while (pending.isNotEmpty()) {
        val (offset, mustBeStream) = pending.removeLast()
        require(offset in header.size until eof)
        val previous = visited[offset]
        if (previous != null) {
          require(!mustBeStream || previous)
          continue
        }
        require(visited.size < maxCrossReferences)
        seek(offset)
        val first = read()
        val stream = !first.isWord("xref")
        require(first.start == offset && (!mustBeStream || stream))
        visited[offset] = stream
        if (stream) {
          require(first.unsigned() != null && read().unsigned() != null && read().isWord("obj"))
        } else {
          readCrossReferenceTable()
        }
        readTrailer(stream, pending)
      }
    }

    private fun finalCrossReference(eof: Int): Int {
      val keyword = "startxref".toByteArray(Charsets.US_ASCII)
      var lineEnd = eof
      while (lineEnd > 0) {
        var start = lineEnd
        while (start > 0 && !isLineEnd(start - 1)) start--
        var first = start
        while (first < lineEnd && isPdfSpace(bytes[first])) first++
        if (bytes.matchesAt(first, keyword)) {
          seek(first)
          require(read().isWord("startxref"))
          val position = requireNotNull(read().unsigned())
          skipTrivia(eof)
          require(index == eof)
          return position
        }
        lineEnd = start - 1
      }
      throw IllegalArgumentException("Missing PDF cross-reference")
    }

    private fun readCrossReferenceTable() {
      var first = read()
      while (!first.isWord("trailer")) {
        require(first.unsigned() != null)
        val entries = requireNotNull(read().unsigned())
        require(entries <= (bytes.size - index) / 5)
        repeat(entries) {
          require(read().unsigned() != null && read().unsigned() != null)
          val use = read()
          require(use.isWord("n") || use.isWord("f"))
        }
        first = read()
      }
    }

    private fun readTrailer(stream: Boolean, pending: ArrayDeque<Reference>) {
      require(read().kind == Kind.DICT_OPEN)
      var crossReferenceStream = false
      var previous: Int? = null
      var hybrid: Int? = null
      var key = read()
      while (key.kind != Kind.DICT_CLOSE) {
        require(key.kind == Kind.NAME)
        require(!key.isName("Encrypt")) { "Protected PDFs are unsupported" }
        val value = read()
        when {
          key.isName("Prev") -> {
            require(previous == null)
            previous = requireNotNull(value.unsigned())
          }
          key.isName("XRefStm") -> {
            require(!stream && hybrid == null)
            hybrid = requireNotNull(value.unsigned())
          }
          stream && key.isName("Type") -> {
            require(!crossReferenceStream && value.isName("XRef"))
            crossReferenceStream = true
          }
          else -> skipValue(value)
        }
        key = read()
      }
      if (stream) require(crossReferenceStream && read().isWord("stream"))
      previous?.let { pending.addLast(Reference(it)) }
      hybrid?.let { pending.addLast(Reference(it, mustBeStream = true)) }
    }

    private fun skipValue(value: Token) {
      if (value.kind == Kind.ARRAY_OPEN || value.kind == Kind.DICT_OPEN) {
        val closing = ArrayDeque<Kind>()
        closing.addLast(if (value.kind == Kind.ARRAY_OPEN) Kind.ARRAY_CLOSE else Kind.DICT_CLOSE)
        while (closing.isNotEmpty()) {
          require(closing.size <= maxMetadataDepth)
          when (val kind = read().kind) {
            Kind.ARRAY_OPEN -> closing.addLast(Kind.ARRAY_CLOSE)
            Kind.DICT_OPEN -> closing.addLast(Kind.DICT_CLOSE)
            Kind.ARRAY_CLOSE, Kind.DICT_CLOSE -> require(closing.removeLast() == kind)
            else -> Unit
          }
        }
      } else if (value.kind == Kind.WORD) {
        require(value.isWord("true") || value.isWord("false") || value.isWord("null") || value.isNumber())
        if (value.unsigned() != null && peek().unsigned() != null) {
          read()
          require(read().isWord("R"))
        }
      } else {
        require(value.kind == Kind.NAME || value.kind == Kind.STRING)
      }
    }

    private fun seek(offset: Int) {
      index = offset
      cached = null
    }

    private fun advance(): Char {
      require(index < bytes.size && remaining-- > 0)
      return bytes[index++].toInt().toChar()
    }

    private fun isLineEnd(at: Int) = bytes[at].toInt() == 10 || bytes[at].toInt() == 13

    private fun skipTrivia(end: Int = bytes.size) {
      while (index < end) {
        when {
          isPdfSpace(bytes[index]) -> advance()
          bytes[index].toInt() == '%'.code -> while (index < end && !isLineEnd(index)) advance()
          else -> return
        }
      }
    }

    private fun isTokenEnd(at: Int) = at == bytes.size || isPdfSpace(bytes[at]) ||
      bytes[at].toInt().toChar() in "()<>[]{}/%"

    private fun peek(): Token = cached ?: nextToken().also { cached = it }

    private fun read(): Token = peek().also { cached = null }

    private fun nextToken(): Token {
      skipTrivia()
      val start = index
      val kind = when (val first = advance()) {
        '[' -> Kind.ARRAY_OPEN
        ']' -> Kind.ARRAY_CLOSE
        '/' -> {
          while (!isTokenEnd(index)) advance()
          Kind.NAME
        }
        '(' -> {
          var depth = 1
          while (depth > 0) {
            when (advance()) {
              '\\' -> advance()
              '(' -> depth++
              ')' -> depth--
            }
          }
          Kind.STRING
        }
        '<' -> {
          if (bytes.getOrNull(index)?.toInt() == '<'.code) {
            advance()
            Kind.DICT_OPEN
          } else {
            while (index < bytes.size && bytes[index].toInt() != '>'.code) {
              require(isPdfSpace(bytes[index]) || bytes[index].toInt().toChar().digitToIntOrNull(16) != null)
              advance()
            }
            require(advance() == '>')
            Kind.STRING
          }
        }
        '>' -> {
          require(advance() == '>')
          Kind.DICT_CLOSE
        }
        else -> {
          require(first !in "){}")
          while (!isTokenEnd(index)) advance()
          Kind.WORD
        }
      }
      return Token(kind, start, index)
    }

    private fun Token.isWord(word: String): Boolean = kind == Kind.WORD && end - start == word.length &&
      word.indices.all { bytes[start + it].toInt() == word[it].code }

    private fun Token.isName(word: String): Boolean {
      if (kind != Kind.NAME) return false
      var at = start + 1
      for (letter in word) {
        if (at >= end) return false
        val raw = bytes[at++].toInt().toChar()
        val code = if (raw == '#' && at + 1 < end) {
          val high = bytes[at++].toInt().toChar().digitToIntOrNull(16) ?: return false
          val low = bytes[at++].toInt().toChar().digitToIntOrNull(16) ?: return false
          high * 16 + low
        } else raw.code
        if (code != letter.code) return false
      }
      return at == end
    }

    private fun Token.unsigned(): Int? {
      if (kind != Kind.WORD) return null
      var result = 0
      for (at in start until end) {
        val digit = bytes[at].toInt() - '0'.code
        if (digit !in 0..9 || result > (Int.MAX_VALUE - digit) / 10) return null
        result = result * 10 + digit
      }
      return result
    }

    private fun Token.isNumber(): Boolean {
      var digits = 0
      var dot = false
      for (at in start until end) {
        when (bytes[at].toInt().toChar()) {
          '+', '-' -> if (at != start) return false
          '.' -> if (dot) return false else dot = true
          in '0'..'9' -> digits++
          else -> return false
        }
      }
      return digits > 0
    }
  }
}
