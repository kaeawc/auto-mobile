package dev.jasonpearson.automobile.ctrlproxy.prototype

import android.net.Uri
import android.net.http.SslCertificate
import android.net.http.SslError
import android.os.Looper
import android.webkit.SslErrorHandler
import android.webkit.WebResourceRequest
import android.webkit.WebView
import androidx.activity.ComponentActivity
import dev.jasonpearson.automobile.protocol.PrototypeWebViewNode
import java.io.ByteArrayInputStream
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowSslErrorHandler

@RunWith(RobolectricTestRunner::class)
class PrototypeWebViewClientTest {
  private lateinit var webView: WebView
  private lateinit var client: PrototypeWebViewClient
  private lateinit var module: PrototypeWebViewModule

  @Before
  fun configure() {
    webView = WebView(RuntimeEnvironment.getApplication())
    val allowed = "https://example.com"
    val node = PrototypeWebViewNode(url = allowed, allowedOrigins = listOf(allowed))
    module =
      PrototypeWebViewModule(
        PrototypeWebFetcher { _, _, _ ->
          PrototypeWebFetchResult(200, "OK", body = ByteArrayInputStream(byteArrayOf(42)))
        },
      )
    client = PrototypeWebViewClient(node, module, FakePage()) {}
    webView.webViewClient = client
  }

  @After
  fun release() {
    module.close()
    webView.destroy()
  }

  @Test
  fun interceptionReturnsBodiesAndDeniedRequestsNeverFallThrough() {
    val denied = client.shouldInterceptRequest(webView, Resource("https://elsewhere.test"))
    assertEquals(403, denied.statusCode)
    assertEquals(-1, denied.data.read())
    val allowed = client.shouldInterceptRequest(webView, Resource("https://example.com"))
    assertEquals(200, allowed.statusCode)
    assertEquals(42, allowed.data.read())
  }

  @Test
  fun pinnedModuleBlocksALinkTapButKeepsRedirectsAndItsSessionsPinned() {
    val updates = mutableListOf<PrototypeInteraction>()
    val pinned = PrototypeWebViewModule(module.fetcher, pinned = true)
    assertTrue(pinned.session().pinned)
    val node =
      PrototypeWebViewNode(
        url = "https://example.com",
        allowedOrigins = listOf("https://example.com"),
      )
    val pinnedClient = PrototypeWebViewClient(node, pinned, FakePage()) { updates += it }
    val link = "https://example.com/elsewhere"
    assertTrue(pinnedClient.shouldOverrideUrlLoading(webView, Resource(link, mainFrame = true)))
    assertEquals(1, updates.size)
    assertFalse(
      pinnedClient.shouldOverrideUrlLoading(
        webView,
        Resource(link, mainFrame = true, redirect = true),
      ),
    )
    assertFalse(client.shouldOverrideUrlLoading(webView, Resource(link, mainFrame = true)))
    val post = Resource(link, mainFrame = true, method = "POST")
    assertEquals(204, pinnedClient.shouldInterceptRequest(webView, post).statusCode)
    assertEquals(405, client.shouldInterceptRequest(webView, post).statusCode)
    pinned.close()
  }

  @Test
  fun pinnedFormBlockIsDroppedWhenANewerNavigationReplacedThePage() {
    val updates = mutableListOf<PrototypeInteraction>()
    val pinned = PrototypeWebViewModule(module.fetcher, pinned = true)
    val node =
      PrototypeWebViewNode(
        url = "https://example.com",
        allowedOrigins = listOf("https://example.com"),
      )
    val pinnedClient = PrototypeWebViewClient(node, pinned, FakePage()) { updates += it }
    // An attached view posts to the main looper instead of its detached run queue.
    val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
    controller.get().setContentView(webView)
    fun submit(url: String) =
      pinnedClient.shouldInterceptRequest(webView, Resource(url, mainFrame = true, method = "POST"))

    submit("https://example.com/form")
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(1, updates.size)
    submit("https://example.com/stale-form")
    assertTrue(pinnedClient.beginNavigation("https://example.com/next"))
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(1, updates.size)
    pinned.close()
    controller.destroy()
  }

  @Test
  fun sslErrorCancelsEvenAfterRelease() {
    client.release()
    val handler = Shadow.newInstanceOf(SslErrorHandler::class.java)
    val cert = Shadow.newInstanceOf(SslCertificate::class.java)
    client.onReceivedSslError(
      webView,
      handler,
      SslError(SslError.SSL_UNTRUSTED, cert, "https://example.com"),
    )
    val shadow = Shadow.extract<ShadowSslErrorHandler>(handler)
    assertTrue(shadow.wasCancelCalled())
    assertFalse(shadow.wasProceedCalled())
  }

  private class Resource(
    private val candidate: String,
    private val mainFrame: Boolean = false,
    private val redirect: Boolean = false,
    private val method: String = "GET",
  ) : WebResourceRequest {
    override fun getUrl(): Uri = Uri.parse(candidate)

    override fun isForMainFrame() = mainFrame

    override fun isRedirect() = redirect

    override fun hasGesture() = false

    override fun getMethod() = method

    override fun getRequestHeaders(): Map<String, String> = emptyMap()
  }

  private class FakePage : PrototypeWebPage {
    override val canGoBack = false
    override val title = ""

    override fun load(url: String) = Unit

    override fun back() = Unit

    override fun reload() = Unit
  }
}
