package dev.jasonpearson.automobile.protoviewer

import android.os.Build
import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.lifecycleScope
import dev.jasonpearson.automobile.ctrlproxy.prototype.AndroidBiometricSource
import dev.jasonpearson.automobile.ctrlproxy.prototype.AndroidLocationSource
import dev.jasonpearson.automobile.ctrlproxy.prototype.AndroidPrototypeCaptureSupport
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeBiometricModule
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeCaptureModules
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeHttpClient
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeHttpRequest
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeLocationModule
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypePermissionsModule
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeRemoteImageProvider
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeRuntime
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeScheduledTask
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeSecureStorageModule
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeSecureValueStore
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeWebFetcher
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeWebViewModule
import dev.jasonpearson.automobile.ctrlproxy.prototype.androidPrototypePermissionSources
import dev.jasonpearson.automobile.protocol.PrototypeLibraryProvenance
import dev.jasonpearson.automobile.protocol.PrototypeWebView
import dev.jasonpearson.automobile.prototype.AutoMobilePrototype
import dev.jasonpearson.automobile.prototype.EmbeddedPrototypeHost
import dev.jasonpearson.automobile.prototype.PrototypeAssets
import dev.jasonpearson.automobile.prototype.PrototypeHttpClient as EmbeddedHttpClient
import dev.jasonpearson.automobile.prototype.PrototypeLoadError
import dev.jasonpearson.automobile.prototype.PrototypeNetwork
import dev.jasonpearson.automobile.prototype.PrototypePlatform
import dev.jasonpearson.automobile.prototype.PrototypeStorage
import dev.jasonpearson.automobile.prototype.ProvideEmbeddedPrototypeHost
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

class ViewerActivity : ComponentActivity() {
  private val services
    get() = (application as ProtoViewerApplication).services

  private val interactions = Mutex()
  private var runtime by mutableStateOf<PrototypeRuntime?>(null)
  private var watchdog: PrototypeScheduledTask? = null
  private var renderFailed = false
  // Diagnostics keep fixed failure codes only, never spec, storage or request content.
  private var lastFailure: ViewerFailure? = null
  private var watchdogTripped = false
  private var content by mutableStateOf<ViewerContent?>(null)
  private var state by mutableStateOf<ViewerScreenState>(ViewerScreenState.Loading)
  private var confirmReset by mutableStateOf(false)
  private var restartFailed by mutableStateOf(false)
  private var restarting by mutableStateOf(false)
  private var libraryId: String? = null
  private val restart: suspend (Boolean) -> Unit = { reset -> relaunch(reset) }

  private val watchRender: () -> Unit = {
    if (watchdog == null)
      watchdog =
        services.renderWatchdog.start(lifecycleScope) {
          if (content?.importError != null && !services.settings.allowNetwork.value) return@start
          if (!renderFailed && !isFinishing && !restarting) watchdogTripped = true
          failRender(ViewerFailure.Watchdog)
        }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    libraryId = intent.getStringExtra(ViewerLaunch.LIBRARY_ID)
    libraryId?.let { services.register(it, restart) }
    setContent { ProtoViewerTheme { ViewerScreen() } }
    watchRender()
    lifecycleScope.launch {
      val loaded = withContext(services.io) { loadViewer(libraryId, services.repository) }
      if (!isFinishing && !restarting && !renderFailed) {
        state = loaded
        if (loaded is ViewerScreenState.Error) lastFailure = ViewerFailure.of(loaded.reason)
        if (loaded is ViewerScreenState.Ready) prepare(loaded.prototype) else stopWatchdog()
      }
    }
  }

  private fun prepare(prototype: LibraryPrototype) {
    val stores = services.storage.namespaces(prototype.entry.libraryId)
    val host =
      EmbeddedPrototypeHost(lifecycleScope, interactions, services.io).apply {
        clock = services.clock::nowMillis
        flushScope = services.flushScope
        isCurrent = {
          content?.host === this &&
            !isFinishing &&
            !restarting &&
            !renderFailed &&
            (content?.importError == null || services.settings.allowNetwork.value)
        }
        onRuntime = { opened -> if (isCurrent()) runtime = opened else opened.close() }
        onReady = { if (isCurrent()) stopWatchdog() }
      }
    content =
      ViewerContent(
        prototype,
        stores.plain,
        stores.secure,
        host,
        services.networkClient,
        services.webFetcher,
      )
  }

