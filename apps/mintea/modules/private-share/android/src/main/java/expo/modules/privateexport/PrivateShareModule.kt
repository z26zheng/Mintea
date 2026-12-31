package expo.modules.privateexport

import androidx.core.app.ActivityCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class PrivateShareModule : Module() {
  private val requests = ChooserRequests()

  override fun definition() = ModuleDefinition {
    Name("MinteaPrivateShare")

    // Expo unregisters a contract's callback when the launching Activity dies.
    // Its replacement can resume while covered. Wait for Android's actual result
    // and ignore the recipient's data and status, including on cancellation.
    OnActivityResult { _, (requestCode) ->
      requests.returned(requestCode)
    }

    AsyncFunction("shareAsync") Coroutine { folder: String, filename: String ->
      withContext(Dispatchers.Main.immediate) {
        requests.present { requestCode ->
          val activity = appContext.throwingActivity
          // A Mintea dialog can own window focus while the host remains resumed.
          check(!activity.isFinishing && !activity.isDestroyed &&
            (activity as? LifecycleOwner)?.lifecycle?.currentState == Lifecycle.State.RESUMED)
          ActivityCompat.startActivityForResult(activity, PrivateShare.chooser(activity, folder, filename), requestCode, null)
        }
      }
    }
  }
}
