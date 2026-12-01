package dev.jasonpearson.automobile.ctrlproxy

import android.accessibilityservice.AccessibilityService.ScreenshotResult
import android.accessibilityservice.AccessibilityService.TakeScreenshotCallback
import android.graphics.ColorSpace
import android.hardware.HardwareBuffer
import android.os.Looper
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Records what the executor does to its thread without a looper. */
private class FakeThreads {
  class Fake : CallbackThread {
    val posted = mutableListOf<Runnable>()
    @Volatile var quits = 0

    override fun post(command: Runnable): Boolean = synchronized(posted) { posted.add(command) }

    override fun quit() {
      quits++
    }
  }

  val started = CopyOnWriteArrayList<Fake>()

  fun start(name: String): CallbackThread = Fake().also { started += it }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [30])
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
  fun doesNotPostCallbacksAfterClose() {
    val threads = FakeThreads()
    val executor = ScreenshotCallbackExecutor(startThread = threads::start)
    executor.execute {}
    executor.close()
    var ranOn: Thread? = null

    executor.execute { ranOn = Thread.currentThread() }

    // Not queued on the callback thread; run on the caller so a guarded callback can release.
    assertEquals(1, threads.started.single().posted.size)
    assertSame(Thread.currentThread(), ranOn)
  }

  @Test
  fun aResultWhoseThreadQuitBetweenTheLockAndThePostStillClosesItsBuffer() {
    lateinit var executor: ScreenshotCallbackExecutor
    // close() lands after execute() took the thread but before it posted: the post is refused.
    val racing =
      object : CallbackThread {
        override fun post(command: Runnable): Boolean {
          executor.close()
          return false
        }

        override fun quit() = Unit
      }
    executor = ScreenshotCallbackExecutor(startThread = { racing })
    val delegate = RecordingCallback()
    val result = screenshotResult()
    val guarded = executor.guard(delegate)

    // What the platform does when the screenshot arrives.
    executor.execute { guarded.onSuccess(result) }

    assertTrue(result.hardwareBuffer.isClosed)
    assertEquals(0, delegate.successes.size)
  }

  @Test
  fun closeQuitsTheStartedThreadOnce() {
    val threads = FakeThreads()
    val executor = ScreenshotCallbackExecutor(startThread = threads::start)
    executor.execute {}

    executor.close()
    executor.close()

    assertEquals(1, threads.started.single().quits)
  }

  @Test
  fun executeAfterCloseStartsNoThread() {
    val threads = FakeThreads()
    val executor = ScreenshotCallbackExecutor(startThread = threads::start)
    executor.close()

    executor.execute {}

    assertTrue(threads.started.isEmpty())
  }

  @Test
  fun executeRacingCloseNeverLeavesAThreadNothingQuits() {
    repeat(200) {
      val threads = FakeThreads()
      val executor = ScreenshotCallbackExecutor(startThread = threads::start)
      val go = CountDownLatch(1)
      val workers =
        listOf({ executor.execute {} }, { executor.close() }).map { work ->
          thread {
            go.await()
            work()
          }
        }
      go.countDown()
      workers.forEach { it.join() }

      assertTrue("a started thread was never quit", threads.started.all { it.quits == 1 })
    }
  }

  @Test
  fun aResultDeliveredAfterCloseClosesItsHardwareBuffer() {
    val executor = ScreenshotCallbackExecutor(startThread = FakeThreads()::start)
    val delegate = RecordingCallback()
    val result = screenshotResult()
    val guarded = executor.guard(delegate)
    executor.close()

    guarded.onSuccess(result)

    assertTrue(result.hardwareBuffer.isClosed)
    assertEquals(0, delegate.successes.size)
  }

  @Test
  fun aResultDeliveredBeforeCloseReachesTheDelegateAndKeepsItsBuffer() {
    val executor = ScreenshotCallbackExecutor(startThread = FakeThreads()::start)
    val delegate = RecordingCallback()
    val result = screenshotResult()
    val guarded = executor.guard(delegate)

    guarded.onSuccess(result)
    guarded.onFailure(3)

    assertEquals(listOf(result), delegate.successes)
    assertEquals(listOf(3), delegate.failures)
    assertFalse(result.hardwareBuffer.isClosed)
  }

  private class RecordingCallback : TakeScreenshotCallback {
    val successes = mutableListOf<ScreenshotResult>()
    val failures = mutableListOf<Int>()

    override fun onSuccess(screenshot: ScreenshotResult) {
      successes += screenshot
    }

    override fun onFailure(errorCode: Int) {
      failures += errorCode
    }
  }

  private fun screenshotResult(): ScreenshotResult {
    val buffer =
      HardwareBuffer.create(1, 1, HardwareBuffer.RGBA_8888, 1, HardwareBuffer.USAGE_CPU_READ_RARELY)
    val constructor =
      ScreenshotResult::class
        .java
        .getDeclaredConstructor(
          HardwareBuffer::class.java,
          ColorSpace::class.java,
          Long::class.javaPrimitiveType,
        )
    constructor.isAccessible = true
    return constructor.newInstance(buffer, ColorSpace.get(ColorSpace.Named.SRGB), 0L)
  }

  @Test
  fun closeBeforeFirstUseDoesNotStartAThread() {
    val unused = ScreenshotCallbackExecutor(threadName = "screenshot-callback-unused")

    unused.close()

    assertFalse(Thread.getAllStackTraces().keys.any { it.name == "screenshot-callback-unused" })
  }
}