  @Composable
  private fun ViewerScreen() {
    Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
      // The renderer is measured only in the remaining space; specs cannot cover these actions.
      val allowNetwork by services.settings.allowNetwork.collectAsState()
      ViewerChrome(
        allowNetwork,
        restartFailed,
        restarting,
        { lifecycleScope.launch { relaunch(false) } },
        { confirmReset = true },
        { copyDiagnostics(diagnostics) },
        content?.sensitiveModules.orEmpty(),
      )
      // Spec dialogs, menus, dropdowns, sheets and anchored overlays are all in-window renderer
      // layers. Clip that whole surface, including its scrims, below the app-owned provenance.
      Box(Modifier.weight(1f).fillMaxWidth().clipToBounds().testTag("viewer-content")) {
        val current = content
        val refusal =
          remember(current, allowNetwork) {
            current?.importError?.takeUnless { allowNetwork }
          }
        if (current != null)
          DisposableEffect(current, refusal) {
            if (refusal != null) {
              stopWatchdog()
              // Unmount closes the runtime. Serialize its final flush before any restored renderer
              // opens.
              val target = runtime
              runtime = null
              services.flushScope.launch(NonCancellable, start = CoroutineStart.UNDISPATCHED) {
                interactions.withLock { target?.flushAfterRefusal() }
              }
            } else watchRender()
            onDispose { stopWatchdog() }
          }
        if (current == null) ViewerStatus(state) { finish() }
        else if (refusal != null) ViewerImportRefusal(refusal)
        else
          current.Render(
            services.renderer,
            onFailure = { failRender(ViewerFailure.Render) },
            onDismiss = { finish() },
            onError = { failRender(ViewerFailure.of(it)) },
          )
        if (refusal == null) runtime?.let { ViewerEffectsNote(it) }
      }
    }
    if (confirmReset)
      ResetConfirmation({ confirmReset = false }) {
        confirmReset = false
        lifecycleScope.launch { relaunch(true) }
      }
  }

  private fun stopWatchdog() {
    watchdog?.cancel()
    watchdog = null
  }

  private fun failRender(failure: ViewerFailure) {
    if (renderFailed || isFinishing || restarting) return
    if (content?.importError != null && !services.settings.allowNetwork.value) return
    renderFailed = true
    lastFailure = failure
    stopWatchdog()
    runtime?.close()
    runtime = null
    content = null
    state = ViewerScreenState.Error(LibraryError.Corrupt)
  }

  private suspend fun relaunch(reset: Boolean) = interactions.withLock {
    if (restarting || isFinishing) return@withLock
    val id = libraryId ?: return@withLock
    restarting = true
    stopWatchdog()
    try {
      runtime?.flushStorage()
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      restarting = false
      restartFailed = true
      return@withLock
    }
    runtime?.close()
    runtime = null
    content = null
    val result = if (reset) services.resetStorage(id) else LibraryResult.Success(Unit)
    if (result is LibraryResult.Failure) {
      restarting = false
      restartFailed = true
      lastFailure = ViewerFailure.of(result.error)
      state = ViewerScreenState.Error(result.error)
      return@withLock
    }
    finishAndRemoveTask()
    ViewerLaunch.open(this, id, relaunch = true)
  }

  // A property, not a function: detekt's TooManyFunctions caps this activity at 11.
  internal val diagnostics: ViewerDiagnostics
    get() =
      ViewerDiagnostics(
        appVersion = appVersionName(),
        androidSdk = Build.VERSION.SDK_INT,
        capabilities = protoViewerCapabilities,
        lastFailure = lastFailure,
        watchdogTripped = watchdogTripped,
      )

  override fun onResume() {
    super.onResume()
    recheckLocalNetworkPermission(services.settings, services.localNetworkGrant, this)
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) {
      recheckLocalNetworkPermission(services.settings, services.localNetworkGrant, this)
    }
  }

  override fun onStart() {
    super.onStart()
    lifecycleScope.launch(start = CoroutineStart.UNDISPATCHED) {
      interactions.withLock { runtime?.resumeTimers() }
    }
  }

  override fun onStop() {
    val target = runtime
    services.flushScope.launch(start = CoroutineStart.UNDISPATCHED) {
      withContext(NonCancellable) {
        interactions.withLock {
          try {
            target?.pauseTimers()
            target?.flushStorage()
          } catch (error: IOException) {
            Log.w("ProtoViewer", "Cannot flush prototype storage", error)
          } catch (error: SecurityException) {
            Log.w("ProtoViewer", "Cannot flush prototype storage", error)
          }
        }
      }
    }
    super.onStop()
  }

  override fun onDestroy() {
    stopWatchdog()
    libraryId?.let { services.unregister(it, restart) }
    runtime?.close()
    super.onDestroy()
  }
}

