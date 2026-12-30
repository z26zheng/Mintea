package expo.modules.privateexport

import android.content.Context
import android.content.Intent
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class PrivateShareModule : Module() {
  private lateinit var launcher: AppContextActivityResultLauncher<Int, Unit>
  private var presenting = false
  private var nextChooser: Intent? = null

  override fun definition() = ModuleDefinition {
    Name("MinteaPrivateShare")

    RegisterActivityContracts {
      launcher = registerForActivityResult(object : AppContextActivityResultContract<Int, Unit> {
        // Expo persists the contract input on rotation. Pass only a sentinel and consume
        // the prepared chooser once, without persisting or replaying its private URI.
        override fun createIntent(context: Context, input: Int): Intent =
          checkNotNull(nextChooser).also { nextChooser = null }

        // A dismissal is not proof of a save. Ignore any data returned by a recipient.
        override fun parseResult(input: Int, resultCode: Int, intent: Intent?) = Unit
      })
    }

    AsyncFunction("shareAsync") Coroutine { folder: String, filename: String ->
      withContext(Dispatchers.Main.immediate) {
        check(!presenting)
        presenting = true
        try {
          val activity = appContext.throwingActivity
          // A Mintea dialog can own window focus while the host remains resumed.
          check(!activity.isFinishing && !activity.isDestroyed &&
            (activity as? LifecycleOwner)?.lifecycle?.currentState == Lifecycle.State.RESUMED)
          nextChooser = PrivateShare.chooser(activity, folder, filename)
          launcher.launch(0)
        } finally {
          nextChooser = null
          presenting = false
        }
      }
    }
  }
}
