package dev.jasonpearson.automobile.ctrlproxy.prototype

import android.view.View
import androidx.compose.ui.platform.ComposeView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.findViewTreeLifecycleOwner
import dev.jasonpearson.automobile.ctrlproxy.ScreenshotController
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.BeforeClass
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** Records frame waits; [gate] holds them open, [never] makes them outlast any timeout. */
private class FakePrototypeFrameWaiter(private val history: MutableList<String>) :
  PrototypeFrameWaiter {
  var gate: CompletableDeferred<Unit>? = null
  var never = false
  var delayMillis = 0L

  override suspend fun awaitFrames(count: Int) {
    history += "frames:$count"
    delay(delayMillis)
    gate?.await()
    if (never) awaitCancellation()
  }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [30])
class PrototypeHideForCaptureTest {
  companion object {
    @JvmStatic
    @BeforeClass
    fun warmRuntime() {
      runTest {}
      PrototypeRequest()
    }
  }

  private val history = mutableListOf<String>()
  private lateinit var main: FakePrototypeMainThread
  private lateinit var manager: RecordingPrototypeWindowManager
  private lateinit var frames: FakePrototypeFrameWaiter
  private lateinit var host: PrototypeHost
  private var blocked = false

  @Before
  fun setUp() {
    history.clear()
    blocked = false
    main = FakePrototypeMainThread()
    manager = RecordingPrototypeWindowManager(main, history)
    frames = FakePrototypeFrameWaiter(history)
    host =
      DefaultPrototypeHost(
        RuntimeEnvironment.getApplication(),
        manager,
        isViewAttached = manager::isViewAttached,
        sdkInt = 30,
        firstRenderWaiter = PrototypeFirstRenderWaiter { _, _ -> true },
        mainThread = main,
        settleTimer = FakePrototypeSettleTimer(history),
        backScope = CoroutineScope(Dispatchers.Unconfined),
        frames = frames,
        isBlocked = { blocked },
      )
    ComposeView(RuntimeEnvironment.getApplication())
  }

  private fun visibility(): String =
    if (manager.view!!.visibility == View.VISIBLE) "visible" else "hidden"

  @Test
  fun `capture never restores a surface suspended by its own foreground scope`() = runTest {
    var suspended = false
    assertTrue(host.show(PrototypeRequest(isSuspended = { suspended })))
    host.withHiddenForCapture { suspended = true }
    assertFalse(host.isShowing)
    assertEquals(1, manager.removals)
  }

  @Test
  fun `hides, waits for frames, captures, then restores`() = runTest {
    host.show()
    history.clear()
    val lifecycle = checkNotNull(manager.view!!.findViewTreeLifecycleOwner()).lifecycle
    assertEquals(Lifecycle.State.RESUMED, lifecycle.currentState)
    val capture = host.withHiddenForCapture {
      assertEquals(Lifecycle.State.STARTED, lifecycle.currentState)
      history += "capture:${visibility()}"
      "pixels"
    }
    assertEquals(Lifecycle.State.RESUMED, lifecycle.currentState)
    assertEquals(listOf("frames:2", "capture:hidden"), history)
    assertEquals(PrototypeHiddenCapture("pixels", prototypeExcluded = true), capture)
    assertEquals(View.VISIBLE, manager.view!!.visibility)
    // Visibility only: the window's layout params and attachment are untouched.
    assertTrue(manager.updated.isEmpty())
    assertEquals(0, manager.removals)
  }

  @Test
  fun `restores when the capture fails`() = runTest {
    host.show()
    val error = runCatching {
      host.withHiddenForCapture { error("capture failed") }
    }
      .exceptionOrNull()
    assertEquals("capture failed", error?.message)
    assertEquals(View.VISIBLE, manager.view!!.visibility)
  }

  @Test
  fun `restores when the caller is cancelled while hidden`() = runTest {
    host.show()
    val started = CompletableDeferred<Unit>()
    val job =
      async(start = CoroutineStart.UNDISPATCHED) {
        host.withHiddenForCapture {
          started.complete(Unit)
          awaitCancellation()
        }
      }
    started.await()
    assertEquals(View.INVISIBLE, manager.view!!.visibility)
    job.cancel()
    runCatching { job.await() }
    assertEquals(View.VISIBLE, manager.view!!.visibility)
  }

