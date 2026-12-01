package dev.jasonpearson.automobile.ctrlproxy

import android.os.Looper
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class ScreenshotCallbackExecutorTest {
  private val executor = ScreenshotCallbackExecutor(threadName = "screenshot-callback-test")

  @After
  fun tearDown() {
    executor.close()
  }

  @Test
  fun runsCallbacksOffTheMainThread() {
    val ran = CountDownLatch(1)
    var threadName: String? = null
    var onMainLooper = true

    executor.execute {
      threadName = Thread.currentThread().name
      onMainLooper = Looper.myLooper() == Looper.getMainLooper()
      ran.countDown()
    }

    assertTrue(ran.await(1, TimeUnit.SECONDS))
    assertEquals("screenshot-callback-test", threadName)
    assertFalse(onMainLooper)
  }

  @Test
  fun dropsCallbacksAfterClose() {
    executor.execute {}
    executor.close()
    var ran = false

    executor.execute { ran = true }

    assertFalse(ran)
  }

  @Test
  fun closeBeforeFirstUseDoesNotStartAThread() {
    val unused = ScreenshotCallbackExecutor(threadName = "screenshot-callback-unused")

    unused.close()

    assertFalse(Thread.getAllStackTraces().keys.any { it.name == "screenshot-callback-unused" })
  }
}
