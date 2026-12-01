package dev.jasonpearson.automobile.ctrlproxy.prototype

import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Choreographer
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.coroutines.suspendCoroutine
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine

/** Narrow main queue seam; post must enqueue on main and report whether it accepted the work. */
@InternalAutoMobilePrototypeApi
interface PrototypeMainThread {
  fun isMainThread(): Boolean

  fun post(work: () -> Unit): Boolean
}

@InternalAutoMobilePrototypeApi
class AndroidPrototypeMainThread : PrototypeMainThread {
  private val handler = Handler(Looper.getMainLooper())

  override fun isMainThread(): Boolean = Looper.myLooper() == Looper.getMainLooper()

  override fun post(work: () -> Unit): Boolean = handler.post(work)
}

/** Gesture-worker and desktop delay seams cannot provide the host's main-queue/settle contract. */
@InternalAutoMobilePrototypeApi
fun interface PrototypeSettleTimer {
  suspend fun awaitSettle(millis: Long)
}

@InternalAutoMobilePrototypeApi
object CoroutinePrototypeSettleTimer : PrototypeSettleTimer {
  override suspend fun awaitSettle(millis: Long) {
    delay(millis)
  }
}

/**
 * Runs inline on main, otherwise posts and awaits the actual result. Once enqueued, a mutation
 * completes even if its caller is cancelled; this prevents abandoned adds and half-applied flags.
 */
@InternalAutoMobilePrototypeApi
suspend fun <T> PrototypeMainThread.onMain(work: () -> T): T {
  if (isMainThread()) return work()
  return suspendCoroutine { continuation ->
    val accepted = post {
      val result =
        try {
          work()
        } catch (error: Exception) {
          Log.e("PrototypeHost", "Posted prototype operation failed", error)
          continuation.resumeWithException(error)
          return@post
        }
      continuation.resume(result)
    }
    check(accepted) { "Main queue refused prototype operation" }
  }
}

/** The service supplies its own scope; the standalone host uses main for window-safe delivery. */
@InternalAutoMobilePrototypeApi
class CoroutinePrototypeScheduler(
  private val scope: CoroutineScope = CoroutineScope(Dispatchers.Main.immediate + SupervisorJob()),
) : PrototypeScheduler {
  override fun schedule(millis: Long, action: suspend () -> Unit): PrototypeScheduledTask {
    val job = scope.launch {
      delay(millis)
      action()
    }
    return PrototypeScheduledTask { job.cancel() }
  }
}

/** Waits for frames the main thread renders; the hide-for-capture seam (#9305). */
@InternalAutoMobilePrototypeApi
fun interface PrototypeFrameWaiter {
  suspend fun awaitFrames(count: Int)
}

/**
 * Each frame callback runs before that frame's traversal, so the first callback can precede the
 * relayout that hides a window; the second follows a frame in which the hide was applied.
 *
 * The suspension lives on the caller's dispatcher and only the frame callback is registered on the
 * main thread. A caller whose deadline expires while the main thread is starved is therefore
 * released at once; a `withContext(Dispatchers.Main)` here would resume its cancellation on that
 * same starved thread and hold the caller until the thread recovered.
 */
@InternalAutoMobilePrototypeApi
object ChoreographerPrototypeFrameWaiter : PrototypeFrameWaiter {
  private val mainHandler by lazy { Handler(Looper.getMainLooper()) }

  override suspend fun awaitFrames(count: Int) {
    repeat(count) { awaitFrame() }
  }

  private suspend fun awaitFrame() = suspendCancellableCoroutine { continuation ->
    val cancelled = AtomicBoolean(false)
    val callback = Choreographer.FrameCallback { continuation.resume(Unit) }
    mainHandler.post {
      if (!cancelled.get()) Choreographer.getInstance().postFrameCallback(callback)
    }
    continuation.invokeOnCancellation {
      cancelled.set(true)
      mainHandler.post { Choreographer.getInstance().removeFrameCallback(callback) }
    }
  }
}
