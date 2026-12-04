package dev.jasonpearson.automobile.protoviewer

import android.app.Application
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.core.content.pm.PackageInfoCompat
import androidx.core.net.toUri
import dev.jasonpearson.automobile.ctrlproxy.prototype.BitmapPrototypeImageDecoder
import dev.jasonpearson.automobile.ctrlproxy.prototype.CachedPrototypeRemoteImageLoader
import dev.jasonpearson.automobile.ctrlproxy.prototype.FilePrototypeRemoteImageStore
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeBiometricModule
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeHttpClient
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeLocationModule
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypePermissionsModule
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeRemoteImageTransport
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeSecureStorageModule
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeSecureValueStores
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeWebFetchResult
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeWebFetcher
import dev.jasonpearson.automobile.ctrlproxy.prototype.PrototypeWebViewModule
import dev.jasonpearson.automobile.ctrlproxy.prototype.RetrofitPrototypeHttpClient
import dev.jasonpearson.automobile.ctrlproxy.prototype.prototypeStorageRoot
import dev.jasonpearson.automobile.protocol.PrototypeBundleDirectoryFileSystem
import dev.jasonpearson.automobile.prototype.AutoMobilePrototype
import dev.jasonpearson.automobile.prototype.PrototypeStorage
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Dns
import okhttp3.OkHttpClient

/** Per-process shared ownership: all document tasks use the same repository/storage locks. */
class ProtoViewerApplication : Application() {
  var servicesFactory: (ProtoViewerApplication) -> ProtoViewerServices = { app ->
    val storage =
      LibraryStorage(
        PrototypeStorage.fileBacked(app),
        PrototypeSecureValueStores.inDirectory(prototypeStorageRoot(app.filesDir)),
      )
    val root = File(app.filesDir, "library")
    val ids = IdGenerator { UUID.randomUUID().toString() }
    val blocklist =
      SharedPreferencesContentBlocklist(app.getSharedPreferences("blocklist", MODE_PRIVATE))
    val repository =
      DirectoryLibraryRepository(
        librarySavedStore(File(root, "prototypes")),
        DirectoryLibraryFiles(File(root, "metadata")),
        storage,
        ids,
        admission = blocklist.admission(),
      )
    val staging =
      File(app.cacheDir, "import").apply {
        check(isDirectory || mkdirs()) { "Cannot create import staging" }
        // A crash mid-commit leaves staging directories behind; nothing else cleans them.
        listFiles()?.forEach { it.deleteRecursively() }
      }
    val sharer =
      CanonicalLibrarySharer(repository, DirectoryLibraryExports(File(app.cacheDir, "export")), ids)
    val importer =
      ValidatedLibraryImporter(
        setOf(app.packageName, "${app.packageName}.exports"),
        ImportContent { uri ->
          app.contentResolver.openInputStream(uri.toUri())
            ?: throw IOException("Content unavailable")
        },
        protoViewerCapabilities,
        AndroidImportAssetCheck(),
        staging.canonicalFile.toPath().let { stagingRoot ->
          DirectoryLibraryImport(
            repository,
            stagingRoot,
            PrototypeBundleDirectoryFileSystem(stagingRoot),
            ids,
            blocklist,
          ) {
            app.getString(R.string.default_import_label)
          }
        },
      )
    ProtoViewerServices(
        repository,
        storage,
        importer = importer,
        mcpInbox =
          app.getExternalFilesDir(null)?.let {
            McpInbox(
              File(it, "mcp"),
              importer,
              BlocklistLibraryRepository(repository, blocklist),
              about = app.mcpAbout(),
            )
          },
        sharer = sharer,
        settings =
          SharedPreferencesSettingsStore(app.getSharedPreferences("settings", MODE_PRIVATE)),
        blocklist = blocklist,
        webDataWiper = AndroidPrototypeWebDataWiper(app),
        imageContext = app,
      )
      .also { services ->
        services.shareImporter =
          VerifiedShareLibraryImporter(
            PolicyShareBundleClient(
              ShareBundleResolver(Dns.SYSTEM::lookup),
              OkHttpShareBundleConnection(),
            ),
            importer,
          )
      }
  }
  val services: ProtoViewerServices by lazy {
    servicesFactory(this).also { services ->
      services.flushScope.launch(services.io) { services.clearStaleExports() }
      // Own the MCP folders before any adb shell can create them (#15174).
      services.flushScope.launch(services.io) { services.mcpInbox?.ensureDirectories() }
      // Finish deletes that failed after their metadata was removed (#16653).
      services.flushScope.launch(services.io) { services.repository.sweepOrphans() }
      // Drop results and pushed bundles whose host request is long over (#13621).
      services.flushScope.launch(services.io) { services.mcpInbox?.sweepOrphans() }
      // Free quota still held by content hidden before Hide and Block deleted it (#16631).
      services.flushScope.launch(services.io) { services.repository.purgeBlocked() }
    }
  }
}

/** This build's version and the capabilities its importer accepts, for the MCP host (#14156). */
private fun Application.mcpAbout(): McpAbout {
  val info =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
    } else {
      @Suppress("DEPRECATION") packageManager.getPackageInfo(packageName, 0)
    }
  return protoViewerMcpAbout(PackageInfoCompat.getLongVersionCode(info), info.versionName)
}

