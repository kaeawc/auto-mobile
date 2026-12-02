package dev.jasonpearson.automobile.ctrlproxy.prototype

import android.content.Context
import android.view.View
import android.view.ViewGroup
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.android.controller.ActivityController

/** The activity draws edge to edge; its saved content must stay clear of the system bars. */
@RunWith(RobolectricTestRunner::class)
class SavedPrototypeActivityInsetsTest {
  @get:Rule val compose = createComposeRule()

  private val store = FakeSavedPrototypeStore()
  private var controller: ActivityController<SavedPrototypeActivity>? = null
  private val context = ApplicationProvider.getApplicationContext<Context>()

  @Before
  fun configure() {
    SavedPrototypeActivityDependencies.store = { store }
    SavedPrototypeActivityDependencies.isUserUnlocked = { true }
    // Unconfined, as in SavedPrototypeActivityTest: loading and flushing finish inside waitForIdle.
    val unconfined = UnconfinedTestDispatcher()
    SavedPrototypeActivityDependencies.ioDispatcher = unconfined
    SavedPrototypeActivityDependencies.flushScope = CoroutineScope(unconfined)
    SavedPrototypeActivityDependencies.clock = { 42L }
    SavedPrototypeEvents.reset()
    store.stored["panel"] = savedPrototypeFixture()
  }

  @After
  fun reset() {
    controller?.pause()?.stop()?.destroy()
    SavedPrototypeActivityDependencies.reset()
    SavedPrototypeEvents.reset()
  }

  private fun composeView(view: View): View? =
    if (view is RootForTest) view
    else if (view is ViewGroup)
      (0 until view.childCount).firstNotNullOfOrNull { composeView(view.getChildAt(it)) }
    else null

  private fun SemanticsNode.find(tag: String): SemanticsNode? =
    if (config.contains(SemanticsProperties.TestTag) && config[SemanticsProperties.TestTag] == tag)
      this
    else children.firstNotNullOfOrNull { it.find(tag) }

  @Test
  fun `saved content starts below the status bar the activity draws under`() {
    // #18901: a 128 px status bar took the tap aimed at a top-row button's centre.
    val launched =
      Robolectric.buildActivity(
          SavedPrototypeActivity::class.java,
          SavedPrototypeLaunch.intent(context, "panel"),
        )
        .setup()
    controller = launched
    compose.waitForIdle()
    val view = checkNotNull(composeView(launched.get().window.decorView))
    val savedTop = {
      checkNotNull((view as RootForTest).semanticsOwner.rootSemanticsNode.find("saved-node"))
        .boundsInRoot
        .top
    }
    assertTrue("Without insets the content starts at the top", savedTop() < 128f)

    ViewCompat.dispatchApplyWindowInsets(
      view,
      WindowInsetsCompat.Builder()
        .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, 128, 0, 0))
        .setVisible(WindowInsetsCompat.Type.statusBars(), true)
        .build(),
    )
    compose.waitForIdle()

    assertTrue("Content must start below the status bar, was ${savedTop()}", savedTop() >= 128f)
  }
}
