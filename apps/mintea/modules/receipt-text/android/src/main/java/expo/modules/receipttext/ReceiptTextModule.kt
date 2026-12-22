package expo.modules.receipttext

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ReceiptTextModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MinteaReceiptText")

    Constant("available") { ReceiptTextRecognizer.available }

    AsyncFunction("recognize") { bytes: ByteArray, promise: Promise ->
      ReceiptTextRecognizer.recognize(bytes, promise)
    }
  }
}
