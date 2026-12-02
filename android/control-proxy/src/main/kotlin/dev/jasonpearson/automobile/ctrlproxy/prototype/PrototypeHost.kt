package dev.jasonpearson.automobile.ctrlproxy.prototype

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import android.view.Display
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.accessibility.AccessibilityManager
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.AbstractComposeView
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.lifecycle.setViewTreeViewModelStoreOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** The window blur radius a request asks for; only a real-blur plan has one. */
internal fun backdropBlurPx(request: PrototypeRequest, density: Float): Int =
  request.backdrop
    ?.takeIf { it.mode == PrototypeBackdropMode.BLUR }
    ?.let { (it.radiusDp * density).toInt() } ?: 0

/** A show failed before its first composition was applied. */
class PrototypeRenderFailedException(val reason: String, cause: Throwable? = null) :
  IllegalStateException(reason, cause)

/** Awaiting is injected so host tests never need a real Compose frame or wall-clock delay. */
fun interface PrototypeFirstRenderWaiter {
  /** Returns false when the composition marker does not arrive within [timeoutMillis]. */
  suspend fun await(applied: CompletableDeferred<Unit>, timeoutMillis: Long): Boolean
}

/** Waits on the caller coroutine, leaving main free to apply the composition. */
object CoroutinePrototypeFirstRenderWaiter : PrototypeFirstRenderWaiter {
  override suspend fun await(applied: CompletableDeferred<Unit>, timeoutMillis: Long): Boolean =
    withTimeoutOrNull(timeoutMillis) {
      applied.await()
      true
    } ?: false
}

const val MIN_TOUCH_THROUGH_SETTLE_MILLIS = 100L
const val DEFAULT_TOUCH_THROUGH_SETTLE_MILLIS = MIN_TOUCH_THROUGH_SETTLE_MILLIS

/** How long a hide waits for the frames that confirm the window is gone before capturing anyway. */
const val DEFAULT_HIDE_FRAME_TIMEOUT_MILLIS = 500L

/** The longest a capture may keep the prototype hidden; the window is restored when it expires. */
const val DEFAULT_MAX_HIDDEN_MILLIS = 5_000L

/**
 * How long a hidden capture waits, in total, for its restores to run on main before replying. It is
 * one budget for every stacked surface, so a capture that used the whole
 * [dev.jasonpearson.automobile.ctrlproxy.ScreenshotController.CAPTURE_TIMEOUT_MS] still replies
 * inside the daemon's 3 s CtrlProxy wait.
 */
const val DEFAULT_RESTORE_AWAIT_MILLIS = 150L

/**
 * The restores that hidden captures queued on main. [await] waits for all of them together for at
 * most [awaitMillis], so surfaces stacked in one capture share the bound instead of adding to it.
 * Uncancellable: a cancelled caller still gets its window back before the reply.
 */
class CaptureRestores(private val awaitMillis: Long = DEFAULT_RESTORE_AWAIT_MILLIS) {
  private val queued = CopyOnWriteArrayList<Job>()

  internal fun track(restore: Job) {
    queued += restore
  }

  suspend fun await() {
    if (queued.all { it.isCompleted }) return
    val done =
      withContext(NonCancellable) { withTimeoutOrNull(awaitMillis) { queued.joinAll() } != null }
    if (!done) {
      Log.w("PrototypeHost", "Prototype restore still queued on main after ${awaitMillis}ms")
    }
  }
}

/** Frames awaited after hiding: the one that applies the hide, then one drawn without it. */
internal const val HIDE_CONFIRM_FRAMES = 2
private const val ESCAPE_PILL_TOP_PADDING_DP = 8

/**
 * A capture taken by [PrototypeHost.withHiddenForCapture]. [prototypeExcluded] is true when no
 * prototype window was showing, or when one was hidden and the confirming frames rendered before
 * the capture; false when the hide could not be confirmed in time (the capture still ran).
 */
data class PrototypeHiddenCapture<T>(val value: T, val prototypeExcluded: Boolean)

/** A hidden capture did not finish within its deadline; the windows were restored all the same. */
class PrototypeCaptureTimeoutException(deadlineMillis: Long) :
  IllegalStateException("Hidden capture did not finish within ${deadlineMillis}ms")

/**
 * Opacity is an integer percentage; invalid values throw IllegalArgumentException. Windows with
 * host dismiss controls stay opaque and fade only authored content. [displayId] is the Android
 * logical display the window attaches to; the default display keeps the service context. A request
 * for another display shows there or throws, and never falls back.
 */
data class PrototypeRequest(
  val placement: PrototypePlacement = PrototypePlacement.Floating(),
  /** True only while an editable field is visible; navigation focus is tracked separately. */
  val hasTextField: Boolean = false,
  val opacityPercent: Int = 100,
  val displayId: Int = Display.DEFAULT_DISPLAY,
  /**
   * The window type; changing it on a shown prototype adds a new window rather than relayouting.
   */
  val layer: PrototypeWindowLayer = PrototypeWindowLayer.SYSTEM,
  /** Names the window so the hierarchy can attribute it to this surface. */
  val surfaceId: String? = null,
  /**
   * The prototype outlives its host session (#10494); non-fullscreen windows carry a close control.
   * The controller defaults persistent fullscreen specs to the bar unless chrome is explicit.
   */
  val persistent: Boolean = false,
  /**
   * The show's theme as the controller resolves it, live: host chrome and the content both draw in
   * its mode and follow its changes. Null draws baseline chrome in the device's mode.
   */
  val theme: StateFlow<PrototypeShownTheme>? = null,
  /** Direct host callers retain the legacy bar; the controller resolves the spec default. */
  val chrome: PrototypeWindowChrome = PrototypeWindowChrome.BAR,
  /**
   * The authored surface alone hides the whole window in every reachable mode. The theme is live,
   * so this must account for all reachable palettes, not just the currently shown one.
   */
  val opaqueSurface: Boolean = false,
  /** Foreground scoping belongs to this surface; locks remain a host-wide safety check. */
  val isSuspended: () -> Boolean = { false },
  /** Re-add a re-shown surface above its siblings while retaining its runtime state. */
  val bringToFront: Boolean = false,
  val onHostDismiss: suspend () -> Unit = {},
  /** Navigation takes Back even without an editable field; IME handling stays separate. */
  val transition: String = "none",
  val animateEnter: Boolean = true,
  val exitResources: PrototypeExitResources? = null,
  val exitMetadata: () -> PrototypeWindowMetadata? = { null },
  val motion: String? = null,
  val motionActivity: PrototypeMotionActivity? = null,
  val hasStackBack: Boolean = false,
  val onHostBack: (suspend () -> Unit)? = null,
  /** `window.backdrop` as resolved for this show (#15126); null without one. */
  val backdrop: PrototypeBackdropPlan? = null,
  val backdropShape: Shape = RectangleShape,
  val windowControls: PrototypeWindowControls = PrototypeWindowControls(),
  val content: @Composable () -> Unit = { PrototypeTestContent() },
) {
  val focusable: Boolean
    get() = hasTextField || hasStackBack

  init {
    require(opacityPercent in 0..100) { "Opacity must be in 0..100" }
    require(displayId >= 0) { "displayId must be non-negative: $displayId" }
  }
}

/** The clipboard read seam, split out so [PrototypeHost] stays within the function-count limit. */
interface PrototypeClipboardHost {
  /** Runs [read] while the host owns input focus; the default reads directly. */
  suspend fun <T> readClipboard(read: () -> T): T = read()
}

/**
 * Mutations execute on main (inline if already there, posted otherwise). Show/replace then await
 * the first applied composition, throwing [PrototypeRenderFailedException] if it fails or times
 * out. Boolean results report platform acceptance; show/replace return false after destroy. Replace
 * without a window behaves as show. Read state is a snapshot, not a cross-thread compound
 * transaction.
 */
