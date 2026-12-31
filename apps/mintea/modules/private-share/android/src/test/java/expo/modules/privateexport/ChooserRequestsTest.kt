package expo.modules.privateexport

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ChooserRequestsTest {
  @Test(timeout = 5000)
  fun onlyTheMatchingReturnCanFinishEachShare() = runBlocking {
    val requests = ChooserRequests()
    val launches = mutableListOf<Int>()
    val first = launch(start = CoroutineStart.UNDISPATCHED) {
      requests.present { launches.add(it) }
    }
    val original = launches.single()
    assertTrue(original in 0..0xffff)
    // The original host can disappear. A different Activity can deliver an
    // unrelated result (e.g. a device unlock) before the chooser returns.
    requests.returned(6)
    requests.returned(4137)
    yield()
    assertTrue(first.isActive)
    val overlap = runCatching { requests.present { launches.add(it) } }
    assertTrue(overlap.exceptionOrNull() is IllegalStateException)
    assertEquals(listOf(original), launches)
    requests.returned(original)
    first.join()
    val second = launch(start = CoroutineStart.UNDISPATCHED) {
      requests.present { launches.add(it) }
    }
    assertEquals(2, launches.size)
    assertNotEquals(original, launches.last())
    requests.returned(original)
    yield()
    assertTrue(second.isActive)
    requests.returned(launches.last())
    second.join()
    assertFalse(second.isCancelled)
  }

  @Test(timeout = 5000)
  fun aLateResultFromAnOldModuleCannotFinishANewRequest() = runBlocking {
    val original = ChooserRequests()
    var oldCode = -1
    val abandoned = launch(start = CoroutineStart.UNDISPATCHED) {
      original.present { oldCode = it }
    }
    abandoned.cancelAndJoin()

    val replacement = ChooserRequests()
    var newCode = -1
    val current = launch(start = CoroutineStart.UNDISPATCHED) {
      replacement.present { newCode = it }
    }
    assertNotEquals(oldCode, newCode)
    replacement.returned(oldCode)
    yield()
    assertTrue(current.isActive)
    replacement.returned(newCode)
    current.join()
    assertFalse(current.isCancelled)
  }

  @Test(timeout = 5000)
  fun launchFailureAndCancellationReleaseTheNextRequest() = runBlocking {
    val requests = ChooserRequests()
    val failure = IllegalArgumentException("Cannot open chooser")
    assertTrue(runCatching { requests.present { throw failure } }.exceptionOrNull() === failure)
    var abandoned = -1
    val canceled = launch(start = CoroutineStart.UNDISPATCHED) {
      requests.present { abandoned = it }
    }
    canceled.cancelAndJoin()
    requests.present { next ->
      assertNotEquals(abandoned, next)
      requests.returned(abandoned)
      requests.returned(next)
    }
  }
}
