package dev.jasonpearson.automobile.ctrlproxy

import android.accessibilityservice.AccessibilityService.ScreenshotResult
import android.accessibilityservice.AccessibilityService.TakeScreenshotCallback
import android.graphics.Bitmap
import android.os.Build
import android.util.Base64
import android.util.Log
import androidx.annotation.RequiresApi
import dev.jasonpearson.automobile.ctrlproxy.perf.TimeProvider
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal data class ScreenshotCapturePayload(
  val base64Image: String,
  val rotation: Int?,
  val displayId: Int,
  val panelUniqueId: String?,
  val captureDurationMs: Long,
  val encodeDurationMs: Long,
  val byteLength: Int,
  val base64Length: Int,
)

/** Raw result of the platform takeScreenshot callback, carrying the failure code (issue #4927). */
internal sealed interface ScreenshotCallbackResult {
  data class Captured(val bitmap: Bitmap, val rotation: Int?) : ScreenshotCallbackResult

  data class Failed(val errorCode: Int?) : ScreenshotCallbackResult
}

/**
 * Outcome of [takeScreenshotAsync]: an encoded payload, or a failure that retains the platform
 * error code so the broadcast can surface a rate limit distinctly instead of a generic failure.
 */
internal sealed interface ScreenshotCaptureOutcome {
  data class Success(val payload: ScreenshotCapturePayload) : ScreenshotCaptureOutcome

  data class Failure(val errorCode: Int?) : ScreenshotCaptureOutcome
}

/** Wraps the bounded capture so a caller can put its own waits under the same deadline. */
internal fun interface CaptureScope {
  suspend fun run(capture: suspend () -> ScreenshotCallbackResult): ScreenshotCallbackResult

  companion object {
    val Direct = CaptureScope { capture -> capture() }
  }
}

/**
 * Screenshot capture: the platform takeScreenshot call, rotation provenance around it, and JPEG
 * encoding. Broadcasting the result stays in CtrlProxy. Everything that needs the live
 * accessibility service comes through [Host]; capture and encode durations are measured with the
 * injected [TimeProvider].
 */
