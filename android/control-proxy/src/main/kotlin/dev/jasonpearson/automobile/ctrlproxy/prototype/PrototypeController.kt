package dev.jasonpearson.automobile.ctrlproxy.prototype

import android.util.Log
import android.view.Display
import dev.jasonpearson.automobile.ctrlproxy.ScreenshotController
import dev.jasonpearson.automobile.protocol.PrototypeAppearance
import dev.jasonpearson.automobile.protocol.PrototypeAppearanceOverride
import dev.jasonpearson.automobile.protocol.PrototypeDataResolver
import dev.jasonpearson.automobile.protocol.PrototypeDegradedEffect
import dev.jasonpearson.automobile.protocol.PrototypeHiddenReason
import dev.jasonpearson.automobile.protocol.PrototypeInspectPlatformRedaction
import dev.jasonpearson.automobile.protocol.PrototypeNode
import dev.jasonpearson.automobile.protocol.PrototypePatchConflict
import dev.jasonpearson.automobile.protocol.PrototypePlatformCalls
import dev.jasonpearson.automobile.protocol.PrototypePlatformReport
import dev.jasonpearson.automobile.protocol.PrototypeSpec
import dev.jasonpearson.automobile.protocol.PrototypeSpecValidation
import dev.jasonpearson.automobile.protocol.PrototypeSpecValidator
import dev.jasonpearson.automobile.protocol.PrototypeStackSnapshot
import dev.jasonpearson.automobile.protocol.PrototypeStatusEntry
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

/** Bounded window/resource budget for concurrently shown prototypes. */
const val MAX_CONCURRENT_PROTOTYPES = 4

/** The CtrlProxy application id, named in errors that tell the host which package to grant. */
const val DEFAULT_CTRL_PROXY_PACKAGE = "dev.jasonpearson.automobile.ctrlproxy"

/** Whether our prototype window is among accessibility windows on [displayId]; null is unknown. */
fun interface PrototypeWindowOnScreen {
  fun isOnScreen(displayId: Int): Boolean?
}

/**
 * The base `prototype_result` reply and the saved-prototype replies, which default to it. Sinks
 * that predate a saved-prototype reply answer a bare success or refusal.
 */
interface PrototypeReplySink {
  suspend fun send(requestId: String?, success: Boolean, error: String?)

  suspend fun sendPinned(
    requestId: String?,
    pin: dev.jasonpearson.automobile.protocol.SavedPrototypePinInfo,
  ) = send(requestId, true, null)

  suspend fun sendSaved(
    requestId: String?,
    saved: dev.jasonpearson.automobile.protocol.SavedPrototypeInfo,
  ) = send(requestId, true, null)

  suspend fun sendSavedList(
    requestId: String?,
    entries: List<dev.jasonpearson.automobile.protocol.SavedPrototypeEntry>,
  ) = send(requestId, true, null)

  suspend fun sendRefusal(
    requestId: String?,
    code: dev.jasonpearson.automobile.protocol.SavedPrototypeErrorCode,
    error: String,
  ) = send(requestId, false, error)

  /**
   * A refused `put_prototype_asset_*` media request, with its rejection [code] (#14254). Sinks that
   * predate it answer a bare refusal.
   */
  suspend fun sendMediaRefusal(requestId: String?, code: String, error: String) =
    send(requestId, false, error)
}

/** Every reply the prototype controllers send; the rest default to the base reply. */
fun interface PrototypeResultSink : PrototypeReplySink {
  /**
   * A successful `show_prototype` that references assets the device does not have: a warning
   * carried by the same single `prototype_result`, so the host can re-upload. Sinks that predate it
   * drop the list.
   */
  suspend fun sendWithMissingAssets(
    requestId: String?,
    success: Boolean,
    error: String?,
    missingAssets: List<String>,
  ) = send(requestId, success, error)

  /**
   * A successful `show_prototype`, with the mode it resolved to (`prototype_appearance_v1`). Sinks
   * that predate it drop the appearance.
   */
  suspend fun sendShown(
    requestId: String?,
    missingAssets: List<String>,
    appearance: PrototypeAppearance,
    hiddenReason: PrototypeHiddenReason? = null,
  ) =
    if (missingAssets.isEmpty()) send(requestId, true, null)
    else sendWithMissingAssets(requestId, true, null, missingAssets)

  suspend fun sendPatched(
    requestId: String?,
    success: Boolean,
    error: String?,
    revision: Long?,
    conflict: PrototypePatchConflict?,
  ) = send(requestId, success, error)

  /** Show navigation context; the default preserves existing sink implementations. */
  suspend fun sendShownNavigation(
    requestId: String?,
    missingAssets: List<String>,
    appearance: PrototypeAppearance,
    pages: Map<String, Int>,
    stacks: Map<String, PrototypeStackSnapshot>,
    hiddenReason: PrototypeHiddenReason? = null,
  ) = sendShown(requestId, missingAssets, appearance, hiddenReason)

  /**
   * A successful show with effect fallbacks and the platform runtime snapshot. The default forwards
   * the navigation context for sinks that only consume it.
   */
  @Suppress("LongParameterList") // The complete successful show response.
  suspend fun sendShownDegraded(
    requestId: String?,
    missingAssets: List<String>,
    appearance: PrototypeAppearance,
    pages: Map<String, Int>,
    stacks: Map<String, PrototypeStackSnapshot>,
    hiddenReason: PrototypeHiddenReason?,
    degradedEffects: List<PrototypeDegradedEffect>,
    platformRuntime: PrototypePlatformReport? = null,
  ) = sendShownNavigation(requestId, missingAssets, appearance, pages, stacks, hiddenReason)

  /** The reply to `clear_prototype_storage`. Sinks that predate it answer a bare success. */
  /**
   * What a show with `window.backdrop` drew (`prototype_backdrop_v1`), called just before the show
   * reply so the sink can attach it. Sinks that predate it drop it.
   */
  fun noteShownBackdrop(requestId: String?, backdrop: String) {}

  /** The display actually selected by the show, including an in-place replay. */
  fun noteShownDisplay(requestId: String?, displayId: Int) {}

  suspend fun sendCleared(requestId: String?, cleared: Int) = send(requestId, true, null)

  suspend fun sendAdvanced(requestId: String?, fired: Int) = send(requestId, true, null)

  suspend fun sendAdvanceFailed(requestId: String?, fired: Int, error: String) =
    send(requestId, false, error)

  /** The reply to `inspect_prototypes`. Sinks that predate it answer a bare success. */
  suspend fun sendPrototypeStatus(
    requestId: String?,
    prototypes: List<PrototypeStatusEntry>,
    droppedEvents: Long,
  ) = send(requestId, true, null)
}

/**
 * Surfaces keyed by ID, serialized with host mutations. Validation/mapping happen before
 * replacement; rejected requests retain the previous spec/window. Every show carries a full spec
 * whose state is authoritative; the canonical validator supplies key rules and JSON paths. There is
 * no opacity-only wire field.
 */