interface PrototypeHost : PrototypeHostLifecycle, PrototypeClipboardHost {
  /** Best synchronous baseline; the Compose window size corrects it after attachment. */
  @InternalAutoMobilePrototypeApi
  fun initialDeviceState(request: PrototypeRequest): kotlinx.serialization.json.JsonObject =
    kotlinx.serialization.json.JsonObject(emptyMap())

  /** True only during a temporary screenshot hide. */
  val isHiddenForCapture: Boolean
    get() = false

  val isShowing: Boolean
  val currentPlacement: PrototypePlacement?
  val isTouchThroughActive: Boolean
  /** The backdrop of the attached window after any platform fallback. */
  val appliedBackdrop: PrototypeBackdropMode?
    get() = null

  suspend fun show(request: PrototypeRequest = PrototypeRequest()): Boolean

  suspend fun replace(request: PrototypeRequest): Boolean

  /**
   * Rebuilds only layout params, retaining the composition and its pager/scroll mechanics. A window
   * found detached is cleared and reported as failure (check [isShowing] to tell it from a
   * retryable failure).
   */
  suspend fun relayout(): Boolean

  /**
   * Flips whether the window may take input focus (a text field became visible or hidden) without
   * touching the composition. True when applied or when there is no window; a failure leaves the
   * previous setting, so the caller can retry. A detached window is reported like [relayout].
   */
  suspend fun setTextFieldVisible(visible: Boolean): Boolean

  /** Changes Back focusability without changing text-field or keyboard state. */
  suspend fun setStackBackEnabled(enabled: Boolean): Boolean

  /** Hides this prototype's IME and clears its text focus, retaining navigation focusability. */
  suspend fun hideKeyboard()

  /** Changes whole-view alpha in place; throws IllegalArgumentException outside 0..100. */
  suspend fun setOpacity(percent: Int)

  /**
   * Serializes gestures, waiting at least 100ms after making the live window untouchable. Restores
   * in NonCancellable, unless dismissed/destroyed. Show/replace preserve touch-through and the
   * active token; restoration clears NOT_TOUCHABLE from the newest layout params. A platform update
   * failure throws rather than dispatching a gesture that could silently hit the prototype. Failed
   * restoration leaves the active state set and throws; dismissal can recover it. If the window is
   * already detached, update failure clears the window and active state before throwing. Do not
   * nest on the same host.
   */
  suspend fun <T> withTouchThrough(
    settleMillis: Long = DEFAULT_TOUCH_THROUGH_SETTLE_MILLIS,
    block: suspend () -> T,
  ): T

  /**
   * Hides the window for one capture (#9305): makes it invisible, waits up to [frameTimeoutMillis]
   * for the frames that confirm it is gone, runs [block], then restores visibility, also when
   * [block] throws or the caller is cancelled (a timeout included). [block] may keep the window
   * hidden for at most [maxHiddenMillis]; past that it is cancelled, the window is restored and
   * IllegalStateException is thrown. Captures are serialized; without a window, [block] runs as is.
   *
   * Every wait is cancellable, so a caller's deadline releases the capture lock even while the main
   * thread is starved. The hide and the restore are posts to main that cannot be recalled: a hide
   * the caller gave up on is skipped, and the restore is queued behind any hide that did run, so
   * the window is never left hidden. The restore is awaited, also when the caller was cancelled, so
   * an `observe` or a gesture right after the capture sees the window; a main thread that is still
   * starved is not waited on past [DEFAULT_RESTORE_AWAIT_MILLIS]. A caller that stacks hosts passes
   * one [restores] to all of them and awaits it once, so they share that bound; the host then only
   * queues its restore.
   */
  suspend fun <T> withHiddenForCapture(
    frameTimeoutMillis: Long = DEFAULT_HIDE_FRAME_TIMEOUT_MILLIS,
    maxHiddenMillis: Long = DEFAULT_MAX_HIDDEN_MILLIS,
    restores: CaptureRestores? = null,
    block: suspend () -> T,
  ): PrototypeHiddenCapture<T>
}

/**
 * Standalone Compose host; it does not operate the highlight overlay.
 *
 * [onWindowAttached] runs immediately after a successful add. Service wiring re-adds highlights as
 * accessibility overlays so equal-type add order places them above this window; dismissal restores
 * their normal permission-based type. Highlight touch/focus flags stay unchanged. The callback must
 * not throw or re-enter the host.
 *
 * [onWindowLost] runs after an update found the window already detached and cleared it, from any
 * path (relayout, replace, touch-through). Service wiring uses it to schedule the controller's
 * restore-or-abandon pass promptly instead of waiting for an unrelated event. Same constraints.
 *
 * On TV, while a text field is visible, or while a stack can pop the window is focusable. Back
 * first navigates through the controller; without navigation it dismisses the prototype through the
 * request's `onHostDismiss` on [backScope], the same `user`-reason path as the fullscreen dismiss
 * row. Back arrives as a key event below API 33 and as an OnBackInvokedCallback (registered through
 * [backRegistrarFactory] only while focusable) from API 33; both call one target. Without a visible
 * text field or navigated stack a non-TV window is not focusable and never sees Back at all.
 *
 * [context] must be the service/display context used for the default display; [densityProvider]
 * defaults to its resources. A request for any other display takes its context, WindowManager and
 * density from [displayWindows] (an unknown display throws IllegalArgumentException from show and
 * replace, leaving the current window untouched). Relayout, touch-through and removal always use
 * the window's own display. All other platform access is constructor-injected. No permission probe
 * occurs.
 */
