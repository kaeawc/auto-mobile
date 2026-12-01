package dev.jasonpearson.automobile.ctrlproxy.prototype

import android.os.Looper
import java.time.Duration
import kotlinx.coroutines.async
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
class ChoreographerPrototypeFrameWaiterTest {
  // Robolectric's paused main looper runs nothing until idled, as a starved main thread would.
  private val mainLooper = shadowOf(Looper.getMainLooper())

  @Test
  fun `a deadline releases the caller while the main looper is starved`() = runTest {
    val result = withTimeoutOrNull(2_500) { ChoreographerPrototypeFrameWaiter.awaitFrames(2) }

    assertNull(result)
    assertEquals(2_500, currentTime)
    // The queued registration and its removal then run harmlessly once the thread recovers.
    mainLooper.idle()
  }

  @Test
  fun `the waiter completes once the main thread renders frames`() = runTest {
    val waited = async {
      withTimeoutOrNull(2_500) { ChoreographerPrototypeFrameWaiter.awaitFrames(2) }
    }
    testScheduler.runCurrent()

    // Two vsyncs: the first frame callback registers the second wait.
    repeat(2) {
      mainLooper.idleFor(Duration.ofMillis(100))
      testScheduler.runCurrent()
    }

    assertNotNull("awaitFrames never saw a frame", waited.await())
    assertTrue("completed only at the deadline", currentTime < 2_500)
  }
}
