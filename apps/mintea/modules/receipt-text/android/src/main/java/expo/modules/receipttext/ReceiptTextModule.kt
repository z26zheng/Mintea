package expo.modules.receipttext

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
      try {
        val context = requireNotNull(appContext.reactContext)
        promise.resolve(ReceiptTextRecognizer.recognize(context, bytes))
      } catch (_: Exception) {
        rejectScan(promise)
      } catch (_: LinkageError) {
        rejectScan(promise)
      }
    }.runOnQueue(CoroutineScope(Dispatchers.Default))
  }

  private fun rejectScan(promise: Promise) {
    promise.reject("ERR_RECEIPT_SCAN", "Could not read item prices from this picture.", null)
  }
}