@Suppress(
  "LargeClass",
) // One host owns the window, its show transaction and rollback; split when a second owner appears.
class DefaultPrototypeHost(
  private val context: Context,
  private val windowManager: WindowManager =
    context.getSystemService(Context.WINDOW_SERVICE) as WindowManager,
  private val sdkInt: Int = Build.VERSION.SDK_INT,
  private val mainThread: PrototypeMainThread = AndroidPrototypeMainThread(),
  private val settleTimer: PrototypeSettleTimer = CoroutinePrototypeSettleTimer,
  private val densityProvider: () -> Float = { context.resources.displayMetrics.density },
  private val onWindowAttached: () -> Unit = {},
  private val onWindowLost: () -> Unit = {},
  private val isBlocked: () -> Boolean = { false },
  private val imeInset: PrototypeImeInset = NoPrototypeImeInset,
  private val displayWindows: PrototypeDisplayWindows = PrototypeDisplayWindows { _, _ -> null },
  private val backScope: CoroutineScope =
    CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
  private val backRegistrarFactory: (View) -> PrototypeBackCallbackRegistrar = { view ->
    if (sdkInt >= PROTOTYPE_BACK_CALLBACK_MIN_SDK) AndroidPrototypeBackRegistrar(view)
    else NoPrototypeBackCallbackRegistrar
  },
  private val frames: PrototypeFrameWaiter = ChoreographerPrototypeFrameWaiter,
  private val escapeSchedulerFactory: (View) -> PrototypeEscapeScheduler =
    ::viewPrototypeEscapeScheduler,
  private val escapeTouchSlop: (Context) -> Int = { ViewConfiguration.get(it).scaledTouchSlop },
  private val dispatchToContent: ((MotionEvent) -> Boolean)? = null,
  private val isViewAttached: (View) -> Boolean = { it.isAttachedToWindow },
  /** Must finish before the transport's 5000ms request timeout. */
  private val firstRenderTimeoutMillis: Long = 2_000L,
  private val windowControls: PrototypeWindowControlApplier = AndroidPrototypeWindowControlApplier,
  private val keyboard: PrototypeKeyboard = AndroidPrototypeKeyboard,
  /** Tests supply a deterministic waiter instead of driving real Compose frames. */
  private val firstRenderWaiter: PrototypeFirstRenderWaiter = CoroutinePrototypeFirstRenderWaiter,
  private val cardBlurHost: PrototypeCardBlurHost = AndroidPrototypeCardBlurHost,
) : PrototypeHost {
  private val tvNavigation =
    context.packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)

  private val PrototypeRequest.windowFocusable: Boolean
    get() = focusable || tvNavigation

  private class Window(
    val view: PrototypeComposeView,
    val back: PrototypeBackBinding,
    val owner: PrototypeWindowOwner,
    val target: PrototypeDisplayWindow,
    val displayId: Int,
    var params: WindowManager.LayoutParams,
    var request: PrototypeRequest,
  ) {
    var cardBlur: PrototypeCardBlur? = null
    var cardWindow: PrototypeCardBlurWindow? = null

    val surfaceView: View
      get() = cardWindow?.decor ?: view

    fun update(params: WindowManager.LayoutParams) {
      val card = cardWindow
      if (card != null) card.update(params) else target.windowManager.updateViewLayout(view, params)
      this.params = params
    }

    fun remove() {
      val card = cardWindow
      if (card != null) card.remove() else target.windowManager.removeViewImmediate(view)
    }

    /** A floating window's screen position as its anchored root last placed it (#9316). */
    var anchoredOrigin: IntOffset? by mutableStateOf(null)
    val visible = androidx.compose.runtime.mutableStateOf(true)
    /** A new marker for every content revision, including in-place replacements. */
    var firstComposition = CompletableDeferred<Unit>()
  }

  @Volatile private var window: Window? = null
  @Volatile private var placement: PrototypePlacement? = null
  @Volatile private var touchThroughToken: Any? = null
  private var destroyed = false
  private val gestureMutex = Mutex()
  private val captureMutex = Mutex()
  private val clipboardMutex = Mutex()

  override val isHiddenForCapture: Boolean
    get() = window?.surfaceView?.visibility == View.INVISIBLE

  override val appliedBackdrop: PrototypeBackdropMode?
    get() = window?.request?.backdrop?.mode

  override val isShowing: Boolean
    get() = window != null

  override val currentPlacement: PrototypePlacement?
    get() = placement

  override val isTouchThroughActive: Boolean
    get() = touchThroughToken != null

  /** Serializes content revisions while main remains available to apply composition. */
  private val showMutex = Mutex()

  /** The last accepted revision, retained until the replacement's first composition applies. */
  private class ShowSnapshot(val window: Window?) {
    val request = window?.request
    val params = window?.params
    val origin = window?.anchoredOrigin
    val composition = window?.firstComposition
  }

  override suspend fun show(request: PrototypeRequest): Boolean = showMutex.withLock {
    var previous: ShowSnapshot? = null
    var candidate: Window? = null
    try {
      val accepted = mainThread.onMain {
        previous = ShowSnapshot(window)
        showOnMain(request).also { if (it) candidate = window }
      }
      if (!accepted) return@withLock false
      val added = checkNotNull(candidate)
      // Never await inside onMain: its dispatcher must remain free to apply Compose changes.
      if (!firstRenderWaiter.await(added.firstComposition, firstRenderTimeoutMillis)) {
        throw PrototypeRenderFailedException(
          "Prototype first composition did not complete within ${firstRenderTimeoutMillis}ms. " +
            "Check the prototype content and retry.",
        )
      }
      mainThread.onMain {
        check(window === added) { "Prototype was dismissed before its first composition" }
        previous
          ?.window
          ?.takeIf { it !== added }
          ?.let {
            if (!windowMotionEnabled(it) || !beginExit(it)) retire(it)
          }
        if (added !== previous?.window) onWindowAttached()
      }
      true
    } catch (error: Exception) {
      withContext(NonCancellable) {
        mainThread.onMain { previous?.let { rollbackShow(it, candidate) } }
      }
      throw error
    }
  }

  /** Restores the previous content revision, or removes a failed freshly attached window. */
  private fun rollbackShow(previous: ShowSnapshot, candidate: Window?) {
    val old = previous.window
    val failed = candidate ?: window
    if (old != null && failed === old && old.firstComposition !== previous.composition) {
      old.request = checkNotNull(previous.request)
      old.anchoredOrigin = previous.origin
      update(old, checkNotNull(previous.params))
      applyContent(old)
      old.back.sync(old.request.windowFocusable)
    } else if (failed != null && failed !== old && window === failed) {
      retire(failed)
      window = old
    }
    placement = window?.request?.placement
  }

  override suspend fun replace(request: PrototypeRequest): Boolean = show(request)

  /**
   * Only the system layer on the default display uses the service's own WindowManager: its default
   * token is the accessibility-overlay token, so a window added through it is stacked like an
   * accessibility overlay whatever its type. An app-layer window there would draw above the
   * notification shade and status bar (#10529), so it gets its own application-overlay window
   * context like any other display.
   */
  private fun windowFor(displayId: Int, layer: PrototypeWindowLayer): PrototypeDisplayWindow =
    if (displayId == Display.DEFAULT_DISPLAY && layer == PrototypeWindowLayer.SYSTEM) {
      PrototypeDisplayWindow(
        context,
        windowManager,
        navigationBarBottomPx = { navigationBarBottomPx(windowManager, sdkInt) },
        systemBarTopPx = { systemBarTopPx(windowManager) },
        density = densityProvider,
      )
    } else {
      requireNotNull(displayWindows.open(displayId, layer)) {
        if (displayId == Display.DEFAULT_DISPLAY) "Cannot attach an app-layer window"
        else "Unknown or disconnected display: $displayId"
      }
    }

  @InternalAutoMobilePrototypeApi
  override fun initialDeviceState(
    request: PrototypeRequest,
  ): kotlinx.serialization.json.JsonObject =
    prototypeInitialDeviceState(windowFor(request.displayId, request.layer).context)

  private fun showOnMain(request: PrototypeRequest): Boolean =
    PrototypeTrace.section(PrototypeTrace.HOST_SHOW) {
      if (destroyed || isBlocked() || request.isSuspended()) return@section false
      val current = window
      // An in-place update keeps the window's own display target; a fresh context per update would
      // be created on every non-default-display request only to be discarded. A window's type and
      // accessibility title are fixed at add time, so a layer or surface id change attaches a new
      // window like a display change.
      val inPlace = current?.takeIf {
        it.displayId == request.displayId &&
          it.request.layer == request.layer &&
          it.request.surfaceId == request.surfaceId
      }
      val target = inPlace?.target ?: windowFor(request.displayId, request.layer)
      val density = target.density()
      val cardBlur = request.floatingCardBlur(density, sdkInt)
      val resolved = request.resolveBackdrop(cardBlur)
      val params =
        prototypeLayoutParams(
          request.placement,
          request.hasTextField,
          density,
          sdkInt,
          request.layer,
          imeLift(request),
          // D-pad navigation uses the existing Back-only key focus mode, without attaching the IME.
          hasStackBack = request.hasStackBack || tvNavigation,
          opaque = prototypeWindowOpaque(request),
          surfaceId = request.surfaceId,
          blurBehindRadiusPx = backdropBlurPx(resolved, density),
        )
      windowControls.apply(params, request.windowControls)
      target.constrainDismissWindow(params, request)
      if (touchThroughToken != null) {
        params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
      }
      // New content places its own anchored root again, so a replaced spec starts from its
      // placement.
      val reusable = inPlace?.takeIf { it.cardBlur == cardBlur }
      if (reusable != null && (!request.bringToFront || !windowMotionEnabled(request, target))) {
        reusable.anchoredOrigin = null
        updateInPlace(reusable, resolved, params)
      } else addWindow(target, resolved, params, cardBlur)
    }

  private fun PrototypeRequest.resolveBackdrop(cardBlur: PrototypeCardBlur?): PrototypeRequest =
    if (placement is PrototypePlacement.Floating && cardBlur == null) withTonalBackdrop() else this

  private fun PrototypeRequest.withTonalBackdrop(): PrototypeRequest =
    if (backdrop?.mode == PrototypeBackdropMode.BLUR)
      copy(backdrop = backdrop.copy(mode = PrototypeBackdropMode.FALLBACK))
    else this

  /** The keyboard's reach for a bottom sheet; other placements never read it. */
  private fun imeLift(request: PrototypeRequest): Int =
    if (prototypeImeShiftPx(request.placement, 1) == 0) 0
    else
      try {
        imeInset.liftPx(request.displayId)
      } catch (error: Exception) {
        // Best-effort: an unreadable keyboard leaves the sheet at the screen edge, as before.
        Log.w(TAG, "Keyboard bounds unavailable; sheet stays at the screen edge", error)
        0
      }

  private fun updateInPlace(
    current: Window,
    request: PrototypeRequest,
    params: WindowManager.LayoutParams,
  ): Boolean {
    if (!update(current, params)) return false
    current.request = request
    placement = request.placement
    try {
      applyContent(current)
    } catch (error: Exception) {
      throw PrototypeRenderFailedException(
        "Prototype first composition failed: ${error.message}",
        error,
      )
    }
    current.back.sync(request.windowFocusable)
    return true
  }

  /**
   * Attaches a new window on the request's display. A window being replaced on another display is
   * retired only after the new content applies its first composition, so a failed show leaves the
   * old prototype in place.
   */
  private fun addWindow(
    target: PrototypeDisplayWindow,
    request: PrototypeRequest,
    params: WindowManager.LayoutParams,
    cardBlur: PrototypeCardBlur?,
  ): Boolean {
    val owner = PrototypeWindowOwner()
    val view =
      PrototypeComposeView(
          target.context,
          ::backDecision,
          ::dismissFromBack,
          escapeSchedulerFactory,
          escapeTouchSlop(target.context),
          dispatchToContent,
        )
        .apply {
          setViewTreeLifecycleOwner(owner)
          setViewTreeSavedStateRegistryOwner(owner)
          setViewTreeViewModelStoreOwner(owner)
          setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnViewTreeLifecycleDestroyed)
        }
    val added =
      Window(
        view,
        PrototypeBackBinding(sdkInt, backRegistrarFactory(view), ::dismissFromBack),
        owner,
        target,
        request.displayId,
        params,
        request,
      )
    try {
      applyContent(added)
      if (cardBlur != null) attachCardBlur(added, cardBlur)
      if (added.cardWindow == null) target.windowManager.addView(view, params)
    } catch (error: Exception) {
      Log.e(TAG, "Failed to add prototype", error)
      // addView may throw after partially attaching the view/composition.
      if (isViewAttached(added.surfaceView)) retire(added)
      else {
        view.releaseEscape()
        added.back.release()
        owner.destroy()
        view.disposeComposition()
      }
      throw PrototypeRenderFailedException(
        "Prototype window attach or first composition failed: ${error.message}. Check the content and retry.",
        error,
      )
    }
    window = added
    placement = request.placement
    owner.resume()
    added.back.sync(request.windowFocusable)
    return true
  }

  private fun attachCardBlur(added: Window, blur: PrototypeCardBlur) {
    try {
      added.cardWindow = cardBlurHost.attach(added.target.context, added.view, added.params, blur)
      added.cardBlur = blur
    } catch (@Suppress("TooGenericExceptionCaught") error: Exception) {
      Log.w(TAG, "Card blur attachment failed, drawing tonal backdrop", error)
      added.request = added.request.withTonalBackdrop()
      applyContent(added)
    }
  }

  /** Best-effort removal of a window superseded on another display; it is no longer tracked. */
  private fun retire(old: Window) {
    try {
      old.remove()
    } catch (error: Exception) {
      // The old display may already be gone, taking its windows with it; nothing else to undo.
      Log.w(TAG, "Superseded prototype was already removed", error)
    }
    old.view.releaseEscape()
    old.back.release()
    old.owner.destroy()
    old.view.disposeComposition()
    old.request.motionActivity?.release(old)
    old.request.exitResources?.release(old.view)
  }

  private fun applyContent(current: Window) {
    val request = current.request
    val applied = CompletableDeferred<Unit>()
    current.firstComposition = applied
    // Fullscreen chrome never inherits spec opacity, styles, clipping or modal sheets.
    val chrome = prototypeHostChrome(request)
    current.view.alpha = chrome.windowAlpha
    current.view.configureEscape(chrome.escape)
    val target = current.target
    val geometry = windowGeometry(current)
    current.view.setContent {
      SideEffect { applied.complete(Unit) }
      CompositionLocalProvider(LocalPrototypeWindowGeometry provides geometry) {
        PrototypeWindowMotion(
          current.visible.value,
          PrototypeWindowMotionSpec(
            request.transition,
            when (request.placement) {
              is PrototypePlacement.Sheet -> "sheet"
              is PrototypePlacement.Floating -> "floating"
              else -> "fullscreen"
            },
            (request.placement as? PrototypePlacement.Sheet)?.edge?.name?.lowercase() ?: "bottom",
            request.motion,
            request.animateEnter,
          ),
          request.motionActivity,
        ) {
          val anchoredOriginYPx = current.anchoredOrigin?.y
          PrototypeWindowContent(request, current.view.escapeState, anchoredOriginYPx) {
            prototypeInsetFloor(
              request.placement,
              target.density(),
              target.navigationBarBottomPx(),
              target.systemBarTopPx(),
              anchoredOriginYPx,
            )
          }
        }
      }
    }
  }

  /**
   * Anchors are screen coordinates: nodes subtract the window's screen origin. A floating window
   * follows its anchored root instead, so it covers the anchor and nothing else (#9316).
   */
  private fun windowGeometry(current: Window): PrototypeWindowGeometry =
    PrototypeWindowGeometry(
      originOnScreen = { prototypeViewWindowOrigin(current.view) },
      moveTo =
        if (current.request.placement is PrototypePlacement.Floating)
          { origin ->
            moveAnchored(current, origin)
          }
        else null,
    )

  /** The current window's geometry, as its content sees it; null without a window. */
  internal fun currentWindowGeometry(): PrototypeWindowGeometry? = window?.let(::windowGeometry)

  /**
   * Called from layout, so the window update is posted rather than re-entering a traversal. An
   * unchanged origin is ignored, which also ends the relayout the move itself causes.
   */
  private fun moveAnchored(current: Window, origin: IntOffset) {
    if (current.anchoredOrigin == origin) return
    current.anchoredOrigin = origin
    mainThread.post {
      if (window !== current || current.anchoredOrigin != origin) return@post
      val params = copyParams(current.params)
      applyAnchoredOrigin(params, origin)
      current.target.constrainDismissWindow(params, current.request)
      update(current, params)
    }
  }

  override suspend fun relayout(): Boolean = mainThread.onMain {
    val current = window ?: return@onMain true
    if (isBlocked() || current.request.isSuspended()) return@onMain dismissOnMain()
    relayoutOnMain(current)
  }

  private fun relayoutOnMain(current: Window): Boolean {
    val params =
      prototypeLayoutParams(
        current.request.placement,
        current.request.hasTextField,
        current.target.density(),
        sdkInt,
        current.request.layer,
        imeLift(current.request),
        hasStackBack = current.request.hasStackBack || tvNavigation,
        opaque = prototypeWindowOpaque(current.request),
        surfaceId = current.request.surfaceId,
        blurBehindRadiusPx = backdropBlurPx(current.request, current.target.density()),
      )
    windowControls.apply(params, current.request.windowControls)
    current.anchoredOrigin?.let { applyAnchoredOrigin(params, it) }
    current.target.constrainDismissWindow(params, current.request)
    if (touchThroughToken != null)
      params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
    if (copyParams(current.params).copyFrom(params) == 0 && isViewAttached(current.surfaceView))
      return true
    return update(current, params)
  }

  override suspend fun setTextFieldVisible(visible: Boolean): Boolean = mainThread.onMain {
    val current = window ?: return@onMain true
    val previous = current.request
    if (previous.hasTextField == visible) return@onMain true
    if (!visible) hideKeyboard(current.view)
    current.request = previous.copy(hasTextField = visible)
    val applied = relayoutOnMain(current)
    if (applied) current.back.sync(current.request.windowFocusable) else current.request = previous
    applied
  }

  override suspend fun setStackBackEnabled(enabled: Boolean): Boolean = mainThread.onMain {
    val current = window ?: return@onMain true
    val previous = current.request
    if (previous.hasStackBack == enabled) return@onMain true
    current.request = previous.copy(hasStackBack = enabled)
    val applied = relayoutOnMain(current)
    if (applied) current.back.sync(current.request.windowFocusable) else current.request = previous
    applied
  }

  override suspend fun <T> readClipboard(read: () -> T): T = clipboardMutex.withLock {
    val current = mainThread.onMain { window } ?: throw SecurityException("No foreground prototype")
    val previous = current.request.hasStackBack
    val wasFocusable = mainThread.onMain { current.view.isFocusableInTouchMode }
    try {
      if (!setStackBackEnabled(true)) throw SecurityException("Clipboard focus unavailable")
      mainThread.onMain {
        if (!current.view.hasWindowFocus()) {
          current.view.isFocusableInTouchMode = true
          current.view.requestFocus()
        }
      }
      frames.awaitFrames(2)
      mainThread.onMain {
        if (!current.view.hasWindowFocus()) throw SecurityException("Clipboard focus unavailable")
        read()
      }
    } finally {
      kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
        if (mainThread.onMain { window === current }) {
          setStackBackEnabled(previous)
          mainThread.onMain { current.view.isFocusableInTouchMode = wasFocusable }
        }
      }
    }
  }

  override suspend fun hideKeyboard() = mainThread.onMain {
    window?.let { hideKeyboard(it.view) }
    Unit
  }

  /** Still focused here: ask the keyboard to go before clearing the prototype's focus. */
  private fun hideKeyboard(view: View) {
    keyboard.hideIme(view)
    keyboard.clearFocus(view)
  }

  private fun backDecision(event: KeyEvent): PrototypeBackDecision =
    prototypeBackDecision(
      window?.request?.windowFocusable == true,
      event.keyCode,
      event.action,
      event.isCanceled,
    )

  /** The one Back target for the key-event path and the predictive-back callback. */
  private fun dismissFromBack() {
    val request = window?.request?.takeIf { it.windowFocusable } ?: return
    backScope.launch { (request.onHostBack ?: request.onHostDismiss)() }
  }

  override suspend fun setOpacity(percent: Int) {
    require(percent in 0..100) { "Opacity must be in 0..100" }
    mainThread.onMain {
      window?.let {
        val previousRequest = it.request
        val newRequest = previousRequest.copy(opacityPercent = percent)
        it.request = newRequest
        if (prototypeWindowOpaque(previousRequest) != prototypeWindowOpaque(newRequest)) {
          relayoutOnMain(it)
        }
        applyContent(it)
      }
    }
  }

  override suspend fun dismiss(): Boolean = mainThread.onMain {
    val current = window ?: return@onMain true
    if (!windowMotionEnabled(current)) return@onMain dismissOnMain()
    if (!beginExit(current)) return@onMain window == null
    touchThroughToken = null
    window = null
    placement = null
    true
  }

  override suspend fun dismissImmediately(): Boolean = mainThread.onMain {
    finishExits()
    dismissOnMain()
  }

  private fun finishExits() {
    exiting.toList().forEach(::retire)
    exiting.clear()
  }

  private fun windowMotionEnabled(current: Window): Boolean =
    windowMotionEnabled(current.request, current.target)

  private fun windowMotionEnabled(
    request: PrototypeRequest,
    target: PrototypeDisplayWindow,
  ): Boolean {
    val resolver = target.context.contentResolver
    return request.transition != "none" &&
      request.motion != "none" &&
      android.provider.Settings.Global.getFloat(
        resolver,
        android.provider.Settings.Global.ANIMATOR_DURATION_SCALE,
        1f,
      ) != 0f &&
      android.provider.Settings.Global.getFloat(
        resolver,
        android.provider.Settings.Global.TRANSITION_ANIMATION_SCALE,
        1f,
      ) != 0f
  }

  private val exiting = mutableSetOf<Window>()

  private fun beginExit(current: Window): Boolean {
    val params = WindowManager.LayoutParams().apply { copyFrom(current.params) }
    params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
    // An exiting overlay can stay attached for its fade, but must release its window controls now.
    windowControls.apply(params, PrototypeWindowControls())
    if (!update(current, params)) return false
    current.visible.value = false
    current.back.release()
    exiting.add(current)
    current.request.motionActivity?.report(current, true)
    current.request.exitResources?.retain(
      current.view,
      { if (exiting.remove(current)) retire(current) },
      current.request.surfaceId,
      current.request.exitMetadata,
    )
    backScope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) {
      settleTimer.awaitSettle(400)
      mainThread.onMain { if (exiting.remove(current)) retire(current) }
    }
    return true
  }

  private fun dismissOnMain(): Boolean {
    val current = window ?: return true
    try {
      current.remove()
    } catch (error: Exception) {
      if (isNotAttached(error)) {
        Log.w(TAG, "Prototype already detached; clearing window", error)
      } else {
        Log.e(TAG, "Failed to remove prototype; dismissal can be retried", error)
        return false
      }
    }
    clearWindow(current)
    return true
  }

  private fun clearWindow(current: Window) {
    touchThroughToken = null
    window = null
    placement = null
    current.view.releaseEscape()
    current.back.release()
    current.owner.destroy()
    current.view.disposeComposition()
  }

  override suspend fun destroy(): Boolean = mainThread.onMain {
    destroyed = true
    finishExits()
    touchThroughToken = null
    dismissOnMain()
  }

  override suspend fun <T> withTouchThrough(settleMillis: Long, block: suspend () -> T): T =
    gestureMutex.withLock {
      if (window == null) return@withLock block()
      val token = Any()
      try {
        val activated =
          withContext(NonCancellable) {
            mainThread.onMain {
              val current = window
              if (current == null || destroyed) false
              else {
                val params = copyParams(current.params)
                params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                check(update(current, params)) { "Failed to enable prototype touch-through" }
                touchThroughToken = token
                true
              }
            }
          }
        currentCoroutineContext().ensureActive()
        if (activated)
          settleTimer.awaitSettle(settleMillis.coerceAtLeast(MIN_TOUCH_THROUGH_SETTLE_MILLIS))
        currentCoroutineContext().ensureActive()
        block()
      } finally {
        withContext(NonCancellable) {
          mainThread.onMain {
            if (touchThroughToken === token) {
              val current = window
              if (current != null) {
                val params = copyParams(current.params)
                params.flags = params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
                check(update(current, params)) { "Failed to restore prototype touchability" }
              }
              touchThroughToken = null
            }
          }
        }
      }
    }

  override suspend fun <T> withHiddenForCapture(
    frameTimeoutMillis: Long,
    maxHiddenMillis: Long,
    restores: CaptureRestores?,
    block: suspend () -> T,
  ): PrototypeHiddenCapture<T> {
    val ownRestores = restores ?: CaptureRestores()
    try {
      return hiddenForCapture(frameTimeoutMillis, maxHiddenMillis, ownRestores, block)
    } finally {
      // Awaited after the capture lock is free: a later hide is queued behind the restore on main.
      if (restores == null) ownRestores.await()
    }
  }

  private suspend fun <T> hiddenForCapture(
    frameTimeoutMillis: Long,
    maxHiddenMillis: Long,
    restores: CaptureRestores,
    block: suspend () -> T,
  ): PrototypeHiddenCapture<T> = captureMutex.withLock {
    val hide = CaptureHide()
    try {
      // The hide is a post to main that a caller cannot recall, so a starved main thread must not
      // hold this call: the wait is cancellable and `hide.abandoned` turns a late hide into a
      // no-op.
      val hidden = mainThread.onMainCancellable(hide::hideOnMain)
      if (hidden == null) return@withLock PrototypeHiddenCapture(block(), prototypeExcluded = true)
      val confirmed =
        withTimeoutOrNull(frameTimeoutMillis) { frames.awaitFrames(HIDE_CONFIRM_FRAMES) } != null
      if (!confirmed) Log.w(TAG, "Prototype hide unconfirmed after ${frameTimeoutMillis}ms")
      PrototypeHiddenCapture(captureWhileHidden(maxHiddenMillis, block), confirmed)
    } finally {
      // The restore is queued behind any hide still waiting on main, so the prototype is never
      // left hidden, and it is the caller that waits for it, within one bounded budget.
      hide.abandoned = true
      if (!hide.foundNoWindow) {
        mainThread.postRestore { restoreAfterCapture(hide.view) }?.let(restores::track)
      }
    }
  }

  /** One hide-for-capture: [view] is set on main by [hideOnMain], and read there by the restore. */
  private inner class CaptureHide {
    /** Set by the caller once it stops waiting, before the restore is queued behind the hide. */
    @Volatile var abandoned = false
    @Volatile var view: View? = null

    /** The hide ran on main and found no window, so there is nothing to restore. */
    @Volatile var foundNoWindow = false

    fun hideOnMain(): View? {
      if (abandoned) return null
      return hideForCaptureOnMain().also {
        view = it
        foundNoWindow = it == null
      }
    }
  }

  /** The view hidden for a capture, or null when no window is showing. */
  private fun hideForCaptureOnMain(): View? {
    val current = window ?: return null
    current.owner.pause()
    return current.surfaceView.also { it.visibility = View.INVISIBLE }
  }

  private suspend fun <T> captureWhileHidden(maxHiddenMillis: Long, block: suspend () -> T): T {
    // The wrapper tells this bound's expiry from a null result, and from a caller's own deadline,
    // which must keep propagating as its cancellation.
    val captured = withTimeoutOrNull(maxHiddenMillis) { HiddenResult(block()) }
    return checkNotNull(captured) { "Capture kept the prototype hidden over ${maxHiddenMillis}ms" }
      .value
  }

  private class HiddenResult<T>(val value: T)

  /**
   * Restores the hidden view itself: an in-place update kept it, and a window that replaced or
   * removed it in the meantime is unaffected (a detached view is harmless to touch). A capture hide
   * never re-shows a blocked prototype (lock screen, or suspended because its app left the
   * front, #10261): a window still attached then is removed as relayout would, and the controller's
   * own restore path shows it again once unblocked.
   */
  private fun restoreAfterCapture(view: View?) {
    if (view == null) return
    try {
      if (!isBlocked() && window?.request?.isSuspended?.invoke() != true) {
        view.visibility = View.VISIBLE
        if (window?.surfaceView === view) window?.owner?.resume()
      } else if (window?.surfaceView === view) dismissOnMain()
    } catch (error: Exception) {
      Log.e(TAG, "Failed to restore prototype after capture", error)
    }
  }

  private fun update(current: Window, params: WindowManager.LayoutParams): Boolean {
    try {
      current.update(params)
    } catch (error: Exception) {
      Log.e(TAG, "Failed to update prototype", error)
      if (isNotAttached(error) && window === current) {
        if (current.cardWindow != null) {
          runCatching { current.remove() }
            .onFailure { Log.w(TAG, "Prototype card already detached", it) }
        }
        clearWindow(current)
        onWindowLost()
      }
      return false
    }
    return true
  }

  private fun isNotAttached(error: Exception) = error is IllegalArgumentException

  private fun copyParams(params: WindowManager.LayoutParams) =
    WindowManager.LayoutParams().apply { copyFrom(params) }

  companion object {
    private const val TAG = "PrototypeHost"
  }
}