internal class ScreenshotController(
  private val host: Host,
  private val displayController: DisplayController,
  private val timeProvider: TimeProvider,
  private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
  private val captureTimeoutMs: Long = CAPTURE_TIMEOUT_MS,
) {
  /** Service-side operations the controller cannot perform without the accessibility service. */
  interface Host {
    /**
     * `AccessibilityService.takeScreenshot` (API 30+). The callback must be delivered on an
     * executor the main thread cannot starve: the CtrlProxy IME blocks the main thread on
     * synchronous `InputConnection` reads while it types (#19494).
     */
    @RequiresApi(Build.VERSION_CODES.R)
    fun takeScreenshot(displayId: Int, callback: TakeScreenshotCallback)

    /** The display-change tracker, bound once the service connects. */
    fun rotationProvenance(): RotationProvenanceTracker

    /**
     * Runs [capture] while anything that animates the screen is paused. Waiting for that and the
     * pause itself count toward the capture deadline, and must cancel promptly when it expires.
     */
    suspend fun <T> atRest(capture: suspend () -> T): T = capture()
  }

  companion object {
    private const val TAG = "CtrlProxy"

    /**
     * Deadline for the whole device-side capture: waiting for [Host.atRest] (its lock and frame
     * wait) plus the platform callback. Captures are serialized behind that lock, so a stall in
     * either would otherwise block every later capture on the device (#19494, #19499). It is below
     * the daemon's 3 s CtrlProxy wait (#18177), which leaves 500 ms for the JPEG encode, the
     * broadcast and the transport, so the daemon receives a `screenshot_error` instead of timing
     * out itself.
     */
    internal const val CAPTURE_TIMEOUT_MS = 2_500L
  }

  /**
   * Takes a screenshot and returns it as a base64-encoded JPEG plus capture diagnostics. Requires
   * Android R (API 30) or higher. Runs on IO dispatcher to avoid blocking the main thread.
   */
  suspend fun takeScreenshotAsync(
    targetDisplayId: Int,
    quality: Int = 80,
    around: CaptureScope = CaptureScope.Direct,
  ): ScreenshotCaptureOutcome {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      Log.w(TAG, "Screenshot API requires Android R (API 30) or higher")
      return ScreenshotCaptureOutcome.Failure(null)
    }

    return withContext(ioDispatcher) {
      try {
        val startTime = timeProvider.currentTimeMillis()

        // One deadline over the lock wait, the frame wait and the platform callback: whichever
        // stalls, this capture alone fails and the lock is released. [around] may add its own
        // waits to the same deadline; the JPEG encode below stays outside it.
        val captured = around.run {
          withTimeoutOrNull(captureTimeoutMs) { host.atRest { captureBitmap(targetDisplayId) } }
            ?: run {
              Log.w(
                TAG,
                "Screenshot did not complete within ${captureTimeoutMs}ms; failing this capture",
              )
              ScreenshotCallbackResult.Failed(null)
            }
        }

        if (captured is ScreenshotCallbackResult.Failed) {
          Log.e(
            TAG,
            "Failed to capture screenshot bitmap (errorCode=${captured.errorCode})",
          )
          return@withContext ScreenshotCaptureOutcome.Failure(captured.errorCode)
        }

        val bitmap = (captured as ScreenshotCallbackResult.Captured).bitmap

        val screenshotTime = timeProvider.currentTimeMillis() - startTime
        Log.d(
          TAG,
          "Screenshot captured in ${screenshotTime}ms (${bitmap.width}x${bitmap.height})",
        )

        encodeScreenshot(captured, targetDisplayId, quality, startTime, screenshotTime)
      } catch (e: CancellationException) {
        // The awaiting caller is being cancelled — rethrow instead of converting the
        // cancellation
        // into a null screenshot (#3191).
        throw e
      } catch (e: IllegalArgumentException) {
        Log.e(TAG, "Error taking screenshot", e)
        ScreenshotCaptureOutcome.Failure(null)
      } catch (e: IllegalStateException) {
        Log.e(TAG, "Error taking screenshot", e)
        ScreenshotCaptureOutcome.Failure(null)
      } catch (e: SecurityException) {
        Log.e(TAG, "Error taking screenshot", e)
        ScreenshotCaptureOutcome.Failure(null)
      }
    }
  }

  @RequiresApi(Build.VERSION_CODES.R)
  private suspend fun captureBitmap(targetDisplayId: Int): ScreenshotCallbackResult {
    val rotationProvenance = host.rotationProvenance()
    val rotationCapture = rotationProvenance.beginCapture(targetDisplayId)
    val rotationAtCaptureStart = displayController.getRotationOrNull(targetDisplayId)
    // Bridge the callback-based platform API; the caller's deadline releases a lost callback.
    return suspendCancellableCoroutine { continuation ->
      host.takeScreenshot(
        targetDisplayId,
        object : TakeScreenshotCallback {
          override fun onSuccess(screenshot: ScreenshotResult) {
            val hardwareBitmap =
              Bitmap.wrapHardwareBuffer(
                screenshot.hardwareBuffer,
                screenshot.colorSpace,
              )
            screenshot.hardwareBuffer.close()
            if (hardwareBitmap == null) {
              continuation.resume(ScreenshotCallbackResult.Failed(null))
              return
            }
            // A display change makes the pixels' orientation ambiguous.
            // Preserve that
            // ambiguity as null so desktop control fails closed rather than
            // guessing.
            val rotation =
              rotationProvenance.rotationIfUnchanged(
                rotationCapture,
                rotationAtCaptureStart,
                displayController.getRotationOrNull(
                  targetDisplayId,
                ),
                targetDisplayId,
              )
            // A callback that arrives after the timeout gave up recycles its bitmap instead of
            // leaking it.
            continuation.resume(ScreenshotCallbackResult.Captured(hardwareBitmap, rotation)) {
              _,
              _,
              _ ->
              hardwareBitmap.recycle()
            }
          }

          override fun onFailure(errorCode: Int) {
            // Retain the platform error code so the broadcast can
            // distinguish a rate limit
            // (ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) from a real
            // failure (issue #4927).
            Log.e(TAG, "Screenshot failed with error code: $errorCode")
            continuation.resume(ScreenshotCallbackResult.Failed(errorCode))
          }
        },
      )
    }
  }

  private fun encodeScreenshot(
    captured: ScreenshotCallbackResult.Captured,
    targetDisplayId: Int,
    quality: Int,
    startTime: Long,
    screenshotTime: Long,
  ): ScreenshotCaptureOutcome {
    val (bitmap, rotation) = captured
    // Convert to JPEG bytes on IO thread
    val encodeStart = timeProvider.currentTimeMillis()
    val outputStream = ByteArrayOutputStream()

    // Convert hardware bitmap to software bitmap for compression
    val softwareBitmap = bitmap.copy(Bitmap.Config.ARGB_8888, false)
    bitmap.recycle()

    softwareBitmap.compress(Bitmap.CompressFormat.JPEG, quality, outputStream)
    softwareBitmap.recycle()

    val jpegBytes = outputStream.toByteArray()
    val base64String = Base64.encodeToString(jpegBytes, Base64.NO_WRAP)

    val encodeTime = timeProvider.currentTimeMillis() - encodeStart
    val totalTime = timeProvider.currentTimeMillis() - startTime

    Log.d(
      TAG,
      "Screenshot encoded: ${jpegBytes.size} bytes -> ${base64String.length} base64 chars in ${encodeTime}ms (total: ${totalTime}ms)",
    )

    return ScreenshotCaptureOutcome.Success(
      ScreenshotCapturePayload(
        base64Image = base64String,
        rotation = rotation,
        displayId = targetDisplayId,
        panelUniqueId = displayController.panelUniqueId(targetDisplayId),
        captureDurationMs = screenshotTime,
        encodeDurationMs = encodeTime,
        byteLength = jpegBytes.size,
        base64Length = base64String.length,
      ),
    )
  }
}
