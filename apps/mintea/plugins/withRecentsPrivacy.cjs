const { withMainActivity } = require('expo/config-plugins');
const { mergeContents } = require('@expo/config-plugins/build/utils/generateCode');

const livePrivacy = `
  private var minteaResumedForRecents = false
  private var minteaTopResumedForRecents = false
  private var minteaLeavingForRecents = false
  private var minteaRecentsDisposed = false
  private val minteaRecentsRoots = mutableSetOf<android.view.View>()
  private val minteaRecentsCovers = mutableMapOf<android.view.View, android.graphics.drawable.ColorDrawable>()
  private val minteaRecentsAfterFocus = Runnable { updateMinteaRecentsPrivacy() }
  private val minteaRecentsFocus = android.view.ViewTreeObserver.OnWindowFocusChangeListener { focused ->
    if (focused) minteaLeavingForRecents = false
    refreshMinteaRecentsPrivacy()
  }
  private val minteaRecentsLayout = android.view.View.OnLayoutChangeListener { root, _, _, _, _, _, _, _, _ ->
    minteaRecentsCovers[root]?.let { cover ->
      cover.setBounds(0, 0, root.width, root.height)
      root.invalidate()
    }
  }

  override fun onResume() {
    super.onResume()
    minteaResumedForRecents = true
    minteaLeavingForRecents = false
    refreshMinteaRecentsPrivacy()
  }

  override fun onUserLeaveHint() {
    minteaLeavingForRecents = true
    refreshMinteaRecentsPrivacy()
    super.onUserLeaveHint()
  }

  override fun onTopResumedActivityChanged(isTopResumedActivity: Boolean) {
    minteaTopResumedForRecents = isTopResumedActivity
    if (isTopResumedActivity) minteaLeavingForRecents = false
    refreshMinteaRecentsPrivacy()
    super.onTopResumedActivityChanged(isTopResumedActivity)
  }

  override fun onPause() {
    minteaResumedForRecents = false
    refreshMinteaRecentsPrivacy()
    super.onPause()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    if (hasFocus) minteaLeavingForRecents = false
    refreshMinteaRecentsPrivacy()
    super.onWindowFocusChanged(hasFocus)
  }

  override fun onMultiWindowModeChanged(inMultiWindow: Boolean, configuration: android.content.res.Configuration) {
    super.onMultiWindowModeChanged(inMultiWindow, configuration)
    refreshMinteaRecentsPrivacy()
  }

  override fun onDestroy() {
    minteaRecentsDisposed = true
    window.peekDecorView()?.removeCallbacks(minteaRecentsAfterFocus)
    minteaRecentsRoots.toList().forEach(::forgetMinteaRecentsRoot)
    super.onDestroy()
  }

  private fun refreshMinteaRecentsPrivacy() {
    if (android.os.Build.VERSION.SDK_INT < 33 || minteaRecentsDisposed) return
    updateMinteaRecentsPrivacy()
    // During a dialog handoff, the next window may gain focus after the
    // activity callback. Register its listener as soon as it is attached.
    window.peekDecorView()?.let { decor ->
      decor.removeCallbacks(minteaRecentsAfterFocus)
      decor.postOnAnimation(minteaRecentsAfterFocus)
    }
  }

  private fun updateMinteaRecentsPrivacy() {
    if (android.os.Build.VERSION.SDK_INT < 33 || minteaRecentsDisposed) return
    val decor = window.peekDecorView() ?: return
    val token = decor.applicationWindowToken
    val roots = android.view.inspector.WindowInspector.getGlobalWindowViews().filter { root ->
      root.isAttachedToWindow && (root === decor ||
        (token != null && root.applicationWindowToken == token) || minteaOwnsRecentsRoot(root))
    }.toSet()
    (minteaRecentsRoots - roots).forEach(::forgetMinteaRecentsRoot)
    for (root in roots) {
      if (minteaRecentsRoots.add(root)) {
        root.viewTreeObserver.addOnWindowFocusChangeListener(minteaRecentsFocus)
        root.addOnLayoutChangeListener(minteaRecentsLayout)
      }
    }

    // An owned dialog can move focus away from the main decor without
    // leaving the task. Split screen can keep Mintea visible without focus.
    val interactive = minteaResumedForRecents && (isInMultiWindowMode ||
      (minteaTopResumedForRecents && !minteaLeavingForRecents && roots.any { it.hasWindowFocus() }))
    for (root in roots) {
      if (interactive) {
        minteaRecentsCovers.remove(root)?.let { root.overlay.remove(it) }
      } else {
        minteaRecentsCovers.getOrPut(root) {
          android.graphics.drawable.ColorDrawable(0xFF0E1513.toInt()).also {
            // ViewOverlay invalidates just the bounds at insertion. An empty
            // drawable can leave the previous frame in a live Recents tile.
            it.setBounds(0, 0, root.width, root.height)
            root.overlay.add(it)
            root.invalidate()
          }
        }
      }
    }
  }

  private fun minteaOwnsRecentsRoot(root: android.view.View): Boolean {
    var context = root.context
    while (context is android.content.ContextWrapper) {
      if (context is android.app.Activity) return context === this
      val base = context.baseContext ?: return false
      if (base === context) return false
      context = base
    }
    return false
  }

  private fun forgetMinteaRecentsRoot(root: android.view.View) {
    minteaRecentsRoots.remove(root)
    minteaRecentsCovers.remove(root)?.let { root.overlay.remove(it) }
    val observer = root.viewTreeObserver
    if (observer.isAlive) observer.removeOnWindowFocusChangeListener(minteaRecentsFocus)
    root.removeOnLayoutChangeListener(minteaRecentsLayout)
  }
`;

// Android 13 suppresses stored thumbnails independently of screenshots.
// A native decor cover also protects the live task while Recents is open.
function protectRecents(contents) {
  const withSnapshotsDisabled = mergeContents({
    src: contents,
    tag: 'mintea-recents-privacy',
    comment: '    //',
    anchor: /super\.onCreate\(null\)/,
    offset: 1,
    newSrc: '    if (android.os.Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)',
  }).contents;
  return mergeContents({
    src: withSnapshotsDisabled,
    tag: 'mintea-live-recents-privacy',
    comment: '  //',
    anchor: /^class MainActivity\s*:\s*ReactActivity\(\)\s*\{/,
    offset: 1,
    newSrc: livePrivacy.trimEnd(),
  }).contents;
}

module.exports = (config) => withMainActivity(config, (result) => {
  if (result.modResults.language !== 'kt') throw new Error('Mintea expects Expo’s Kotlin MainActivity.');
  result.modResults.contents = protectRecents(result.modResults.contents);
  return result;
});
module.exports.protectRecents = protectRecents;