  @Test
  fun `restores when cancelled during the frame wait`() = runTest {
    host.show()
    frames.gate = CompletableDeferred()
    var captured = false
    val job =
      async(start = CoroutineStart.UNDISPATCHED) { host.withHiddenForCapture { captured = true } }
    assertEquals(View.INVISIBLE, manager.view!!.visibility)
    job.cancel()
    runCatching { job.await() }
    assertFalse(captured)
    assertEquals(View.VISIBLE, manager.view!!.visibility)
  }

  @Test
  fun `unconfirmed hide still captures but reports the prototype may be included`() = runTest {
    host.show()
    frames.never = true
    val capture = host.withHiddenForCapture(frameTimeoutMillis = 50) { "capture:${visibility()}" }
    assertEquals(PrototypeHiddenCapture("capture:hidden", prototypeExcluded = false), capture)
    assertEquals(View.VISIBLE, manager.view!!.visibility)
  }

  @Test
  fun `a capture past the hidden bound is cancelled and the prototype restored`() = runTest {
    host.show()
    val error = runCatching {
      host.withHiddenForCapture(maxHiddenMillis = 100) { awaitCancellation() }
    }
      .exceptionOrNull()
    assertTrue(error is IllegalStateException)
    assertEquals(View.VISIBLE, manager.view!!.visibility)
  }

  @Test
  fun `without a window the capture runs as is and excludes no prototype`() = runTest {
    val capture = host.withHiddenForCapture { "pixels" }
    assertEquals(PrototypeHiddenCapture("pixels", prototypeExcluded = true), capture)
    assertTrue(history.none { it.startsWith("frames") })
  }

  @Test
  fun `hide and restore post to main when called off it`() = runTest {
    host.show()
    main.onMain = false
    val job =
      async(start = CoroutineStart.UNDISPATCHED) { host.withHiddenForCapture { visibility() } }
    assertEquals(View.VISIBLE, manager.view!!.visibility)
    main.drain()
    // The hide ran on main; the capture then posts the restore.
    testScheduler.runCurrent()
    main.drain()
    assertEquals(PrototypeHiddenCapture("hidden", prototypeExcluded = true), job.await())
    assertEquals(View.VISIBLE, manager.view!!.visibility)
  }

  @Test
  fun `a restore never re-shows a prototype blocked during the capture`() = runTest {
    host.show()
    val view = manager.view!!
    // Suspension (its app left the front) or the lock screen lands while the prototype is hidden.
    host.withHiddenForCapture { blocked = true }
    assertEquals(View.INVISIBLE, view.visibility)
    assertFalse(host.isShowing)
    assertEquals(1, manager.removals)
  }

  @Test
  fun `a suspended prototype has no window, so the capture treats it as not showing`() = runTest {
    host.show()
    blocked = true
    assertTrue(host.relayout()) // the suspension path removes the window
    history.clear()
    val capture = host.withHiddenForCapture { "pixels" }
    assertEquals(PrototypeHiddenCapture("pixels", prototypeExcluded = true), capture)
    assertTrue(history.none { it.startsWith("frames") })
    assertFalse(host.isShowing)
  }

  /** The deadline the controller puts over the whole call; the host itself must honour it. */
  private suspend fun <T> withinDeadline(block: suspend () -> T): T? =
    withTimeoutOrNull(ScreenshotController.CAPTURE_TIMEOUT_MS) { block() }