/**
 * Like [onMain] but the caller's wait is cancellable. A post already queued still runs, so [work]
 * must be safe to run after its caller stopped waiting.
 */
private suspend fun <T> PrototypeMainThread.onMainCancellable(work: () -> T): T {
  if (isMainThread()) return work()
  return suspendCancellableCoroutine { continuation ->
    val accepted = post {
      val result = runCatching { work() }
      result.exceptionOrNull()?.let {
        Log.e("PrototypeHost", "Posted prototype operation failed", it)
      }
      continuation.resumeWith(result)
    }
    check(accepted) { "Main queue refused prototype operation" }
  }
}

/**
 * Runs [work] inline on main, otherwise queues it. The returned job completes once it has run; null
 * when the main queue refused it. A post that is never waited on still runs later.
 */
private fun PrototypeMainThread.postRestore(work: () -> Unit): Job? {
  if (isMainThread()) {
    work()
    return null
  }
  val done = CompletableDeferred<Unit>()
  val accepted = post {
    try {
      work()
    } finally {
      done.complete(Unit)
    }
  }
  if (!accepted) Log.e("PrototypeHost", "Main queue refused work")
  return done.takeIf { accepted }
}

/** Places a floating window's top-start corner at [origin], in screen px. */
private fun applyAnchoredOrigin(params: WindowManager.LayoutParams, origin: IntOffset) {
  params.gravity = Gravity.TOP or Gravity.START
  params.x = origin.x
  params.y = origin.y
}