// Application composition root: keep independent dependencies explicit for constructor injection.
@Suppress("LongParameterList")
class ProtoViewerServices(
  library: LibraryRepository,
  val storage: LibraryStorage,
  val io: CoroutineDispatcher = Dispatchers.IO,
  val clock: LibraryClock = LibraryClock(System::currentTimeMillis),
  val importer: LibraryImporter? = null,
  /** Null when shared storage is unavailable; the MCP host then times out and says so. */
  val mcpInbox: McpInbox? = null,
  val sharer: LibrarySharer? = null,
  val settings: SettingsStore,
  allowedClient: () -> PrototypeHttpClient = {
    RetrofitPrototypeHttpClient(
      OkHttpClient(),
    )
  },
  val renderWatchdog: RenderWatchdog = DeadlineRenderWatchdog(),
  val renderer: ViewerRenderer = GuardedViewerRenderer,
  val localNetworkPermission: (ComponentActivity, (Boolean) -> Unit) -> LocalNetworkPermission =
    ::AndroidLocalNetworkPermission,
  val localNetworkGrant: LocalNetworkGrant = AndroidLocalNetworkGrant,
  val blocklist: ContentBlocklist,
  private val webDataWiper: PrototypeWebDataWiper = PrototypeWebDataWiper {},
  imageContext: Context? = null,
) {
  internal var shareImporter: ShareLibraryImporter? = null
  /** Every reader sees the library with hidden and blocked received content removed. */
  val repository: BlocklistLibraryRepository = BlocklistLibraryRepository(library, blocklist)
  private val deviceClient by lazy(allowedClient)
  private val imageLoader by lazy {
    val transport = deviceClient as? PrototypeRemoteImageTransport
    if (imageContext != null && transport != null)
      CachedPrototypeRemoteImageLoader(
        transport,
        FilePrototypeRemoteImageStore(imageContext.cacheDir.resolve("prototype-remote-images")),
        BitmapPrototypeImageDecoder(),
      )
    else null
  }
  val networkClient =
    SettingsPrototypeHttpClient(settings) { deviceClient }
      .apply {
        allowedImages = { imageLoader }
      }
  private val webTransport by lazy { ViewerWebFetcher() }

  internal val webFetcher = PrototypeWebFetcher { url, method, headers ->
    val epoch = settings.networkRevocations.value
    fun permitted() = settings.allowNetwork.value && settings.networkRevocations.value == epoch
    if (!permitted()) {
      PrototypeWebFetchResult(403, "Forbidden", destinationBlocked = true)
    } else {
      val result = webTransport.fetch(url, method, headers)
      if (permitted()) result
      else {
        result.body.close()
        PrototypeWebFetchResult(403, "Forbidden", destinationBlocked = true)
      }
    }
  }

  internal suspend fun resetStorage(id: String): LibraryResult<Unit> = mutateStorage {
    repository.resetStorage(id)
  }

  internal suspend fun delete(id: String): LibraryResult<Unit> = mutateStorage {
    repository.delete(id)
  }

  private suspend fun mutateStorage(mutate: () -> LibraryResult<Unit>): LibraryResult<Unit> =
    withContext(NonCancellable) {
      val result = withContext(io) { mutate() }
      if (result is LibraryResult.Success) wipeWebData() else result
    }

  @Suppress(
    "TooGenericExceptionCaught",
  ) // Android reports unavailable WebView providers as runtime errors.
  private suspend fun wipeWebData(): LibraryResult<Unit> =
    try {
      webDataWiper.wipe()
      LibraryResult.Success(Unit)
    } catch (error: CancellationException) {
      throw error
    } catch (error: RuntimeException) {
      Log.w("ProtoViewer", "Cannot clear WebView data: ${error.javaClass.simpleName}")
      LibraryResult.Failure(LibraryError.Storage)
    }

  // Outlives activities so a stop/destroy still finishes the renderer's pending disk flush.
  val flushScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private var exportsCleared = false

  @Synchronized
  fun clearStaleExports() {
    if (!exportsCleared) {
      exportsCleared = sharer?.clearStale() !is LibraryResult.Failure
    }
  }

  private val viewers = mutableMapOf<String, suspend (Boolean) -> Unit>()

  fun register(id: String, restart: suspend (Boolean) -> Unit) {
    viewers[id] = restart
  }

  fun unregister(id: String, restart: suspend (Boolean) -> Unit) {
    if (viewers[id] === restart) viewers.remove(id)
  }

  suspend fun restart(id: String, reset: Boolean): Boolean {
    val viewer = viewers[id] ?: return false
    viewer(reset)
    return true
  }
}

internal fun protoViewerMcpAbout(versionCode: Long, versionName: String?): McpAbout =
  McpAbout(versionCode, versionName, protoViewerCapabilities)

/** Capabilities of the renderer and the app-owned modules registered by ViewerActivity. */
internal val protoViewerCapabilities: Set<String>
  get() =
    AutoMobilePrototype.capabilities +
      PrototypeLocationModule.CAPABILITY +
      PrototypeBiometricModule.CAPABILITY +
      PrototypePermissionsModule.CAPABILITY +
      PrototypeSecureStorageModule.CAPABILITY +
      PrototypeWebViewModule.CAPABILITY

/**
 * A store (non-debuggable) build pins each web view to the URL its spec authored, so it cannot
 * browse (#19512). Debug builds keep link navigation inside allowedOrigins.
 */
internal fun pinsWebView(applicationFlags: Int): Boolean =
  (applicationFlags and ApplicationInfo.FLAG_DEBUGGABLE) == 0
