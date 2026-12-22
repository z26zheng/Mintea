package expo.modules.receipttext

import expo.modules.kotlin.Promise

internal object ReceiptTextRecognizer {
  const val available = false

  @Suppress("UNUSED_PARAMETER")
  fun recognize(bytes: ByteArray, promise: Promise) {
    promise.reject("ERR_RECEIPT_SCAN_UNAVAILABLE", "On-device picture reading is unavailable in this build.", null)
  }
}
