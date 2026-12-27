package expo.modules.receipttext

import android.content.Context
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers

class ReceiptTextModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MinteaReceiptText")

    Constant("available") { true }

    AsyncFunction("recognize") { bytes: ByteArray, promise: Promise ->
      resolveScan(promise) { ReceiptTextRecognizer.recognize(it, bytes) }
    }.runOnQueue(CoroutineScope(Dispatchers.Default))

    AsyncFunction("recognizeWithPicture") { bytes: ByteArray, promise: Promise ->
      resolveScan(promise) { ReceiptTextRecognizer.recognizeWithPicture(it, bytes) }
    }.runOnQueue(CoroutineScope(Dispatchers.Default))

    AsyncFunction("renderPdfPage") { base64: String, pageNumber: Int, promise: Promise ->
      try {
        promise.resolve(ReceiptPdfRenderer.render(requireNotNull(appContext.reactContext), base64, pageNumber))
      } catch (_: Exception) {
        promise.reject("ERR_RECEIPT_PDF", "Could not preview this PDF.", null)
      } catch (_: LinkageError) {
        promise.reject("ERR_RECEIPT_PDF", "Could not preview this PDF.", null)
      }
    }.runOnQueue(CoroutineScope(Dispatchers.IO))
  }

  private fun resolveScan(promise: Promise, recognize: (Context) -> Any) {
    try {
      promise.resolve(recognize(requireNotNull(appContext.reactContext)))
    } catch (_: Exception) {
      promise.reject("ERR_RECEIPT_SCAN", "Could not read item prices from this picture.", null)
    } catch (_: LinkageError) {
      promise.reject("ERR_RECEIPT_SCAN", "Could not read item prices from this picture.", null)
    }
  }
}