enum class PrototypeBackDecision {
  /** Not ours: let the view tree and the platform handle the key. */
  PASS,

  /** Swallow the key without acting (the down half of a Back press, or a canceled up). */
  CONSUME,

  /** Back completed on a focusable prototype: dispatch to its pop-or-dismiss target. */
  DISMISS,
}

/**
 * Back reaches the prototype only while its window is focusable: on TV, while a text field is
 * visible, or while stack navigation can pop. Dispatch fires once, on the up half of an uncanceled
 * press.
 */
fun prototypeBackDecision(
  focusable: Boolean,
  keyCode: Int,
  action: Int,
  canceled: Boolean,
): PrototypeBackDecision =
  when {
    !focusable || keyCode != KeyEvent.KEYCODE_BACK -> PrototypeBackDecision.PASS
    action == KeyEvent.ACTION_UP && !canceled -> PrototypeBackDecision.DISMISS
    else -> PrototypeBackDecision.CONSUME
  }

/**
 * The window's root view: the only place a non-activity window sees its Back key event. ComposeView
 * is final, so this mirrors its content hosting (state-held content, composition on attach) on
 * AbstractComposeView and keeps ComposeView's accessibility class name for hierarchy consumers.
 */
internal class PrototypeComposeView(
  context: Context,
  private val decide: (KeyEvent) -> PrototypeBackDecision,
  private val onBack: () -> Unit,
  escapeSchedulerFactory: (View) -> PrototypeEscapeScheduler = ::viewPrototypeEscapeScheduler,
  touchSlop: Int = ViewConfiguration.get(context).scaledTouchSlop,
  private val dispatchToContent: ((MotionEvent) -> Boolean)? = null,
  accessibilitySchedulerFactory: (View) -> PrototypeEscapeScheduler =
    ::viewPrototypeEscapeScheduler,
  nowMs: () -> Long = android.os.SystemClock::uptimeMillis,
) : AbstractComposeView(context) {
  private val content = mutableStateOf<(@Composable () -> Unit)?>(null)
  private val accessibilityCoalescer = PrototypeAccessibilityCoalescer(nowMs)
  private val accessibilityScheduler = accessibilitySchedulerFactory(this)
  private var cancelAccessibilityTrailing: (() -> Unit)? = null
  val escapeState = PrototypeEscapeState()
  private var escapeActive = false
  private var lastTouch: MotionEvent? = null
  private val escapeTracker =
    PrototypeEscapeTracker(touchSlop, escapeSchedulerFactory(this)) {
      // Recognition happens on the view thread, even if stationary fingers produce no MOVE.
      lastTouch?.let { event ->
        val cancel = MotionEvent.obtain(event)
        cancel.action = MotionEvent.ACTION_CANCEL
        try {
          dispatchContent(cancel)
        } finally {
          cancel.recycle()
        }
      }
      escapeState.reveal()
    }

  fun configureEscape(active: Boolean) {
    // In-place content/opacity changes must not interrupt a hold, swallow or pill timeout.
    if (escapeActive == active) return
    releaseEscape()
    escapeActive = active
  }

  fun releaseEscape() {
    escapeActive = false
    escapeTracker.reset()
    lastTouch?.recycle()
    lastTouch = null
    escapeState.hide()
  }

  override fun onDetachedFromWindow() {
    cancelAccessibilityTrailing?.invoke()
    cancelAccessibilityTrailing = null
    accessibilityCoalescer.reset()
    escapeTracker.reset()
    lastTouch?.recycle()
    lastTouch = null
    escapeState.hide()
    super.onDetachedFromWindow()
  }

  override fun onRequestSendAccessibilityEvent(
    child: View,
    event: android.view.accessibility.AccessibilityEvent,
  ): Boolean {
    if (!isCoalescibleAccessibilityEvent(event.eventType, event.contentChangeTypes)) {
      return super.onRequestSendAccessibilityEvent(child, event)
    }
    when (accessibilityCoalescer.onCoalescible()) {
      PrototypeAccessibilityCoalescer.Action.EMIT_NOW -> emitAccessibilitySubtreeChanged()
      PrototypeAccessibilityCoalescer.Action.SCHEDULE_TRAILING -> {
        cancelAccessibilityTrailing =
          accessibilityScheduler.schedule(accessibilityCoalescer.remainingMs()) {
            cancelAccessibilityTrailing = null
            accessibilityCoalescer.onTrailingFired()
            emitAccessibilitySubtreeChanged()
          }
      }
      PrototypeAccessibilityCoalescer.Action.NONE -> Unit
    }
    return false
  }

  private fun emitAccessibilitySubtreeChanged() {
    notifySubtreeAccessibilityStateChanged(
      this,
      this,
      android.view.accessibility.AccessibilityEvent.CONTENT_CHANGE_TYPE_SUBTREE,
    )
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    if (!escapeActive) return dispatchContent(event)
    lastTouch?.recycle()
    lastTouch = MotionEvent.obtain(event)
    val swallow = escapeTracker.sample(prototypeEscapeAction(event), prototypeEscapePointers(event))
    val handled = if (swallow) true else dispatchContent(event)
    if (
      event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL
    ) {
      lastTouch?.recycle()
      lastTouch = null
    }
    return handled
  }

  private fun dispatchContent(event: MotionEvent): Boolean =
    dispatchToContent?.invoke(event) ?: super.dispatchTouchEvent(event)

  override var shouldCreateCompositionOnAttachedToWindow: Boolean = false
    private set

  @Composable
  override fun Content() {
    content.value?.invoke()
  }

  fun setContent(content: @Composable () -> Unit) {
    shouldCreateCompositionOnAttachedToWindow = true
    this.content.value = content
    if (isAttachedToWindow) createComposition()
  }

  override fun getAccessibilityClassName(): CharSequence = ComposeView::class.java.name

  override fun dispatchKeyEvent(event: KeyEvent): Boolean =
    when (decide(event)) {
      PrototypeBackDecision.PASS -> super.dispatchKeyEvent(event)
      PrototypeBackDecision.CONSUME -> true
      PrototypeBackDecision.DISMISS -> {
        onBack()
        true
      }
    }
}