class PrototypeController(
  private val host: PrototypeHost,
  private val sink: PrototypeResultSink,
  private val onDismissed: suspend () -> Unit = {},
  private val eventSink: PrototypeEventSink = PrototypeEventSink {},
  private val clock: () -> Long = System::currentTimeMillis,
  private val lifecycle: PrototypeLifecycle = PrototypeLifecycle(CoroutinePrototypeScheduler()),
  private val render: (PrototypeSpec) -> PrototypeRequest = { mapPrototypeSpec(it).request() },
  /** Decides whether a non-default display can host the prototype; the default always can. */
  private val displays: PrototypeDisplayProvider = PrototypeDisplayProvider { true },
  /**
   * Drops every uploaded asset when the last surface ends: dismissal or abandonment, unbind,
   * destroy, a dismiss-all with nothing showing, and the last client disconnecting (even with
   * nothing showing, since assets are uploaded before the prototype that uses them). Not called for
   * a show replacement or a temporary lock-screen hide.
   */
  private val clearAssets: () -> Unit = {},
  /** Whether the asset store holds [id]; `show` reports referenced ids that fail. */
  private val hasAsset: (String) -> Boolean = { true },
  /** Decoded-image cache the rendered prototype draws `image` nodes from. */
  private val images: PrototypeImageCache? = null,
  /**
   * Whether this package may add `window.layer: "app"` windows (SYSTEM_ALERT_WINDOW); a request for
   * that layer without it fails before anything is replaced, naming the appop to grant.
   */
  private val appLayerPermitted: () -> Boolean = { true },
  private val packageName: String = DEFAULT_CTRL_PROXY_PACKAGE,
  /** Events a device-persistent prototype produced while no host was connected. */
  private val offlineEvents: PrototypeOfflineEventBuffer = PrototypeOfflineEventBuffer(),
  /** Loaded custom fonts the rendered prototype draws `fontFamily: {asset}` text with. */
  private val fonts: PrototypeFontCache? = null,
  /**
   * Ties a session prototype to the app it was shown over: while another app is in front the window
   * is hidden (state kept, no `dismissed` event) and returns with the app (#10261). Separate from
   * the lock-screen block and from any capture-time hide.
   */
  private val foreground: PrototypeForegroundScope = NoPrototypeForegroundScope,
  /** The device's light or dark setting and dynamic-colour palette, read at every resolve. */
  private val deviceAppearance: PrototypeDeviceAppearance = NoPrototypeDeviceAppearance,
  private val deviceLocale: PrototypeDeviceLocale = NoPrototypeDeviceLocale,
  private val windowOnScreen: PrototypeWindowOnScreen = PrototypeWindowOnScreen { null },
  /** Whether the device can blur behind a window right now (`window.backdrop`, #15126). */
  private val backdropSupport: PrototypeBackdropSupport = PrototypeBackdropSupport { false },
  private val sdkInt: Int = android.os.Build.VERSION.SDK_INT,
  private val settle: suspend (Long) -> Unit = { delay(it) },
  /** The supplied host handles the first surface; additional surfaces need independent hosts. */
  private val hostFactory: () -> PrototypeHost = { host },
  /**
   * Keeps the values a spec's `storage` block lists across shows (#12522, `prototype_storage_v1`).
   * Null leaves `storage` inert, and the device must not advertise the capability.
   */
  private val storage: PrototypeStoragePersistence? = null,
  /** The transports behind `request` actions (#12528). */
  private val httpClients: PrototypeHttpClients = PrototypeHttpClients.Unavailable,
  /**
   * The transports behind `channels` (#14269); each shown prototype gets its own `realtime` module.
   * Null leaves `channels` without a module.
   */
  private val realtime: PrototypeRealtimeConfig? = null,
  /** Where requests wait for their response; they are cancelled when their prototype ends. */
  private val requestScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default),
  /** Device-compiled uniform declarations, checked even for hidden/styleWhen nodes. */
  private val validateShaders: (PrototypeNode) -> Unit = {},
  private val uploadAssets: PrototypeAssetSource? = null,
  private val platform: dev.jasonpearson.automobile.prototype.PrototypePlatform =
    dev.jasonpearson.automobile.prototype.PrototypePlatform.None,
  /** Explicit reset/removal may purge Activity storage without exposing it to overlay shows. */
  private val purgeSecureStorage: suspend (String) -> Int = { 0 },
  private val storageSessions: PrototypeStorageSessionRegistry =
    PrototypeStorageSessionRegistry.Shared,
) {
  // Asset cleanup must outlive service cancellation while retaining the injected worker dispatcher.
  private val assetCleanupScope = CoroutineScope(requestScope.coroutineContext + SupervisorJob())
  private val platformLimiter = PrototypeRequestLimiter(PrototypePlatformCalls.maxInFlight)

  val isShowing: Boolean
    get() = surfaces.values.any { it.host.isShowing }

  /**
   * Whether the prototype on screen is in the application-overlay layer, whose windows the system
   * reports to accessibility as `TYPE_SYSTEM` rather than as an accessibility overlay.
   */
  val isAppLayerShowing: Boolean
    get() =
      surfaces.values.any { it.host.isShowing && it.request.layer == PrototypeWindowLayer.APP }

  /**
   * Placement and opacity of the prototype currently drawn, for the hierarchy capture
   * (`prototype_window_metadata_v1`). Null when nothing is showing or the render model cannot be
   * derived, so the host falls back to bounds. A snapshot read off the controller mutex.
   */
  fun windowMetadata(surfaceId: String? = null): PrototypeWindowMetadata? {
    // Titled windows identify their surface; legacy windows use the most recently shown one.
    val surface =
      (if (surfaceId != null) surfaces[surfaceId]?.takeIf { it.host.isShowing }
      else surfaces.values.lastOrNull { it.host.isShowing })
        ?: return exitResources.metadata(surfaceId)
    val result =
      surfaceMetadata(surface.runtime, surface.request, surface.theme.value) ?: return null
    val motion = result.motion ?: PrototypeMotionState.Settled
    return result.copy(
      motion = motion.copy(active = motion.active + exitResources.count(surfaceId)),
    )
  }

  private fun surfaceMetadata(
    runtime: PrototypeRuntime,
    request: PrototypeRequest,
    shown: PrototypeShownTheme,
  ): PrototypeWindowMetadata? =
    try {
      prototypeWindowMetadata(
          runtime.renderModel(runtime.current),
          dismissBarDrawn = prototypeHostChrome(request).dismissVisible,
          palettes = listOf(prototypeShownPalette(shown)),
          appearance = shown.appearance,
        )
        .copy(
          motion = runtime.motionActivity.snapshotForCapture(),
          orientation = request.windowControls.orientation,
          statusBar = request.windowControls.statusBarSupport,
        )
    } catch (error: Exception) {
      Log.w("PrototypeController", "Prototype window metadata unavailable", error)
      null
    }

  /** True while a prototype exists but is hidden because its app left the foreground. */
  val isSuspendedByForeground: Boolean
    get() = surfaces.values.any { it.foreground.suspended }

  /**
   * Captures with the prototype hidden (#9305). Deliberately outside the controller mutex: a
   * capture must not wait behind a show, and the host serializes captures and restores on its own.
   * A suspended prototype (its app is not in front, #10261) has no window: the capture treats it as
   * not showing and never touches the host, so it cannot re-show it. The host's restore also goes
   * through isBlocked, covering a suspension or lock that lands mid-capture. Everything, from the
   * lock waits to [block], must finish within [deadlineMillis], else
   * [PrototypeCaptureTimeoutException] (the windows are restored all the same). The restores are
   * awaited after that, outside the deadline, for [restoreAwaitMillis] in total across every
   * surface, so a result that arrived in time is kept however long the restores take and the whole
   * call stays bounded by the two.
   */
  suspend fun <T> withHiddenForCapture(
    deadlineMillis: Long = ScreenshotController.CAPTURE_TIMEOUT_MS,
    restoreAwaitMillis: Long = DEFAULT_RESTORE_AWAIT_MILLIS,
    block: suspend () -> T,
  ): PrototypeHiddenCapture<T> {
    // Copy-on-write snapshots never wait behind show. Only an entirely suspended set can skip
    // the hosts: a device-persistent surface may still be visible beside a suspended session.
    val snapshot = surfaces.values.toList()
    val hosts =
      if (snapshot.isEmpty()) listOf(host)
      else snapshot.filterNot { it.foreground.suspended }.map { it.host }
    val restores = CaptureRestores(restoreAwaitMillis)
    suspend fun capture(index: Int): PrototypeHiddenCapture<T> {
      if (index == hosts.size) return PrototypeHiddenCapture(block(), true)
      val outer = hosts[index].withHiddenForCapture(restores = restores) { capture(index + 1) }
      return PrototypeHiddenCapture(
        outer.value.value,
        outer.prototypeExcluded && outer.value.prototypeExcluded,
      )
    }
    // One deadline over every host's capture-lock wait, hide, frame wait and [block], so stacked
    // surfaces share it. Cancellation unwinds each host, which queues the restore of its window.
    try {
      return withTimeoutOrNull(deadlineMillis) { capture(0) }
        ?: throw PrototypeCaptureTimeoutException(deadlineMillis)
    } finally {
      restores.await()
    }
  }

  private val mutex = Mutex()

  /** One cap on requests in flight for every surface this controller shows. */
  private val requestLimiter = PrototypeRequestLimiter()

  /**
   * [request] records what the host applied, so its backdrop is the tonal fallback after a failed
   * card blur attach; [authoredBackdrop] is the spec's own plan, requested again on a reshape.
   */
  private class Surface(
    val runtime: PrototypeRuntime,
    @Volatile var request: PrototypeRequest,
    val authoredBackdrop: PrototypeBackdropPlan?,
    val theme: MutableStateFlow<PrototypeShownTheme>,
    val appearanceOverride: PrototypeAppearanceOverride?,
    val localeOverride: String?,
    val observerSession: Int,
    val host: PrototypeHost,
    val idle: PrototypeLifecycle,
    val foreground: PrototypeForegroundScope,
    var disconnectPending: Boolean = false,
    var appearanceSyncKey: AppearanceSyncKey? = null,
  )

  // Mutations run under mutex; readers and capture use an immutable ordered snapshot.
  @Volatile private var surfaces: Map<String, Surface> = emptyMap()

  internal suspend fun <T> readClipboard(read: () -> T): T {
    val surface =
      surfaces.values.lastOrNull { it.runtime.current.active && !it.foreground.suspended }
        ?: throw SecurityException("No foreground prototype")
    return surface.host.readClipboard(read)
  }

  // Retained for existing single-surface callers/tests, now a view of the most recent surface.
  internal val activeRuntime: PrototypeRuntime?
    get() = surfaces.values.lastOrNull { it.runtime.current.active }?.runtime

  private fun surfaceOf(runtime: PrototypeRuntime): Surface? =
    surfaces[runtime.current.spec.id]?.takeIf { it.runtime === runtime }

  // Controller lifetime ledger: same-id show/dismiss/re-show and reconnect never rewind sequences.
  private val sequences = mutableMapOf<String, Long>()
  private val revisions = mutableMapOf<String, Long>()

  private fun nextRevision(id: String): Long =
    ((revisions[id] ?: 0L) + 1L).also { revisions[id] = it }

  private var destroyed = false

  private class AppearanceSyncKey(
    val snapshot: PrototypeRuntimeSnapshot,
    val dark: Boolean,
    val paletteKey: Int,
    val override: PrototypeAppearanceOverride?,
    val locales: List<String>,
  ) {
    fun matches(other: AppearanceSyncKey): Boolean =
      snapshot === other.snapshot &&
        dark == other.dark &&
        paletteKey == other.paletteKey &&
        override == other.override &&
        locales == other.locales
  }

  private fun effectiveLocales(locale: String?): List<String> =
    locale?.let { listOf(it) } ?: deviceLocale.locales.toList()

  private fun appearanceKey(runtime: PrototypeRuntime) =
    AppearanceSyncKey(
      runtime.current,
      deviceAppearance.dark,
      deviceAppearance.paletteKey,
      surfaceOf(runtime)?.appearanceOverride,
      effectiveLocales(surfaceOf(runtime)?.localeOverride),
    )

  // Match WebSocketServer.protocolJson; default-valued optional fields are omitted, not null.
  private val json = Json {
    prettyPrint = false
    ignoreUnknownKeys = true
    classDiscriminator = "type"
  }

  /**
   * Always renders the full [spec]. When [spec]'s id is the prototype on screen and [reset] is
   * false, it replaces that prototype in place: it stays on the display it was shown on
   * ([displayId] is ignored) and each pager keeps its page, matched by pager id and clamped to the
   * new page count. Each stack keeps its path with removed screen names dropped (or its start
   * screen when none remain). The new spec's state is authoritative; values the user changed are
   * not carried over. Otherwise (another id, nothing shown, or [reset]) it is a fresh show on
   * [displayId], where null means the default display, exactly as before display targeting.
   *
   * [appearance] stands in for the device's light or dark setting for this show; null follows the
   * device. It belongs to the show, so an in-place show without it follows the device again.
   * [replaceOthers] preserves the legacy replacement policy by default; false retains siblings.
   */
  suspend fun show(
    requestId: String?,
    spec: PrototypeSpec,
    displayId: Int? = null,
    reset: Boolean = false,
    appearance: PrototypeAppearanceOverride? = null,
    replaceOthers: Boolean = true,
    locale: String? = null,
  ) =
    execute(requestId) {
      val previous = surfaces[spec.id]
      require(replaceOthers || previous != null || surfaces.size < MAX_CONCURRENT_PROTOTYPES) {
        "Too many prototypes on screen (max $MAX_CONCURRENT_PROTOTYPES): " +
          surfaces.keys.joinToString(", ")
      }
      val inPlace = !reset && previous != null
      val shown =
        display(
          spec,
          replaceOthers = replaceOthers,
          preservePages = inPlace,
          displayId =
            if (inPlace) previous.request.displayId else displayId ?: Display.DEFAULT_DISPLAY,
          preferences = ShowPreferences(appearance, locale),
        )
      if (surfaceOf(shown.runtime) == null) Outcome()
      else
        Outcome(
          prototypeAssetReferences(shown.runtime.current.spec.root).filterNot(hasAsset),
          shown.theme.value.appearance,
          hiddenReason = shownHiddenReason(shown),
          pages = shown.runtime.current.pages,
          stacks = shown.runtime.current.stacks,
          backdrop = shown.host.appliedBackdrop?.wire,
          displayId = shown.request.displayId,
          platformRuntime =
            shown.runtime.platformRuntimeReport(PrototypePlatformReport.Runtime.CTRL_PROXY),
          degradedEffects =
            prototypeEffectReport(
              shown.runtime.renderModel(shown.runtime.current).root,
              shown.runtime.effectHealth,
            ),
        )
    }

  suspend fun patch(requestId: String?, id: String, baseRevision: Long?, ops: JsonArray) =
    execute(requestId, patchId = id) {
      val runtime = surfaces[id]?.runtime?.takeIf { it.current.active }
      if (runtime == null) Outcome(error = "Unknown prototype id: $id")
      else {
        when (val result = runtime.patch(baseRevision, ops, json, ::validate)) {
          is PrototypeRuntime.PatchResult.Rejected ->
            Outcome(error = result.message, revision = result.revision)
          is PrototypeRuntime.PatchResult.Conflict ->
            Outcome(
              error = "conflict: state changed after baseRevision $baseRevision",
              revision = result.revision,
              conflict = PrototypePatchConflict(result.revision, result.state),
            )
          is PrototypeRuntime.PatchResult.Applied -> {
            try {
              armIdle(runtime)
              val model = runtime.renderModel()
              syncAppearance(runtime, model)
              syncTextFieldFocus(runtime, model)
            } catch (error: CancellationException) {
              throw error
            } catch (error: Exception) {
              Log.w("PrototypeController", "Prototype interaction failed", error)
            }
            Outcome(revision = result.revision)
          }
        }
      }
    }

  suspend fun dismiss(requestId: String?, id: String?, all: Boolean?) =
    execute(requestId) {
      require(all == true || (id != null && surfaces.containsKey(id))) {
        "Unknown prototype id: $id"
      }
      val selected =
        if (all == true) surfaces.values.toList() else listOf(surfaces.getValue(checkNotNull(id)))
      if (selected.isEmpty()) {
        check(host.dismiss()) { "Prototype host failed to dismiss window" }
        releaseAssets()
      } else
        forEachSurface(selected) {
          if (it.runtime.current.active) it.runtime.dismiss(PrototypeDismissReason.AGENT)
          else retire(it, notifyDismissed = true)
        }
      Outcome()
    }

  /** What a request reports beyond success: asset ids the device lacks, and a show's appearance. */
  private data class Outcome(
    val missingAssets: List<String> = emptyList(),
    val appearance: PrototypeAppearance? = null,
    val error: String? = null,
    val revision: Long? = null,
    val conflict: PrototypePatchConflict? = null,
    val hiddenReason: PrototypeHiddenReason? = null,
    val pages: Map<String, Int>? = null,
    val stacks: Map<String, PrototypeStackSnapshot>? = null,
    val backdrop: String? = null,
    val displayId: Int = Display.DEFAULT_DISPLAY,
    val degradedEffects: List<PrototypeDegradedEffect> = emptyList(),
    val platformRuntime: PrototypePlatformReport? = null,
  )

  private fun validate(spec: JsonObject): PrototypeSpec =
    when (val validation = PrototypeSpecValidator.validate(spec.toString())) {
      is PrototypeSpecValidation.Failure ->
        error("${validation.error.path}: ${validation.error.message}")
      is PrototypeSpecValidation.Success -> validate(validation.spec)
    }

  private fun validate(spec: PrototypeSpec): PrototypeSpec {
    require(
      "secureStorage" !in spec.requires?.platform.orEmpty() ||
        PrototypeSecureStorageModule.CAPABILITY in platform.registry.capabilities,
    ) {
      "The secureStorage module requires an app-owned Activity host"
    }
    require(
      "permissions" !in spec.requires?.platform.orEmpty() ||
        PrototypePermissionsModule.CAPABILITY in platform.registry.capabilities,
    ) {
      "The permissions module requires a foreground ComponentActivity host"
    }
    require(
      "biometric" !in spec.requires?.platform.orEmpty() ||
        PrototypeBiometricModule.CAPABILITY in platform.registry.capabilities,
    ) {
      "The biometric module requires a foreground Activity host"
    }
    guardPrototypeTree(spec.root)
    requireResolvedPrototypeAnchors(spec.root)
    val validated =
      when (val validation = PrototypeSpecValidator.validate(json.encodeToString(spec))) {
        is PrototypeSpecValidation.Failure ->
          error("${validation.error.path}: ${validation.error.message}")
        is PrototypeSpecValidation.Success -> validation.spec
      }
    val resolved = PrototypeDataResolver.resolve(validated)
    guardPrototypeTree(resolved.root)
    validateShaders(resolved.root)
    if (resolved.root !== validated.root) requireResolvedPrototypeAnchors(resolved.root)
    return validated
  }

  /** Whether a spec with stored values applied still passes the same validation as a shown one. */
  private fun restoredSpecFits(restored: PrototypeSpec): Boolean =
    try {
      validate(restored)
      true
    } catch (error: IllegalArgumentException) {
      Log.w("PrototypeController", "Restored prototype values rejected: ${error.message}")
      false
    } catch (error: IllegalStateException) {
      Log.w("PrototypeController", "Restored prototype values rejected: ${error.message}")
      false
    }

  /** Snapshot decision, like windowMetadata: no controller mutex is acquired. */
  fun hiddenReason(displayId: Int, ownWindowCaptured: Boolean?): PrototypeHiddenReason? =
    surfaces.values
      .lastOrNull {
        it.runtime.current.active &&
          !it.foreground.suspended &&
          (lifecycle.isBlocked() || it.request.displayId == displayId)
      }
      ?.let { hiddenReason(it, ownWindowCaptured) }

  private fun hiddenReason(
    surface: Surface,
    ownWindowCaptured: Boolean?,
  ): PrototypeHiddenReason? =
    when {
      !surface.runtime.current.active || surface.foreground.suspended -> null
      lifecycle.isBlocked() -> PrototypeHiddenReason.DEVICE_BLOCKED
      surface.host.isHiddenForCapture -> null
      surface.host.isShowing &&
        surface.request.layer == PrototypeWindowLayer.APP &&
        ownWindowCaptured == false -> PrototypeHiddenReason.APP_LAYER_WINDOW_HIDDEN
      else -> null
    }

  private suspend fun shownHiddenReason(surface: Surface): PrototypeHiddenReason? {
    hiddenReason(surface, null)?.let {
      return it
    }
    if (
      !surface.host.isShowing ||
        surface.request.layer != PrototypeWindowLayer.APP ||
        surface.foreground.suspended ||
        surface.host.isHiddenForCapture
    )
      return null
    repeat(5) { probe ->
      val captured = windowOnScreen.isOnScreen(surface.request.displayId)
      if (captured != false) return hiddenReason(surface, captured)
      if (probe < 4) settle(100L)
    }
    return hiddenReason(surface, false)
  }

  /** The default display is always present; any other must be connected, or nothing is replaced. */
  private fun requireDisplayAvailable(displayId: Int) {
    displays.unsupportedReason(displayId)?.let { throw IllegalArgumentException(it) }
    require(displayId == Display.DEFAULT_DISPLAY || displays.isAvailable(displayId)) {
      "Unknown or disconnected display: $displayId"
    }
  }

  /** What a show asks of presentation beyond the spec: an appearance pin and a locale override. */
  private class ShowPreferences(
    val appearance: PrototypeAppearanceOverride? = null,
    val locale: String? = null,
  )

  private suspend fun display(
    spec: PrototypeSpec,
    replaceOthers: Boolean,
    preservePages: Boolean = false,
    displayId: Int = Display.DEFAULT_DISPLAY,
    preferences: ShowPreferences = ShowPreferences(),
  ): Surface {
    val appearance = preferences.appearance
    val locale = preferences.locale
    val authored = validate(spec)
    // A same-id show reads the document the shown prototype is about to have written.
    surfaces[spec.id]?.runtime?.flushStorage()
    // A flush the disk refused leaves values the old session still owes; they carry over.
    val unsaved = surfaces[spec.id]?.runtime?.storage?.unsavedValues()
    val opened =
      storage?.prepare(authored, unsaved, ::restoredSpecFits)
        ?: PrototypeStorageOpen(authored, null)
    val validated = opened.spec
    val request =
      render(validated)
        .copy(
          displayId = displayId,
          chrome = prototypeWindowChrome(validated),
          windowControls = validated.window.controls(),
          transition = validated.window.transition ?: "auto",
          motion = validated.motion,
          surfaceId = validated.id,
          backdrop =
            validated.window.backdrop?.let {
              PrototypeBackdrops.plan(it, sdkInt, backdropSupport.blurEnabled())
            },
        )
    requireDisplayAvailable(displayId)
    requireLayerPermitted(request.layer)
    val previous = surfaces[spec.id]
    val reused = previous ?: if (replaceOthers) surfaces.values.lastOrNull() else null
    val surfaceHost =
      reused?.host ?: if (surfaces.values.none { it.host === host }) host else hostFactory()
    require(reused != null || surfaces.values.none { it.host === surfaceHost }) {
      "Prototype host factory must create an independent host"
    }
    val scope = reused?.foreground ?: if (surfaceHost === host) foreground else foreground.fork()
    val idle = reused?.idle ?: lifecycle.fork()
    val observerSession = lifecycle.observerSession()
    var animateDismiss = true
    lateinit var runtime: PrototypeRuntime
    runtime =
      PrototypeRuntime(
        validated,
        if (isDevicePersistent(validated)) offlineAwareSink else eventSink,
        clock,
        nextSequence = {
          val next = (sequences[validated.id] ?: 0L) + 1
          sequences[validated.id] = next
          next
        },
        beforeDismiss = {
          animateDismiss = it == PrototypeDismissReason.USER || it == PrototypeDismissReason.AGENT
        },
        requestDismiss = { removeSurface(runtime, animateDismiss) },
        requestHideKeyboard = { surfaceHost.hideKeyboard() },
        previousPages =
          if (preservePages) previous?.runtime?.current?.pages.orEmpty() else emptyMap(),
        initialRevision = nextRevision(validated.id),
        nextRevision = { nextRevision(validated.id) },
        previousStacks =
          if (preservePages) previous?.runtime?.current?.stacks.orEmpty() else emptyMap(),
        storage = opened.session,
        httpClients = httpClients,
        realtime = realtime,
        uploadAssets = uploadAssets,
        platform = platform,
        platformLimiter = platformLimiter,
        requestScope = requestScope,
        // A response lands between interactions, never in the middle of one.
        exclusively = { block -> settleRequest(runtime, block) },
        requestLimiter = requestLimiter,
        initialPlatformState = surfaceHost.initialDeviceState(request),
        shaderSession =
          if (preservePages) previous?.runtime?.shaderSession ?: PrototypeShaderSession()
          else PrototypeShaderSession(),
      )
    runtime.updateLocales(effectiveLocales(locale))
    val mappedSpec = runtime.renderModel()
    val theme = MutableStateFlow(shownTheme(mappedSpec, appearance))
    val interactive =
      request.copy(
        hasTextField = mappedSpec.hasTextField,
        hasStackBack = runtime.hasPoppableStack(mappedSpec),
        // Each window keeps its own focus flags; cross-window focus coordination is a follow-up.
        isSuspended = { scope.suspended },
        bringToFront = reused != null && request.transition != "none" && request.motion != "none",
        theme = theme,
        backdropShape =
          if (request.backdrop != null && request.placement is PrototypePlacement.Floating)
            prototypeRootBackdropShape(mappedSpec)
          else request.backdropShape,
        motionActivity = runtime.motionActivity,
        exitResources = exitResources,
        exitMetadata = { surfaceMetadata(runtime, request, theme.value) },
        onHostDismiss = { interact(runtime, PrototypeInteraction.HostDismiss) },
        onHostBack = { interact(runtime, PrototypeInteraction.Back) },
        content = {
          PrototypeRuntimeContent(runtime, images, fonts) { interaction ->
            interact(runtime, interaction)
          }
        },
      )
    // A device-persistent prototype is a standalone mock with no app to follow.
    val scopeBefore = scope.capture()
    if (isDevicePersistent(validated)) scope.release() else scope.anchor()
    val blocked = lifecycle.isBlocked() || scope.suspended
    // A rejected or throwing host leaves the previous window up, so it keeps its own scoping.
    try {
      check(
        if (blocked) surfaceHost.dismiss()
        else if (reused != null) surfaceHost.replace(interactive)
        else surfaceHost.show(interactive),
      ) {
        "Prototype host failed to render window"
      }
    } catch (error: Throwable) {
      scope.restore(scopeBefore)
      throw error
    }
    // The accepted window is the first point the stored document may change.
    opened.commit()
    // Its unsaved values live on in the new session; it must not write them again behind it.
    if (previous != null) previous.runtime.storage?.invalidate()
    // Render acceptance precedes replacing records. Refused renders keep all old timers/runtime.
    val retiring = if (replaceOthers) surfaces.values.filter { it !== reused } else emptyList()
    reused?.runtime?.flushStorage()
    // A same-id show without a reset keeps its requests in flight; a reset or another id cancels.
    if (preservePages && reused === previous) reused?.runtime?.handOverRequests(runtime)
    reused?.runtime?.cancelPlatformCalls()
    reused?.runtime?.close()
    idle.cancel()
    val retainedRequest =
      (if (interactive.bringToFront) interactive.copy(bringToFront = false) else interactive)
        .withAppliedBackdrop(surfaceHost)
    val surface =
      Surface(
        runtime,
        retainedRequest,
        interactive.backdrop,
        theme,
        appearance,
        locale,
        observerSession,
        surfaceHost,
        idle,
        scope,
        appearanceSyncKey =
          AppearanceSyncKey(
            runtime.current,
            theme.value.appearance.deviceDark,
            theme.value.paletteKey,
            appearance,
            effectiveLocales(locale),
          ),
      )
    surfaces =
      LinkedHashMap(surfaces).apply {
        reused?.let { remove(it.runtime.current.spec.id) }
        remove(validated.id)
        put(validated.id, surface)
      }
    if (blocked) runtime.pauseTimers()
    runtime.startPlatformModules()
    armIdle(runtime)
    runtime.shown(preservingState = preservePages)
    syncAfterChange(runtime)
    // The accepted show succeeds even if a sibling host cannot detach. Its closed runtime stays
    // addressable only for host cleanup retries, never as a live inspected surface.
    forEachSurface(retiring) { retire(it) }
    if (blocked && !isShowing) notifyDetached()
    // A queued show can run after the session's last client has left.
    if (lifecycle.clientCount() == 0 && !runtime.persistent) dismissForDisconnect(runtime)
    return surface
  }

  /** Replacement closes silently, just as the former single runtime did. */
  private suspend fun retire(surface: Surface, notifyDismissed: Boolean = false) {
    surface.runtime.flushStorage()
    surface.runtime.cancelPlatformCalls()
    surface.runtime.close()
    surface.idle.cancel()
    surface.foreground.release()
    val wasShowing = isShowing
    try {
      check(surface.host.dismiss()) { "Prototype host failed to dismiss window" }
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      Log.w("PrototypeController", "Retired prototype host teardown failed", error)
    }
    if (!surface.host.isShowing) surfaces = surfaces.filterValues { it !== surface }
    if (notifyDismissed && wasShowing && !isShowing) notifyDetached()
    if (surfaces.isEmpty()) releaseAssets()
  }

  private val exitResources = PrototypeExitResources()

  private val PrototypeRuntime.persistent: Boolean
    get() = isDevicePersistent(current.spec)

  private fun shownTheme(
    model: PrototypeRenderModel,
    override: PrototypeAppearanceOverride?,
    dark: Boolean = deviceAppearance.dark,
    paletteKey: Int = deviceAppearance.paletteKey,
  ): PrototypeShownTheme =
    PrototypeShownTheme(
      model.root,
      model.theme,
      prototypeResolveAppearance(model.root, model.theme, dark, override),
      paletteKey,
    )

  /**
   * Resolves the active show's theme again from [model], the live tree: after an interaction (a
   * pager page or a `styleWhen` state can change the background the mode is inferred from) and
   * after a configuration change (the device setting or its palette). The one flow feeds host
   * chrome and content, so both re-theme together, with authored state, pager pages and text fields
   * untouched. A changed mode sends exactly one `appearance_changed` event; an unchanged one sends
   * nothing. Runs under [mutex].
   */
  private suspend fun syncAppearance(
    runtime: PrototypeRuntime,
    model: PrototypeRenderModel,
    key: AppearanceSyncKey = appearanceKey(runtime),
  ) {
    val surface = surfaceOf(runtime) ?: return
    val theme = surface.theme
    surface.appearanceSyncKey = null
    val previous = theme.value
    val next = shownTheme(model, key.override, key.dark, key.paletteKey)
    if (next != previous) {
      theme.value = next
      if (next.appearance.mode != previous.appearance.mode)
        runtime.appearanceChanged(next.appearance)
    }
    // Record only after both resolution and any event delivery succeeded.
    surface.appearanceSyncKey = key
  }

  /**
   * A device-persistent prototype keeps emitting with no host attached. Those events wait in
   * [offlineEvents] and go out, oldest first, ahead of the next live event. Runs under [mutex].
   */
  private val offlineAwareSink = PrototypeEventSink { event ->
    // A live event never overtakes an older held one: the host ignores lower sequences.
    if (lifecycle.clientCount() == 0 || !replayOfflineEvents()) offlineEvents.add(event)
    else eventSink.send(event)
  }

  /**
   * Delivers what was buffered while no host was connected. An event leaves the buffer only once it
   * is handed to the sink: when delivery fails, or the host goes away mid-replay, that event and
   * the rest are put back for the next connect or inspect. Returns whether everything went out.
   */
  private suspend fun replayOfflineEvents(): Boolean {
    val pending = offlineEvents.drain()
    for ((index, event) in pending.withIndex()) {
      if (lifecycle.clientCount() == 0) {
        offlineEvents.restore(pending.subList(index, pending.size))
        return false
      }
      try {
        eventSink.send(event)
      } catch (error: CancellationException) {
        offlineEvents.restore(pending.subList(index, pending.size))
        throw error
      } catch (error: Exception) {
        Log.w("PrototypeController", "Buffered prototype event delivery failed", error)
        offlineEvents.restore(pending.subList(index, pending.size))
        return false
      }
    }
    return true
  }

  private fun requireLayerPermitted(layer: PrototypeWindowLayer) =
    require(layer != PrototypeWindowLayer.APP || appLayerPermitted()) {
      "window.layer: app needs Android 8.0+ and SYSTEM_ALERT_WINDOW for $packageName, which is " +
        "not granted. Grant it with `adb shell appops set $packageName SYSTEM_ALERT_WINDOW " +
        "allow`, or omit window.layer to use the system layer."
    }

  /** Shared by dismiss_prototype and this runtime's own dismiss action, under mutex. */
  private suspend fun removeSurface(runtime: PrototypeRuntime, animate: Boolean = true): Boolean {
    val surface = surfaceOf(runtime) ?: return true
    val wasShowing = isShowing
    if (!(if (animate) surface.host.dismiss() else surface.host.dismissImmediately())) return false
    surfaces = surfaces.filterValues { it !== surface }
    surface.foreground.release()
    surface.idle.cancel()
    if (wasShowing && !isShowing) notifyDetached()
    if (surfaces.isEmpty()) releaseAssets()
    return true
  }

  private suspend fun notifyDetached() {
    try {
      onDismissed()
    } catch (error: Exception) {
      // Removal succeeded; ancillary highlight cleanup must not suppress a terminal prototype
      // event.
      Log.w("PrototypeController", "Prototype highlight cleanup failed", error)
    }
  }

  /** Asset cleanup is ancillary: it must never suppress a dismissal, event or lifecycle step. */
  private fun releaseAssets() {
    exitResources.whenIdle {
      // Cleanup survives service cancellation, on the same worker dispatcher as requests.
      assetCleanupScope.launch {
        mutex.withLock {
          if (surfaces.isEmpty()) {
            try {
              clearAssets()
            } catch (error: Exception) {
              Log.w("PrototypeController", "Prototype asset cleanup failed", error)
            }
          }
        }
      }
    }
  }

  internal suspend fun interact(runtime: PrototypeRuntime, interaction: PrototypeInteraction) =
    mutex.withLock {
      if (destroyed || !runtime.current.active || surfaceOf(runtime) == null) return@withLock
      PrototypeTrace.asyncSection(PrototypeTrace.INTERACT) {
        try {
          if (interaction.countsAsUserActivity(runtime.current.pages)) armIdle(runtime)
          runtime.handle(interaction)
          syncAfterChange(runtime)
        } catch (error: CancellationException) {
          throw error
        } catch (error: Exception) {
          Log.w("PrototypeController", "Prototype interaction failed", error)
        }
      }
    }

  /** Re-resolves the appearance and the focused field after the runtime changed the spec. */
  private suspend fun syncAfterChange(runtime: PrototypeRuntime) {
    if (surfaceOf(runtime) == null || !runtime.current.active) return
    val model = runtime.renderModel()
    PrototypeTrace.asyncSection(PrototypeTrace.SYNC_APPEARANCE) {
      syncAppearance(runtime, model)
      syncTextFieldFocus(runtime, model)
      syncBackdropShape(runtime, model)
    }
  }

  /**
   * A runtime change can reshape a floating root (an 18dp radius patched to 0), so its card blur
   * window or tonal fallback must clip to the new shape. The window is replaced only when the shape
   * changed, requesting the authored backdrop again so a card blur that fell back is retried once
   * per reshape; the stored request then records the backdrop the host applied. A failed replace
   * keeps the old request and is retried on the next change.
   */
  private suspend fun syncBackdropShape(runtime: PrototypeRuntime, model: PrototypeRenderModel) {
    val surface = surfaceOf(runtime) ?: return
    val request = surface.request
    if (request.backdrop == null || request.placement !is PrototypePlacement.Floating) return
    val shape = prototypeRootBackdropShape(model)
    if (shape == request.backdropShape) return
    val updated = request.copy(backdrop = surface.authoredBackdrop, backdropShape = shape)
    val host = surface.host
    val applied =
      !host.isShowing ||
        try {
          host.replace(updated.copy(animateEnter = false))
        } catch (error: CancellationException) {
          throw error
        } catch (error: Exception) {
          Log.w("PrototypeController", "Prototype host failed to reshape its backdrop", error)
          false
        }
    if (applied) surface.request = updated.withAppliedBackdrop(host)
    else Log.w("PrototypeController", "Prototype host failed to reshape its backdrop")
  }

  /** A card blur attach can fall back to the tonal backdrop; record the mode the host drew. */
  private fun PrototypeRequest.withAppliedBackdrop(host: PrototypeHost): PrototypeRequest {
    val plan = backdrop ?: return this
    val mode = host.appliedBackdrop?.takeIf { host.isShowing } ?: return this
    return if (plan.mode == mode) this else copy(backdrop = plan.copy(mode = mode))
  }

  /**
   * A request's response, applied under the same lock as a tap and followed by the same appearance
   * and focus sync, because its writes and follow-up actions change the spec like one.
   */
  private suspend fun settleRequest(runtime: PrototypeRuntime, apply: suspend () -> Unit) =
    mutex.withLock {
      if (destroyed || !runtime.current.active || surfaceOf(runtime) == null) return@withLock
      try {
        apply()
        syncAfterChange(runtime)
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        Log.w("PrototypeController", "Prototype request completion failed", error)
      }
    }

  /** [action]'s missing asset ids are reported as a warning, never as a failure. */
  private suspend fun execute(
    requestId: String?,
    patchId: String? = null,
    action: suspend () -> Outcome,
  ) = mutex.withLock {
    var outcome = Outcome()
    var renderFailure: PrototypeRenderFailedException? = null
    val error =
      try {
        check(!destroyed) { "Prototype host destroyed" }
        outcome = action()
        outcome.error
      } catch (error: CancellationException) {
        throw error
      } catch (error: PrototypeRenderFailedException) {
        renderFailure = error
        Log.w("PrototypeController", "Prototype first render failed", error)
        error.reason
      } catch (error: Exception) {
        Log.w("PrototypeController", "Prototype request failed", error)
        error.message ?: "Prototype request failed (${error.javaClass.simpleName})"
      }
    val missing = outcome.missingAssets
    val appearance = outcome.appearance
    if (renderFailure != null) {
      sink.sendRefusal(
        requestId,
        dev.jasonpearson.automobile.protocol.SavedPrototypeErrorCode.RENDER_FAILED,
        renderFailure.reason,
      )
    } else if (patchId != null) {
      val revision =
        outcome.revision ?: surfaces[patchId]?.runtime?.current?.takeIf { it.active }?.revision
      sink.sendPatched(requestId, error == null, error, revision, outcome.conflict)
    } else if (error == null && appearance != null) {
      sink.noteShownDisplay(requestId, outcome.displayId)
      outcome.backdrop?.let { sink.noteShownBackdrop(requestId, it) }
      sendShown(requestId, outcome, missing, appearance)
    } else if (missing.isEmpty()) sink.send(requestId, error == null, error)
    else sink.sendWithMissingAssets(requestId, error == null, error, missing)
  }

  private suspend fun sendShown(
    requestId: String?,
    outcome: Outcome,
    missing: List<String>,
    appearance: PrototypeAppearance,
  ) {
    sink.sendShownDegraded(
      requestId,
      missing,
      appearance,
      outcome.pages.orEmpty(),
      outcome.stacks.orEmpty(),
      outcome.hiddenReason,
      outcome.degradedEffects,
      outcome.platformRuntime,
    )
  }

  private fun armIdle(
    runtime: PrototypeRuntime,
    delayMillis: Long = lifecycle.ttlMillis,
    retriesLeft: Int = PROTOTYPE_DISMISS_MAX_RETRIES,
  ) {
    val surface = surfaceOf(runtime) ?: return
    val idle = surface.idle
    // A device-persistent prototype is a standalone mock with nobody to re-show it: never idle out.
    if (!runtime.current.active || runtime.persistent) {
      idle.cancel()
      return
    }
    idle.arm(delayMillis) { token ->
      signal {
        if (surfaceOf(runtime) === surface && idle.isCurrent(token)) {
          try {
            runtime.dismiss(PrototypeDismissReason.TTL)
          } catch (error: CancellationException) {
            throw error
          } catch (error: Exception) {
            // The one-shot expiry is spent; re-arm (bounded) so a failed removal is not final.
            if (retriesLeft > 0 && surfaceOf(runtime) === surface)
              armIdle(runtime, PROTOTYPE_DISMISS_RETRY_MILLIS, retriesLeft - 1)
            throw error
          }
        }
      }
    }
  }

  /** Ends [runtime] for a gone session; a failed removal is logged and retried by [signal]. */
  private suspend fun dismissForDisconnect(runtime: PrototypeRuntime) {
    try {
      runtime.dismiss(PrototypeDismissReason.DISCONNECT)
      surfaceOf(runtime)?.disconnectPending = false
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      surfaceOf(runtime)?.disconnectPending = true
      Log.w("PrototypeController", "Prototype disconnect dismissal failed", error)
    }
  }

  /**
   * Answers `inspect_prototypes`: delivers any buffered events first, then reports every prototype
   * the device is showing, so a host that lost its status (a released session, a new daemon) can
   * adopt it again. The wire order is the events, then the single `prototype_result`. Each entry's
   * `/platform` goes through [PrototypeInspectPlatformRedaction]: no coordinates unless
   * [includeLocation] (#16463).
   */
  suspend fun inspect(requestId: String?, includeLocation: Boolean = false) = mutex.withLock {
    try {
      check(!destroyed) { "Prototype host destroyed" }
      // Reporting lastSequence while events are still held would make the host skip them as
      // duplicates on the next inspect, so an incomplete replay fails this inspect instead.
      check(replayOfflineEvents()) {
        "Buffered prototype events could not be delivered; the device kept them, retry inspect"
      }
      val prototypes =
        surfaces.values.filter { it.runtime.current.active }.map { statusOf(it, includeLocation) }
      sink.sendPrototypeStatus(requestId, prototypes, offlineEvents.dropped)
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      Log.w("PrototypeController", "Prototype inspect failed", error)
      sink.send(requestId, false, error.message ?: "Prototype inspect failed")
    }
  }

  /**
   * Answers `clear_prototype_storage`: wipes the values stored for [id], from the shown prototype's
   * session when there is one (which also forgets its pending write) and from disk otherwise. The
   * prototype on screen is unchanged; the next show of the id starts from the spec's values.
   */
  suspend fun clearStorage(requestId: String?, id: String) = mutex.withLock {
    try {
      check(!destroyed) { "Prototype host destroyed" }
      val cleared = clearStoredValues(id)
      sink.sendCleared(requestId, cleared)
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      Log.w("PrototypeController", "Prototype storage clear failed", error)
      sink.send(requestId, false, error.message ?: "Prototype storage clear failed")
    }
  }

  suspend fun queueCallOutcome(
    requestId: String?,
    id: String,
    call: String,
    outcome: JsonObject,
  ) = mutex.withLock {
    try {
      check(!destroyed) { "Prototype host destroyed" }
      val runtime = surfaces[id]?.runtime ?: error("Unknown or inactive prototype id: $id")
      runtime.queueCallOutcome(call, outcome)
      sink.send(requestId, true, null)
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      Log.w("PrototypeController", "Could not queue platform call outcome", error)
      sink.send(requestId, false, error.message ?: "Could not queue platform call outcome")
    }
  }

  suspend fun simulatePlatformEvent(
    requestId: String?,
    id: String,
    event: String,
    data: JsonObject,
  ) = mutex.withLock {
    try {
      check(!destroyed) { "Prototype host destroyed" }
      val runtime = surfaces[id]?.runtime ?: error("Unknown prototype: $id")
      val supported = runtime.simulatePlatformEvent(event, data)
      if (supported) syncAfterChange(runtime)
      sink.send(
        requestId,
        supported,
        if (supported) null else "unsupported: module does not support simulation of $event",
      )
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      Log.w("PrototypeController", "Prototype platform simulation failed", error)
      sink.send(requestId, false, error.message ?: "Prototype platform simulation failed")
    }
  }

  suspend fun advanceClock(requestId: String?, id: String, advanceTimeMs: Int) = mutex.withLock {
    try {
      check(!destroyed) { "Prototype host destroyed" }
      val runtime = surfaces[id]?.runtime ?: error("Unknown prototype: $id")
      val fired = runtime.advanceClock(advanceTimeMs)
      syncAfterChange(runtime)
      sink.sendAdvanced(requestId, fired)
    } catch (error: CancellationException) {
      throw error
    } catch (error: PrototypeTimerAdvanceLimitException) {
      Log.w("PrototypeController", "Prototype clock advance reached fire limit", error)
      surfaces[id]?.runtime?.let { syncAfterChange(it) }
      sink.sendAdvanceFailed(requestId, error.fired, checkNotNull(error.message))
    } catch (error: Exception) {
      Log.w("PrototypeController", "Prototype clock advance failed", error)
      sink.send(requestId, false, error.message ?: "Prototype clock advance failed")
    }
  }

  /**
   * The stored keys removed for [id]; callers hold no controller state of their own. With
   * [keepSessionValues] (a saved-prototype delete that has yet to remove its entry) open sessions
   * keep what they hold, so the caller's resume can write it back if the entry delete fails.
   */
  suspend fun clearStoredValues(id: String, keepSessionValues: Boolean = false): Int {
    val held = storageSessions.quiesce(id)
    val removed =
      try {
        held.awaitWrites()
        val secureRemoved = purgeSecureStorage(id)
        val live = surfaces[id]?.runtime?.storage
        secureRemoved + (live?.clear() ?: storage?.clear(id) ?: 0)
      } catch (error: Throwable) {
        held.resume()
        throw error
      }
    if (keepSessionValues) held.releaseKeepingValues() else held.reset()
    return removed
  }

  private suspend fun statusOf(surface: Surface, includeLocation: Boolean): PrototypeStatusEntry {
    val runtime = surface.runtime
    val id = runtime.current.spec.id
    return PrototypeStatusEntry(
      images = runtime.remoteImageActivity.counts(),
      id = id,
      persistent = runtime.persistent,
      state = runtime.publicState,
      data = runtime.current.spec.data,
      pages = runtime.current.pages.toMap(),
      stacks = runtime.current.stacks.toMap(),
      lastSequence = sequences[id] ?: 0L,
      suspended = surface.foreground.suspended,
      hiddenReason = shownHiddenReason(surface),
      appearance = surface.theme.value.appearance,
      storage = runtime.storage?.report(),
      timers = runtime.timerReports(),
      shaderFailures = runtime.shaderSession.failures(),
      degradedEffects =
        prototypeEffectReport(runtime.renderModel(runtime.current).root, runtime.effectHealth),
      feedbackLog = runtime.feedbackLog.snapshot(),
      platformRuntime = runtime.platformRuntimeReport(PrototypePlatformReport.Runtime.CTRL_PROXY),
      orientation = surface.request.windowControls.orientation,
      statusBar = surface.request.windowControls.statusBarSupport,
      platform =
        PrototypeInspectPlatformRedaction.redact(runtime.current.platformState, includeLocation),
    )
  }

  /**
   * A host connected: hand it the events a device-persistent prototype buffered while it was away.
   */
  suspend fun onClientConnected() =
    signal(retryDisconnect = false) {
      replayOfflineEvents()
    }

  /** Local override until a daemon/tool TTL field exists; no new protocol field is invented. */
  suspend fun setIdleTtlMillis(millis: Long) = mutex.withLock {
    lifecycle.ttlMillis = millis
    forEachSurface(surfaces.values.toList()) {
      it.idle.ttlMillis = millis
      armIdle(it.runtime)
    }
  }

  suspend fun onClientCountChanged(count: Int, observerSession: Int? = null) =
    signal(retryDisconnect = false) {
      require(count >= 0) { "Client count must be nonnegative" }
      forEachSurface(surfaces.values.toList()) { surface ->
        if (
          !surface.runtime.persistent &&
            count == 0 &&
            (observerSession == null || observerSession == surface.observerSession)
        )
          dismissForDisconnect(surface.runtime)
      }
      // Persistent surfaces and remaining observers keep their shared assets.
      if (
        count == 0 &&
          surfaces.isEmpty() &&
          (observerSession == null || observerSession == lifecycle.observerSession())
      )
        releaseAssets()
    }

  /**
   * Rotation/density changes keep the same runtime and Compose tree; hiding retains authored state.
   * The prototype's own display going away dismisses it even when the caller does not know that. A
   * night-mode or palette change re-themes the same tree, hidden or not (#11221).
   */
  suspend fun onConfigurationChanged(displayAvailable: Boolean = true) = signal {
    forEachSurface(surfaces.values.toList()) { surface ->
      resyncAppearance(surface.runtime)
      applyWindowDecision(surface.runtime, displayAvailable && ownDisplayAvailable(surface))
    }
  }

  /** A failed re-theme keeps the mode already drawn and must not skip the window decision. */
  private suspend fun resyncAppearance(runtime: PrototypeRuntime) {
    try {
      val key = appearanceKey(runtime)
      if (surfaceOf(runtime)?.appearanceSyncKey?.matches(key) == true) return
      runtime.updateLocales(key.locales)
      syncAppearance(runtime, runtime.renderModel(), appearanceKey(runtime))
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      Log.w("PrototypeController", "Prototype appearance update failed", error)
    }
  }

  /**
   * A display callback. Only the prototype's own display matters: its removal dismisses with
   * `teardown` rather than moving the content to another display, and a change relayouts. Other
   * displays' transitions are not this prototype's business.
   */
  suspend fun onDisplayTransition(displayId: Int, removed: Boolean) = signal {
    forEachSurface(surfaces.values.filter { it.request.displayId == displayId }) { surface ->
      applyWindowDecision(surface.runtime, !removed && ownDisplayAvailable(surface))
    }
  }

  private fun ownDisplayAvailable(surface: Surface): Boolean =
    surface.request.displayId == Display.DEFAULT_DISPLAY ||
      displays.isAvailable(surface.request.displayId)

  private suspend fun applyWindowDecision(runtime: PrototypeRuntime, displayAvailable: Boolean) {
    if (!runtime.current.active) return
    val surface = surfaceOf(runtime) ?: return
    when (
      prototypeWindowDecision(
        displayAvailable,
        lifecycle.isBlocked() || surface.foreground.suspended,
      )
    ) {
      PrototypeWindowDecision.DISMISS -> runtime.dismiss(PrototypeDismissReason.TEARDOWN)
      PrototypeWindowDecision.HIDE -> {
        val wasShowing = isShowing
        check(surface.host.dismiss()) { "Prototype host failed to hide window" }
        runtime.pauseTimers()
        if (wasShowing && !isShowing) notifyDetached()
      }
      PrototypeWindowDecision.RELAYOUT -> relayoutOrRestore(runtime)
    }
  }

  /**
   * A window the platform reports detached is cleared by the host, so a failed relayout with
   * nothing showing means the prototype vanished underneath us: re-show the authored request. If
   * the window cannot come back the runtime ends once, as teardown, instead of lingering
   * windowless.
   */
  private suspend fun relayoutOrRestore(runtime: PrototypeRuntime) {
    val surface = surfaceOf(runtime) ?: return
    val host = surface.host
    val request = surface.request
    if (host.isShowing) {
      if (host.relayout()) {
        if (host.isShowing) runtime.resumeTimers()
        if (!host.isShowing && !isShowing) notifyDetached()
        return
      }
      // Still attached: a retryable platform failure, so keep the window and runtime as they are.
      check(!host.isShowing) { "Prototype host failed to re-layout window" }
    }
    if (restoreWindow(surface.host, request)) {
      runtime.resumeTimers()
      return
    }
    if (lifecycle.isBlocked() || surface.foreground.suspended) {
      runtime.pauseTimers()
      if (!isShowing) notifyDetached()
    } else abandon(runtime)
  }

  /**
   * A display can still be listed yet unable to take a window (its window context fails), which
   * makes the host throw instead of returning false. That is the same "cannot come back" outcome:
   * report it as false so the caller abandons rather than leaving the runtime windowless.
   */
  private suspend fun restoreWindow(host: PrototypeHost, request: PrototypeRequest): Boolean =
    try {
      host.show(request.copy(animateEnter = false))
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      Log.w("PrototypeController", "Prototype window could not be restored", error)
      false
    }

  /**
   * A visible text field in the CURRENT tree may hold input focus, so a page swipe, tab change or
   * sheet open/close can flip it. Stack navigation also takes focus while a visible eligible stack
   * can pop; otherwise Back and key input to the app behind would be swallowed. A failed flip keeps
   * the old request and is retried on the next change.
   */
  private suspend fun syncTextFieldFocus(runtime: PrototypeRuntime, model: PrototypeRenderModel) {
    val surface = surfaceOf(runtime) ?: return
    val host = surface.host
    val request = surface.request
    val stackBack = runtime.hasPoppableStack(model)
    var updated = request
    if (stackBack != request.hasStackBack) {
      if (host.setStackBackEnabled(stackBack) || !host.isShowing) {
        updated = request.copy(hasStackBack = stackBack)
        surface.request = updated
      } else Log.w("PrototypeController", "Prototype host failed to update stack Back focusability")
    }
    val visible = model.hasTextField
    if (visible == updated.hasTextField) return
    // A window cleared as detached is restored from the surface request, so record the change for
    // it.
    if (host.setTextFieldVisible(visible) || !host.isShowing)
      surface.request = updated.copy(hasTextField = visible)
    else Log.w("PrototypeController", "Prototype host failed to update window focusability")
  }

  /** Terminal teardown for a window that cannot be shown again: exactly one `dismissed` event. */
  private suspend fun abandon(runtime: PrototypeRuntime) {
    val surface = surfaceOf(runtime) ?: return
    surfaces = surfaces.filterValues { it !== surface }
    surface.foreground.release()
    surface.idle.cancel()
    if (surfaces.isEmpty()) {
      notifyDetached()
      releaseAssets()
    }
    runtime.finishDismissal(PrototypeDismissReason.TEARDOWN)
  }

  /**
   * Service unbind: ends the active prototype as teardown but keeps the controller reusable,
   * because Android can rebind the same service instance before onDestroy. Failed removal stays
   * retryable.
   */
  suspend fun dismissForUnbind() = signal {
    exitResources.drain()
    if (surfaces.isEmpty()) {
      check(host.dismissImmediately()) { "Prototype host failed to dismiss window" }
      releaseAssets()
    } else
      forEachSurface(surfaces.values.toList()) {
        it.runtime.dismiss(PrototypeDismissReason.TEARDOWN)
      }
  }

  /**
   * Complete the batch before surfacing its first failure, so other surfaces are never stranded.
   */
  private suspend fun forEachSurface(selected: List<Surface>, action: suspend (Surface) -> Unit) {
    var failure: Exception? = null
    for (surface in selected) {
      try {
        action(surface)
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        Log.w("PrototypeController", "Prototype surface operation failed", error)
        if (failure == null) failure = error
      }
    }
    failure?.let { throw it }
  }

  private suspend fun signal(retryDisconnect: Boolean = true, action: suspend () -> Unit) =
    mutex.withLock {
      if (destroyed) return@withLock
      try {
        for (surface in surfaces.values.toList()) {
          if (!surface.runtime.current.active) retire(surface, notifyDismissed = true)
        }
        if (retryDisconnect)
          for (surface in surfaces.values.toList()) {
            if (surface.disconnectPending) dismissForDisconnect(surface.runtime)
          }
        action()
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        Log.w("PrototypeController", "Prototype lifecycle signal failed", error)
      }
    }

  /** Run from a teardown scope independent of the cancelled service scope; no blocking join. */
  suspend fun destroy() = mutex.withLock {
    destroyed = true
    exitResources.drain()
    val selected = surfaces.values.toList()
    val remaining = linkedMapOf<String, Surface>()
    lifecycle.cancel()
    for (surface in selected) {
      surface.idle.cancel()
      surface.foreground.release()
      try {
        check(surface.host.destroy()) { "Prototype host failed to destroy window" }
      } catch (error: Exception) {
        Log.w("PrototypeController", "Prototype teardown failed", error)
        // Keep a failed, still attached host addressable for a later destroy retry. Its runtime
        // still becomes terminal below, so it cannot emit or accept another interaction.
        if (surface.host.isShowing) remaining[surface.runtime.current.spec.id] = surface
      } finally {
        try {
          surface.runtime.finishDismissal(PrototypeDismissReason.TEARDOWN)
        } catch (error: Exception) {
          // Teardown is best effort once the sink has shut down; the runtime is already terminal.
          Log.w("PrototypeController", "Prototype teardown event delivery failed", error)
        }
      }
    }
    if (selected.none { it.host === host }) {
      try {
        check(host.destroy()) { "Prototype host failed to destroy window" }
      } catch (error: Exception) {
        Log.w("PrototypeController", "Prototype unused host teardown failed", error)
      }
    }
    surfaces = remaining
    foreground.release()
    if (selected.isNotEmpty() && remaining.isEmpty()) notifyDetached()
    releaseAssets()
  }
}
