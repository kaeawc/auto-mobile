package dev.jasonpearson.automobile.ctrlproxy.prototype

import android.os.Looper
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
class ChoreographerPrototypeFrameWaiterTest {
  @Test
  fun `a deadline releases the caller while the main looper is starved`() = runTest {
    // Robolectric's paused main looper runs nothing until idled, as a starved main thread
    // would.
    val mainLooper = shadowOf(Looper.getMainLooper())

    val result = withTimeoutOrNull(2_500) { ChoreographerPrototypeFrameWaiter.awaitFrames(2) }

    assertNull(result)
    assertEquals(2_500, currentTime)
    // The queued registration and its removal then run harmlessly once the thread recovers.
    mainLooper.idle()
  }
}