  @Test
  fun `a starved main thread during the hide times out within the deadline and never hides`() =
    runTest {
      host.show()
      main.onMain = false // every post to main queues and nothing runs it
      var captured = false
      val capture = withinDeadline { host.withHiddenForCapture { captured = true } }
      assertEquals(null, capture)
      // The deadline, then the restore's own bound: a starved main thread is not waited on longer.
      assertEquals(
        ScreenshotController.CAPTURE_TIMEOUT_MS + DEFAULT_RESTORE_AWAIT_MILLIS,
        testScheduler.currentTime,
      )
      assertFalse(captured)
      // The thread recovers: the abandoned hide is skipped and the restore finds nothing to undo.
      main.drain()
      assertEquals(View.VISIBLE, manager.view!!.visibility)
      assertTrue(history.none { it.startsWith("frames") })
    }

  @Test
  fun `a timeout with the main thread starved after the hide still restores visibility`() =
    runTest {
      host.show()
      frames.delayMillis = 100
      val capture = async {
        withinDeadline { host.withHiddenForCapture { awaitCancellation() } }
      }
      runCurrent()
      assertEquals(View.INVISIBLE, manager.view!!.visibility)
      main.onMain = false // the main thread stalls while the capture is hidden
      advanceTimeBy(ScreenshotController.CAPTURE_TIMEOUT_MS)
      assertEquals(null, capture.await())
      // The call returned at its deadline plus the bounded restore wait, not stuck behind main.
      assertEquals(
        ScreenshotController.CAPTURE_TIMEOUT_MS + DEFAULT_RESTORE_AWAIT_MILLIS,
        testScheduler.currentTime,
      )
      assertEquals(View.INVISIBLE, manager.view!!.visibility)
      main.drain()
      assertEquals(View.VISIBLE, manager.view!!.visibility)
    }

  @Test
  fun `a stalled hide does not hold the next hidden capture past its own deadline`() = runTest {
    host.show()
    main.onMain = false
    assertEquals(null, withinDeadline { host.withHiddenForCapture { "first" } })
    val firstEnd = testScheduler.currentTime
    // The hide the first call gave up on, then its restore.
    assertEquals(2, main.pending.size)
    // The lock was released: the next call reaches its own hide (a third post) instead of waiting
    // on the first, and gets its own full deadline.
    val second = async { withinDeadline { host.withHiddenForCapture { "second" } } }
    runCurrent()
    assertEquals(3, main.pending.size)
    assertEquals(null, second.await())
    assertEquals(
      firstEnd + ScreenshotController.CAPTURE_TIMEOUT_MS + DEFAULT_RESTORE_AWAIT_MILLIS,
      testScheduler.currentTime,
    )
    main.drain()
    assertEquals(View.VISIBLE, manager.view!!.visibility)
    main.onMain = true
    assertEquals(
      PrototypeHiddenCapture("hidden", prototypeExcluded = true),
      host.withHiddenForCapture { visibility() },
    )
    assertEquals(View.VISIBLE, manager.view!!.visibility)
  }

  @Test
  fun `the restore ran on main before the reply`() = runTest {
    host.show()
    main.onMain = false
    val capture =
      async(start = CoroutineStart.UNDISPATCHED) { host.withHiddenForCapture { visibility() } }
    main.drain() // the hide
    runCurrent()
    // The capture is done and its restore is queued: the reply waits for it.
    assertEquals(1, main.pending.size)
    assertFalse(capture.isCompleted)
    main.drain()
    runCurrent()
    assertEquals(View.VISIBLE, manager.view!!.visibility)
    assertTrue(capture.isCompleted)
    assertEquals(PrototypeHiddenCapture("hidden", prototypeExcluded = true), capture.await())
  }

  @Test
  fun `a restore stuck behind a starved main thread does not hold the reply past its bound`() =
    runTest {
      host.show()
      main.onMain = false
      val capture =
        async(start = CoroutineStart.UNDISPATCHED) { host.withHiddenForCapture { visibility() } }
      main.drain()
      runCurrent()
      assertFalse(capture.isCompleted)
      advanceTimeBy(DEFAULT_RESTORE_AWAIT_MILLIS - 1)
      runCurrent()
      assertFalse(capture.isCompleted)
      advanceTimeBy(1)
      runCurrent()
      assertTrue(capture.isCompleted)
      assertEquals(PrototypeHiddenCapture("hidden", prototypeExcluded = true), capture.await())
      // The queued restore still runs once main recovers, and the capture lock is free again.
      assertEquals(View.INVISIBLE, manager.view!!.visibility)
      main.drain()
      assertEquals(View.VISIBLE, manager.view!!.visibility)
    }

