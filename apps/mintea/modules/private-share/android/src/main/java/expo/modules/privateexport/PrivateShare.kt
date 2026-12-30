package expo.modules.privateexport

import android.content.ClipData
import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import java.io.File

internal object PrivateShare {
  private val exportFolder = Regex("""[0-9]+-[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}""")
  private val basename = Regex("""(?:mintea-[a-zA-Z0-9-]+|receipt)\.[a-z]+""")

  fun chooser(context: Context, folder: String, filename: String): Intent {
    // Accept only the single nonempty file staged by nativeFiles.ts. The existing
    // Expo provider also serves other paths, so never accept a caller-provided URI.
    require(exportFolder.matches(folder) && basename.matches(filename))
    val mime = when (filename.substringAfterLast('.')) {
      "csv" -> "text/csv"
      "ics" -> "text/calendar"
      "txt" -> "text/plain"
      "json" -> "application/json"
      "pdf" -> "application/pdf"
      "jpg" -> "image/jpeg"
      "png" -> "image/png"
      else -> throw IllegalArgumentException("Unsupported export format")
    }
    val file = File(context.cacheDir.canonicalFile, "mintea-exports/$folder/$filename")
    require(file.canonicalFile == file && file.isFile && file.length() > 0)
    val uri = FileProvider.getUriForFile(context, context.packageName + ".SharingFileProvider", file)
    val send = Intent(Intent.ACTION_SEND).apply {
      type = mime
      putExtra(Intent.EXTRA_STREAM, uri)
      clipData = ClipData("Mintea export", arrayOf(mime), ClipData.Item(uri))
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    // Android 8's ChooserActivity already reads this key on the OUTER intent.
    // The SDK named it Intent.EXTRA_AUTO_LAUNCH_SINGLE_CHOICE starting at API 29.
    return Intent.createChooser(send, "Save or share a copy")
      .putExtra("android.intent.extra.AUTO_LAUNCH_SINGLE_CHOICE", false)
  }
}