private class ViewerContent(
  val prototype: LibraryPrototype,
  val storage: PrototypeStorage,
  val secure: PrototypeSecureValueStore?,
  val host: EmbeddedPrototypeHost,
  client: PrototypeHttpClient,
  private val webFetcher: PrototypeWebFetcher,
) {
  val importError = viewerImportError(prototype.saved.specJson, networkAllowed = false)
  val sensitiveModules = PrototypeLibraryProvenance.sensitiveModules(prototype.saved.specJson)
  val assets =
    PrototypeAssets(image = prototype.saved::assetBytes, font = prototype.saved::assetBytes)
      .withUploadFiles { id -> prototype.saved.fontFile(id) ?: prototype.saved.assetFile(id) }
  // The embedded renderer exposes a read-only request facade; the saved transport consumes
  // the shared runtime contract. Preserve every resolved field at this app boundary.
  val network =
    PrototypeNetwork(
      device =
        object : EmbeddedHttpClient, PrototypeRemoteImageProvider {
          override val remoteImages
            get() = (client as? PrototypeRemoteImageProvider)?.remoteImages

          override suspend fun execute(
            request: dev.jasonpearson.automobile.prototype.PrototypeHttpRequest,
          ) =
            client.execute(
              PrototypeHttpRequest(
                request.requestId,
                request.prototypeId,
                request.method,
                request.url,
                request.headers,
                request.body,
                request.timeoutMs,
                request.uploadBody,
                request.onUploadProgress,
              ),
            )
        },
    )

  @Composable
  fun Render(
    renderer: ViewerRenderer,
    onFailure: () -> Unit,
    onDismiss: () -> Unit,
    onError: (PrototypeLoadError) -> Unit,
  ) {
    val context = LocalContext.current
    val activity = checkNotNull(LocalActivity.current as? ComponentActivity)
    val platform =
      remember(context, activity) {
        PrototypePlatform(
          PrototypeCaptureModules.retain(
            listOfNotNull(
              PrototypeLocationModule(AndroidLocationSource(context)),
              PrototypeBiometricModule(AndroidBiometricSource(activity)),
              // Camera and microphone prompt only when the spec calls permissions.request.
              PrototypePermissionsModule(androidPrototypePermissionSources(activity)),
              secure?.let(::PrototypeSecureStorageModule),
              PrototypeWebViewModule(
                webFetcher,
                pinned = pinsWebView(context.applicationInfo.flags),
              ),
            ),
            AndroidPrototypeCaptureSupport(context),
          ),
        )
      }
    DisposableEffect(platform) {
      onDispose { platform.registry.modules.forEach { it.close() } }
    }
    renderer.Render(
      onFailure = onFailure,
      content = {
        ProvideEmbeddedPrototypeHost(host) {
          AutoMobilePrototype(
            platform = platform,
            spec = prototype.saved.specJson,
            modifier = Modifier.fillMaxSize().testTag("viewer-ready"),
            assets = assets,
            storage = storage,
            network = network,
            handleBack = true,
            onDismiss = { onDismiss() },
            onError = { error: PrototypeLoadError -> SideEffect { onError(error) } },
          )
        }
      },
    )
  }
}

@Composable
internal fun ViewerStatus(state: ViewerScreenState, back: () -> Unit) {
  Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
    val error = state as? ViewerScreenState.Error
    val title =
      when (error?.reason) {
        LibraryError.NotFound -> R.string.not_found
        LibraryError.UnsupportedFormat -> R.string.unsupported
        null -> R.string.loading
        else -> R.string.corrupt
      }
    Text(
      stringResource(title),
      modifier = Modifier.testTag("viewer-status").semantics { heading() },
    )
    if (error != null) Button(onClick = back) { Text(stringResource(R.string.back)) }
  }
}

/** App-owned chrome only; prototype text is rendered separately without localization. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
// One callback per toolbar action keeps the chrome stateless and testable.
@Suppress("LongParameterList")
internal fun ViewerChrome(
  allowNetwork: Boolean,
  actionFailed: Boolean,
  restarting: Boolean,
  relaunch: () -> Unit,
  reset: () -> Unit,
  copyDiagnostics: () -> Unit,
  sensitiveModules: List<String> = emptyList(),
) {
  FlowRow(Modifier.fillMaxWidth().testTag("viewer-actions")) {
    TextButton(onClick = relaunch, enabled = !restarting) {
      Text(stringResource(R.string.relaunch))
    }
    TextButton(onClick = reset, enabled = !restarting) {
      Text(stringResource(R.string.reset))
    }
    TextButton(onClick = copyDiagnostics) { Text(stringResource(R.string.copy_diagnostics)) }
  }
  if (allowNetwork)
    Text(
      stringResource(R.string.network_provenance),
      modifier = Modifier.fillMaxWidth().testTag("network-provenance"),
    )
  // R6 (#15636): app-owned, outside the spec's drawable bounds, so a spec cannot cover it.
  if (sensitiveModules.isNotEmpty())
    Text(
      stringResource(R.string.sensitive_module_provenance, sensitiveModules.joinToString(", ")),
      modifier = Modifier.fillMaxWidth().testTag("sensitive-provenance"),
    )
  if (actionFailed) Text(stringResource(R.string.action_error))
}

/** Pure library-render decision; only validated saved specs reach this boundary. */
internal fun viewerImportError(
  specJson: String,
  networkAllowed: Boolean,
): PrototypeWebView.ImportError? = PrototypeWebView.importError(specJson, networkAllowed)

@Composable
@Suppress("UNUSED_PARAMETER")
internal fun ViewerImportRefusal(error: PrototypeWebView.ImportError) {
  // Paths can contain authored stack screen names, so the UI deliberately uses fixed text.
  Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
    Text(
      stringResource(R.string.webview_import_refused),
      modifier = Modifier.fillMaxWidth().testTag("viewer-import-refused").semantics { heading() },
    )
  }
}

private suspend fun PrototypeRuntime.flushAfterRefusal() {
  try {
    flushStorage()
  } catch (error: IOException) {
    Log.w("ProtoViewer", "Cannot flush prototype storage", error)
  } catch (error: SecurityException) {
    Log.w("ProtoViewer", "Cannot flush prototype storage", error)
  }
}
