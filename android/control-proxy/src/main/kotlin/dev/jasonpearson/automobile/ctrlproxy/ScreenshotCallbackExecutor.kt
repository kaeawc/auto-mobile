package dev.jasonpearson.automobile.ctrlproxy

import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import java.util.concurrent.Executor

/**
 * Delivers `takeScreenshot` callbacks on a dedicated thread instead of the service main thread.
 *
 * The CtrlProxy IME runs in the same process and blocks the main thread on synchronous
 * `InputConnection` reads while it types, so callbacks queued on `mainExecutor` waited behind that
 * work (#19494). The thread starts on first use. After [close], posted work is dropped and the
 * capture's own timeout fails it.
 */
internal class ScreenshotCallbackExecutor(private val threadName: String = THREAD_NAME) : Executor {
  private val handlerDelegate = lazy {
    Handler(HandlerThread(threadName).apply { start() }.looper)
  }
  private val handler by handlerDelegate

  @Volatile private var closed = false

  override fun execute(command: Runnable) {
    if (closed || !handler.post(command)) {
      Log.w(TAG, "Screenshot callback dropped: callback thread is closed")
    }
  }

  fun close() {
    closed = true
    // Only quit a thread that was started; reading the lazy here would start one just to stop it.
    if (handlerDelegate.isInitialized()) handler.looper.quitSafely()
  }

  private companion object {
    const val TAG = "CtrlProxy"
    const val THREAD_NAME = "CtrlProxyScreenshotCallbacks"
  }
}
