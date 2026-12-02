package dev.jasonpearson.automobile.ctrlproxy.prototype

import java.io.ByteArrayInputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PrototypeWebViewRequestsTest {
  private val first = "https://example.com/start"
  private val second = "https://example.org/end"
  private val origins = listOf("https://example.com", "https://example.org")

  @Test
  fun followsAllowedSubresourceRedirectAndReissuesMainFrameRedirect() {
    val visited = mutableListOf<String>()
    val requests =
      PrototypeWebViewRequests(
        origins,
        PrototypeWebFetcher { url, _, _ ->
          visited += url
          if (url == first) PrototypeWebFetchResult(302, "Found", redirectLocation = second)
          else PrototypeWebFetchResult(200, "OK", body = ByteArrayInputStream(byteArrayOf(42)))
        },
      )

    val subresource = requests.serve(first, "GET", emptyMap(), false)
    assertEquals(listOf(first, second), visited)
    assertEquals(42, subresource.response.body.read())

    visited.clear()
    val mainFrame = requests.serve(first, "GET", emptyMap(), true)
    assertEquals(listOf(first), visited)
    assertEquals(204, mainFrame.response.status)
    assertEquals(second, mainFrame.redirectUrl)
    assertEquals(
      200,
      requests.serve(second, "GET", emptyMap(), true, mainFrame.redirectHops).response.status,
    )
  }

  @Test
  fun pinnedPageServesNoSubframeDocument() {
    val closed = mutableListOf<String>()
    fun requests(pinned: Boolean) =
      PrototypeWebViewRequests(
        origins,
        PrototypeWebFetcher { url, _, _ ->
          val type = url.substringAfterLast('/').replace('_', '/')
          val headers =
            if (type == "none") emptyMap() else mapOf("content-type" to "$type; charset=utf-8")
          val body =
            object : ByteArrayInputStream(byteArrayOf(42)) {
              override fun close() {
                closed += url
              }
            }
          PrototypeWebFetchResult(200, "OK", headers, body)
        },
        pinned,
      )
    val pinned = requests(pinned = true)
    for (type in listOf("text_html", "application_xhtml+xml", "application_json", "none")) {
      val url = "$first/$type"
      val result = pinned.serve(url, "GET", emptyMap(), false)
      assertEquals(type, 403, result.response.status)
      assertEquals(type, -1, result.response.body.read())
      assertNull(result.blockedUrl)
      assertTrue(type, url in closed)
    }
    for (type in
      listOf(
        "image_png",
        "text_css",
        "font_woff2",
        "application_font-woff2",
        "video_mp4",
      )) {
      assertEquals(
        type,
        200,
        pinned.serve("$first/$type", "GET", emptyMap(), false).response.status,
      )
    }
    val svg = "$first/image_svg+xml"
    val image = mapOf("Accept" to "image/avif,image/webp,image/svg+xml,image/*,*/*;q=0.8")
    val frame = mapOf("Accept" to "text/html,application/xhtml+xml,image/svg+xml;q=0.9,*/*;q=0.8")
    assertEquals(200, pinned.serve(svg, "GET", image, false).response.status)
    for (headers in listOf(frame, emptyMap())) {
      assertEquals(
        headers.toString(),
        403,
        pinned.serve(svg, "GET", headers, false).response.status,
      )
    }
    assertEquals(200, requests(pinned = false).serve(svg, "GET", frame, false).response.status)
    assertEquals(200, pinned.serve("$first/text_html", "GET", emptyMap(), true).response.status)
    assertEquals(
      200,
      requests(pinned = false).serve("$first/text_html", "GET", emptyMap(), false).response.status,
    )
  }

  @Test
  fun blocksRedirectBeforeAnyRequestToItsDestination() {
    for (target in listOf("https://evil.com/end", "http://example.com/end")) {
      for (mainFrame in listOf(false, true)) {
        val requests =
          PrototypeWebViewRequests(
            origins,
            PrototypeWebFetcher { url, _, _ ->
              assertEquals(first, url)
              PrototypeWebFetchResult(302, "Found", redirectLocation = target)
            },
          )
        val result = requests.serve(first, "GET", emptyMap(), mainFrame)
        assertEquals(403, result.response.status)
        assertEquals(-1, result.response.body.read())
        assertEquals(if (mainFrame) target else null, result.blockedUrl)
      }
    }
  }

  @Test
  fun rejectsLongChainsInEitherFrame() {
    var calls = 0
    val requests =
      PrototypeWebViewRequests(
        origins,
        PrototypeWebFetcher { _, _, _ ->
          calls++
          PrototypeWebFetchResult(302, "Found", redirectLocation = "/next")
        },
      )
    assertEquals(502, requests.serve(first, "GET", emptyMap(), false).response.status)
    assertEquals(6, calls)
    var result = requests.serve(first, "GET", emptyMap(), true)
    repeat(5) {
      result =
        requests.serve(
          checkNotNull(result.redirectUrl),
          "GET",
          emptyMap(),
          true,
          result.redirectHops,
        )
    }
    assertEquals(502, result.response.status)
    assertNull(result.redirectUrl)
    assertEquals(12, calls)
  }

  @Test
  fun permitsOnlyGetAndHeadAndStripsCredentialHeaders() {
    val requests =
      PrototypeWebViewRequests(
        origins,
        PrototypeWebFetcher { _, method, headers ->
          assertEquals("HEAD", method)
          assertEquals(mapOf("Accept" to "*/*", "User-Agent" to "test"), headers)
          PrototypeWebFetchResult(200, "OK")
        },
      )
    val headers =
      mapOf(
        "Accept" to "*/*",
        "User-Agent" to "test",
        "cookie" to "secret",
        "AUTHORIZATION" to "secret",
        "Referer" to first,
      )
    assertEquals(405, requests.serve(first, "POST", headers, true).response.status)
    assertEquals(200, requests.serve(first, "HEAD", headers, true).response.status)
  }

  @Test
  fun reportsResolvedAddressBlockForMainFrameOnly() {
    val requests =
      PrototypeWebViewRequests(
        origins,
        PrototypeWebFetcher { _, _, _ ->
          PrototypeWebFetchResult(403, "Forbidden", destinationBlocked = true)
        },
      )
    val main = requests.serve(first, "GET", emptyMap(), true)
    assertEquals(403, main.response.status)
    assertEquals(first, main.blockedUrl)
    assertNull(requests.serve(first, "GET", emptyMap(), false).blockedUrl)
  }
}