/** A view-local scheduler: no global handler survives removal of the window. */
private fun viewPrototypeEscapeScheduler(view: View) = PrototypeEscapeScheduler { millis, block ->
  val callback = Runnable { block() }
  view.postDelayed(callback, millis)
  return@PrototypeEscapeScheduler {
    view.removeCallbacks(callback)
    Unit
  }
}

private fun prototypeEscapeAction(event: MotionEvent): PrototypeEscapeAction =
  when (event.actionMasked) {
    MotionEvent.ACTION_DOWN -> PrototypeEscapeAction.DOWN
    MotionEvent.ACTION_POINTER_DOWN -> PrototypeEscapeAction.POINTER_DOWN
    MotionEvent.ACTION_POINTER_UP -> PrototypeEscapeAction.POINTER_UP
    MotionEvent.ACTION_UP -> PrototypeEscapeAction.UP
    MotionEvent.ACTION_CANCEL -> PrototypeEscapeAction.CANCEL
    else -> PrototypeEscapeAction.MOVE
  }

private fun prototypeEscapePointers(event: MotionEvent): List<PrototypeEscapePointer> {
  if (
    event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL
  ) {
    return emptyList()
  }
  return (0 until event.pointerCount)
    .filterNot { event.actionMasked == MotionEvent.ACTION_POINTER_UP && it == event.actionIndex }
    .map { PrototypeEscapePointer(event.getPointerId(it), event.getX(it), event.getY(it)) }
}

