package expo.modules.privateexport

import kotlinx.coroutines.CompletableDeferred

/** Main-thread state shared by the original Activity and its replacement. */
internal class ChooserRequests {
  private class Request(val code: Int) {
    val closed = CompletableDeferred<Unit>()
  }

  private var pending: Request? = null

  suspend fun present(show: (Int) -> Unit) {
    check(pending == null)
    val request = Request(nextCode)
    nextCode = if (nextCode == LAST_CODE) FIRST_CODE else nextCode + 1
    pending = request
    try {
      show(request.code)
      request.closed.await()
    } finally {
      pending = null
    }
  }

  fun returned(code: Int) {
    val request = pending ?: return
    if (code == request.code) request.closed.complete(Unit)
  }

  private companion object {
    // Reserve a small range below AndroidX and Expo's 0x10000 boundary.
    // Advance across module instances so a late result cannot close the next share.
    const val FIRST_CODE = 0x4D00
    const val LAST_CODE = 0x4DFF
    var nextCode = FIRST_CODE
  }
}
