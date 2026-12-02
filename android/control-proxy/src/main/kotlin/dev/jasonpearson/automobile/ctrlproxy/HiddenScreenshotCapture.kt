package dev.jasonpearson.automobile.ctrlproxy

import android.util.Log
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeCaptureTimeoutException
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeController
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeHiddenCapture

/**
 * Runs [capture] with the prototype hidden under [ScreenshotController.CAPTURE_TIMEOUT_MS] for the
 * whole call: the capture-lock wait, the hide, the frame wait and the capture. The deadline is the
 * one a plain capture has, below the daemon's 3 s CtrlProxy wait (#18177). On expiry only this
 * capture fails, as [ScreenshotController] fails a lost callback (`Failed(null)`), and the
 * prototype has been restored (#19502). The JPEG encode is not part of [capture], so it runs after
 * the prototype is visible again.
 */
internal suspend fun PrototypeController.captureHiddenOrFail(
  capture: suspend () -> ScreenshotCallbackResult,
): PrototypeHiddenCapture<ScreenshotCallbackResult> =
  try {
    withHiddenForCapture(ScreenshotController.CAPTURE_TIMEOUT_MS, block = capture)
  } catch (error: PrototypeCaptureTimeoutException) {
    Log.w("CtrlProxy", "Hidden screenshot did not complete in time; failing this capture", error)
    PrototypeHiddenCapture(ScreenshotCallbackResult.Failed(null), prototypeExcluded = false)
  }