/** Temporary hard-coded content until the spec renderer supplies the request slot. */
@Composable
fun PrototypeTestContent() {
  Box(Modifier.padding(16.dp)) { Text("CtrlProxy prototype") }
}

/**
 * Host chrome is computed from window options, outside the author-controlled render tree.
 * [closeVisible] is the compact close control a persistent non-fullscreen prototype carries.
 * Fullscreen has a dismiss row or [escape], whose pill and accessibility action let a person remove
 * even a prototype that outlived its session.
 */
data class PrototypeHostChrome(
  val dismissVisible: Boolean,
  val windowAlpha: Float,
  val contentAlpha: Float,
  val closeVisible: Boolean = false,
  val escape: Boolean = false,
)

internal fun prototypeWindowOpaque(request: PrototypeRequest): Boolean =
  request.opaqueSurface &&
    request.placement is PrototypePlacement.Fullscreen &&
    request.opacityPercent == 100 &&
    !prototypeHostChrome(request).dismissVisible

fun prototypeHostChrome(request: PrototypeRequest): PrototypeHostChrome {
  val fullscreen = request.placement is PrototypePlacement.Fullscreen
  val close = request.persistent && !fullscreen
  // Host controls never inherit spec opacity: only the authored content fades.
  val opaqueWindow = fullscreen || close
  val opacity = request.opacityPercent / 100f
  return PrototypeHostChrome(
    fullscreen && request.chrome == PrototypeWindowChrome.BAR,
    if (opaqueWindow) 1f else opacity,
    if (opaqueWindow) opacity else 1f,
    closeVisible = close,
    escape = fullscreen && request.chrome == PrototypeWindowChrome.NONE,
  )
}