  @Test
  fun `a host given shared restores queues its restore and leaves the wait to the caller`() =
    runTest {
      host.show()
      main.onMain = false
      val restores = CaptureRestores()
      val capture =
        async(start = CoroutineStart.UNDISPATCHED) {
          host.withHiddenForCapture(restores = restores) { visibility() }
        }
      main.drain() // the hide
      runCurrent()
      // The reply does not wait for the restore: the caller awaits it with the other hosts'.
      assertTrue(capture.isCompleted)
      assertEquals(0L, testScheduler.currentTime)
      assertEquals(1, main.pending.size)
      val awaited = async { restores.await() }
      runCurrent()
      assertFalse(awaited.isCompleted)
      main.drain()
      runCurrent()
      assertTrue(awaited.isCompleted)
      assertEquals(0L, testScheduler.currentTime)
      assertEquals(View.VISIBLE, manager.view!!.visibility)
    }

  @Test
  fun `a cancelled caller still waits out the restore within its bound`() = runTest {
    host.show()
    val started = CompletableDeferred<Unit>()
    val job =
      async(start = CoroutineStart.UNDISPATCHED) {
        host.withHiddenForCapture {
          started.complete(Unit)
          awaitCancellation()
        }
      }
    started.await()
    main.onMain = false
    job.cancel()
    runCurrent()
    // Cancelled, yet the reply is held for the restore rather than returned at once.
    assertFalse(job.isCompleted)
    assertEquals(1, main.pending.size)
    main.drain()
    runCurrent()
    assertTrue(job.isCancelled)
    assertEquals(View.VISIBLE, manager.view!!.visibility)
  }

  @Test
  fun `a capture that finds no window does not queue a restore`() = runTest {
    main.onMain = false
    val capture =
      async(start = CoroutineStart.UNDISPATCHED) { host.withHiddenForCapture { "pixels" } }
    main.drain() // the hide finds no window
    runCurrent()
    assertEquals(PrototypeHiddenCapture("pixels", prototypeExcluded = true), capture.await())
    assertEquals(0, main.pending.size)
  }

  @Test
  fun `the capture lock wait counts toward the deadline`() = runTest {
    host.show()
    val holder = launch { host.withHiddenForCapture { delay(2_000) } }
    runCurrent()
    // 2000 ms behind the holder + 600 ms of capture is over 2500; 400 ms would not be.
    assertEquals(null, withinDeadline { host.withHiddenForCapture { delay(600) } })
    assertEquals(2_500L, testScheduler.currentTime)
    assertEquals(View.VISIBLE, manager.view!!.visibility)
    holder.join()
    val start = testScheduler.currentTime
    val second = launch { host.withHiddenForCapture { delay(2_000) } }
    runCurrent()
    val fits = withinDeadline { host.withHiddenForCapture { delay(400) } }
    assertEquals(PrototypeHiddenCapture(Unit, prototypeExcluded = true), fits)
    assertEquals(start + 2_400L, testScheduler.currentTime)
    second.join()
  }

  @Test
  fun `the frame wait counts toward the deadline instead of adding to it`() = runTest {
    host.show()
    frames.delayMillis = 400
    // 400 ms of frames + 2200 ms of capture is over 2500; the 500 ms frame bound adds nothing.
    assertEquals(null, withinDeadline { host.withHiddenForCapture { delay(2_200) } })
    assertEquals(2_500L, testScheduler.currentTime)
    assertEquals(View.VISIBLE, manager.view!!.visibility)
    val start = testScheduler.currentTime
    val fits = withinDeadline { host.withHiddenForCapture { delay(2_000) } }
    assertEquals(PrototypeHiddenCapture(Unit, prototypeExcluded = true), fits)
    assertEquals(start + 2_400L, testScheduler.currentTime)
  }
}
