package dev.jasonpearson.automobile.ctrlproxy

import android.accessibilityservice.AccessibilityService.ScreenshotResult
import android.accessibilityservice.AccessibilityService.TakeScreenshotCallback
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import androidx.annotation.RequiresApi
import java.util.concurrent.Executor

/**
 * The dedicated callback thread, behind a seam so teardown ordering is testable without a looper.
 */
internal interface CallbackThread {
  /** Enqueues [command]; false once the thread no longer accepts work. */
  fun post(command: Runnable): Boolean

  /** Finishes already queued work, then stops the thread. */
  fun quit()
}

private class HandlerCallbackThread(threadName: String) : CallbackThread {
  private val thread = HandlerThread(threadName).apply { start() }
  private val handler = Handler(thread.looper)

  override fun post(command: Runnable) = handler.post(command)

  override fun quit() {
    thread.quitSafely()
  }
}

/**
 * Delivers `takeScreenshot` callbacks on a dedicated thread instead of the service main thread.
 *
 * The CtrlProxy IME runs in the same process and blocks the main thread on synchronous
 * `InputConnection` reads while it types, so callbacks queued on `mainExecutor` waited behind that
 * work (#19494). The thread starts on first use. After [close] nothing is posted: the capture's own
 * deadline fails it, and [guard] releases the hardware buffer of a result that still arrives. A
 * command that cannot be posted runs on the caller for that purpose.
 */
internal class ScreenshotCallbackExecutor(
  private val threadName: String = THREAD_NAME,
  private val startThread: (String) -> CallbackThread = ::HandlerCallbackThread,
) : Executor {
  private val lock = Any()
  private var thread: CallbackThread? = null
  private var closed = false

  val isClosed: Boolean
    get() = synchronized(lock) { closed }

  override fun execute(command: Runnable) {
    // The closed check and the thread start share the lock with close(), so a thread is never
    // started after close() has looked for one to quit.
    val target =
      synchronized(lock) {
        if (closed) null else thread ?: startThread(threadName).also { thread = it }
      }
    if (target == null || !target.post(command)) {
      // Not posted: either closed before this call, or close() quit the thread between the lock and
      // the post. Run it here so a [guard]ed callback sees the closed state and releases its
      // buffer.
      Log.w(TAG, "Screenshot callback not posted: callback thread is closed")
      command.run()
    }
  }

  fun close() {
    val started =
      synchronized(lock) {
        closed = true
        thread.also { thread = null }
      }
    started?.quit()
  }

  /**
   * Wraps [delegate] so a result delivered after [close] closes its `HardwareBuffer` instead of
   * reaching the delegate; otherwise the buffer would wait for GC.
   */
  @RequiresApi(Build.VERSION_CODES.R)
  fun guard(delegate: TakeScreenshotCallback): TakeScreenshotCallback =
    object : TakeScreenshotCallback {
      override fun onSuccess(screenshot: ScreenshotResult) {
        if (isClosed) screenshot.hardwareBuffer.close() else delegate.onSuccess(screenshot)
      }

      override fun onFailure(errorCode: Int) = delegate.onFailure(errorCode)
    }

  private companion object {
    const val TAG = "CtrlProxy"
    const val THREAD_NAME = "CtrlProxyScreenshotCallbacks"
  }
}