@Composable
internal fun PrototypeWindowContent(
  request: PrototypeRequest,
  escapeState: PrototypeEscapeState = remember { PrototypeEscapeState() },
  anchoredOriginYPx: Int? = null,
  insetFloor: () -> PrototypeInsetFloor,
) {
  // Read again when the bar moves on rotation or an anchored window changes its screen origin.
  val configuration = LocalConfiguration.current
  val floor = remember(request.placement, configuration, anchoredOriginYPx) { insetFloor() }
  val chrome = prototypeHostChrome(request)
  val scope = rememberCoroutineScope()
  val shown = request.theme?.collectAsState()?.value
  val touchExploration = prototypeTouchExplorationEnabled()
  val revealCounter = escapeState.revealCounter
  LaunchedEffect(revealCounter, chrome.escape, touchExploration) {
    if (chrome.escape && escapeState.revealed && !touchExploration) {
      delay(PROTOTYPE_ESCAPE_PILL_MILLIS)
      escapeState.hide()
    }
  }
  PrototypeHostTheme(shown) {
    PrototypeChrome(request, chrome, floor, scope, escapeState.revealed || touchExploration)
  }
}

/** Only host dismiss chrome is inset; fullscreen authored content keeps its viewport. */
@Composable
private fun prototypeRoundDismissPadding(): PaddingValues {
  val configuration = LocalConfiguration.current
  if (!configuration.isScreenRound) return PaddingValues(0.dp)
  val size = LocalWindowInfo.current.containerSize
  val safe = prototypeRoundSafeArea(size.width, size.height, true)
  return with(LocalDensity.current) {
    PaddingValues(
      start = safe.horizontal.toDp(),
      top = safe.vertical.toDp(),
      end = safe.horizontal.toDp(),
    )
  }
}

@Composable
private fun PrototypeChrome(
  request: PrototypeRequest,
  chrome: PrototypeHostChrome,
  floor: PrototypeInsetFloor,
  scope: CoroutineScope,
  escapeVisible: Boolean,
) {
  val fullscreen = request.placement as? PrototypePlacement.Fullscreen
  if (chrome.dismissVisible) {
    Column(Modifier.fillMaxSize()) {
      // Reserve inset-aware space and clip the spec below it. Modal scrims cannot cover it. The
      // bar is translucent, themed like the spec, and only as tall as its close chip's hit target
      // (#10437, #15119).
      val dismissColors = prototypeDismissColors(MaterialTheme.colorScheme)
      Box(
        Modifier.fillMaxWidth()
          .background(dismissColors.background)
          .windowInsetsPadding(
            WindowInsets.systemBars
              .union(floor.asComposeInsets())
              .union(WindowInsets.displayCutout)
              .only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal),
          )
          .padding(prototypeRoundDismissPadding()),
      ) {
        PrototypeCloseChip(
          onClick = { scope.launch { request.onHostDismiss() } },
          modifier = Modifier.align(Alignment.CenterEnd),
        )
      }
      Box(
        Modifier.weight(1f)
          .fillMaxWidth()
          .clipToBounds()
          .alpha(chrome.contentAlpha)
          .background(
            prototypeThemedScrim(fullscreen?.scrim, fullscreen?.scrimSpec) ?: Color.Transparent,
          ),
      ) {
        CompositionLocalProvider(
          LocalPrototypeInsetFloor provides floor,
          LocalPrototypeFillsWindow provides true,
        ) {
          request.BackdropContent()
        }
      }
    }
  } else if (chrome.escape) {
    PrototypeChromelessContent(request, chrome, floor, scope, escapeVisible)
  } else if (chrome.closeVisible) {
    PrototypeCloseOverlay(request, chrome, floor, scope)
  } else
    Box {
      CompositionLocalProvider(LocalPrototypeInsetFloor provides floor) {
        request.BackdropContent()
      }
    }
}

@Composable
private fun PrototypeRequest.BackdropContent() {
  PrototypeBackdropLayer(backdrop, backdropShape, content)
}

/** Observe TalkBack changes for this composition, and release the platform listener with it. */
@Composable
private fun prototypeTouchExplorationEnabled(): Boolean {
  val context = LocalContext.current
  val manager =
    remember(context) {
      context.getSystemService(Context.ACCESSIBILITY_SERVICE) as AccessibilityManager
    }
  var enabled by remember(manager) { mutableStateOf(manager.isTouchExplorationEnabled) }
  DisposableEffect(manager) {
    val listener = AccessibilityManager.TouchExplorationStateChangeListener { enabled = it }
    manager.addTouchExplorationStateChangeListener(listener)
    enabled = manager.isTouchExplorationEnabled
    onDispose { manager.removeTouchExplorationStateChangeListener(listener) }
  }
  return enabled
}

@Composable
private fun PrototypeCloseOverlay(
  request: PrototypeRequest,
  chrome: PrototypeHostChrome,
  floor: PrototypeInsetFloor,
  scope: CoroutineScope,
) {
  Box {
    // Not `alpha`, which clips to this wrap-content box: anchored nodes are drawn outside it.
    Box(Modifier.graphicsLayer { alpha = chrome.contentAlpha }) {
      CompositionLocalProvider(LocalPrototypeInsetFloor provides floor) {
        request.BackdropContent()
      }
    }
    // Drawn after the content so authored nodes cannot cover it.
    PrototypeCloseChip(
      onClick = { scope.launch { request.onHostDismiss() } },
      modifier =
        Modifier.align(Alignment.TopEnd)
          .windowInsetsPadding(
            WindowInsets.systemBars
              .union(floor.asComposeInsets())
              .union(WindowInsets.displayCutout)
              .only(WindowInsetsSides.Top + WindowInsetsSides.End),
          ),
    )
  }
}

@Composable
private fun PrototypeChromelessContent(
  request: PrototypeRequest,
  chrome: PrototypeHostChrome,
  floor: PrototypeInsetFloor,
  scope: CoroutineScope,
  escapeVisible: Boolean,
) {
  val fullscreen = request.placement as PrototypePlacement.Fullscreen
  // Keep dismiss semantics on an unfaded host wrapper, accessible even at opacity zero.
  Box(
    Modifier.fillMaxSize().semantics {
      // The escape pill's tag is the resource id observe and tapOn see (#15120).
      testTagsAsResourceId = true
      dismiss(label = "Dismiss AutoMobile prototype") {
        scope.launch { request.onHostDismiss() }
        true
      }
    },
  ) {
    Box(
      Modifier.fillMaxSize()
        .clipToBounds()
        .alpha(chrome.contentAlpha)
        .background(
          prototypeThemedScrim(fullscreen.scrim, fullscreen.scrimSpec) ?: Color.Transparent,
        ),
    ) {
      CompositionLocalProvider(
        LocalPrototypeFillsWindow provides true,
        LocalPrototypeInsetFloor provides floor,
      ) {
        request.BackdropContent()
      }
    }
    if (escapeVisible) {
      Box(
        Modifier.align(Alignment.TopCenter)
          .windowInsetsPadding(
            WindowInsets.systemBars
              .union(floor.asComposeInsets())
              .union(WindowInsets.displayCutout)
              .only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal),
          )
          .padding(top = ESCAPE_PILL_TOP_PADDING_DP.dp)
          .padding(prototypeRoundDismissPadding()),
      ) {
        val colors = prototypeCloseColors(MaterialTheme.colorScheme)
        TextButton(
          onClick = { scope.launch { request.onHostDismiss() } },
          modifier =
            Modifier.testTag(PROTOTYPE_DISMISS_TEST_TAG).background(colors.background, CircleShape),
          colors = ButtonDefaults.textButtonColors(contentColor = colors.content),
        ) {
          Text("Dismiss AutoMobile prototype", style = MaterialTheme.typography.labelMedium)
        }
      }
    }
  }
}
