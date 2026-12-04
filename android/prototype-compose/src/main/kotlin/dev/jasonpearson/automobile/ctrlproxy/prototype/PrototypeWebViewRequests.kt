package dev.jasonpearson.automobile.ctrlproxy.prototype

import java.io.ByteArrayInputStream
import java.io.InputStream
import java.net.URI
import java.net.URISyntaxException

/** Runs off main. The host owns DNS and TLS checks and must return redirects without following. */
@InternalAutoMobilePrototypeApi
fun interface PrototypeWebFetcher {
  fun fetch(url: String, method: String, headers: Map<String, String>): PrototypeWebFetchResult
}

/** The consumer closes [body]; all transport failures are returned as empty responses. */
@InternalAutoMobilePrototypeApi
data class PrototypeWebFetchResult(
  val status: Int,
  val reason: String,
  val headers: Map<String, String> = emptyMap(),
  val body: InputStream = ByteArrayInputStream(byteArrayOf()),
  val redirectLocation: String? = null,
  val destinationBlocked: Boolean = false,
)

internal data class PrototypeWebIntercept(
  val response: PrototypeWebFetchResult,
  val blockedUrl: String? = null,
  val redirectUrl: String? = null,
  val redirectHops: Int = 0,
)

/** A [pinned] page loads no subframe document, so an embedded frame cannot be browsed (#19512). */
internal class PrototypeWebViewRequests(
  private val origins: List<String>,
  private val fetcher: PrototypeWebFetcher,
  private val pinned: Boolean = false,
) {
  @Suppress("ReturnCount") // Each outcome either transfers or closes the response stream.
  fun serve(
    url: String,
    method: String,
    headers: Map<String, String>,
    mainFrame: Boolean,
    redirectHops: Int = 0,
  ): PrototypeWebIntercept {
    if (method != "GET" && method != "HEAD") return empty(405, "Method Not Allowed")
    if (!allowed(url, mainFrame)) return blocked(url, mainFrame)
    val safeHeaders = headers.filterKeys { it.lowercase() in requestHeaders }
    var current = url
    var hops = redirectHops
    while (true) {
      val fetched = fetcher.fetch(current, method, safeHeaders)
      if (fetched.destinationBlocked) {
        fetched.body.close()
        return blocked(current, mainFrame)
      }
      if (fetched.status !in 300..399) return subresource(fetched, mainFrame, headers)
      fetched.body.close()
      val next =
        fetched.redirectLocation?.let { resolve(current, it) }
          ?: return empty(502, "Invalid Redirect")
      if (!allowed(next, mainFrame)) return blocked(next, mainFrame)
      if (hops >= MAX_REDIRECTS) return empty(502, "Too Many Redirects")
      hops++
      if (mainFrame)
        return PrototypeWebIntercept(
          PrototypeWebFetchResult(204, "No Content"),
          redirectUrl = next,
          redirectHops = hops,
        )
      current = next
    }
  }

  /**
   * WebView does not say whether a subresource is a frame, so a pinned page serves subresources
   * only when their type cannot be a document that holds links. SVG can hold links, so it is served
   * only to an image fetch, whose Accept header names images first; a frame asks for HTML first.
   */
  private fun subresource(
    fetched: PrototypeWebFetchResult,
    mainFrame: Boolean,
    requestHeaders: Map<String, String>,
  ): PrototypeWebIntercept {
    if (mainFrame || !pinned || pinnedSubresource(fetched.headers, requestHeaders))
      return PrototypeWebIntercept(fetched)
    fetched.body.close()
    return empty(403, "Forbidden")
  }

  private fun allowed(url: String, mainFrame: Boolean): Boolean =
    PrototypeWebViewPolicy.check(url, origins, mainFrame) == PrototypeWebViewPolicy.Allow

  private fun blocked(url: String, mainFrame: Boolean) =
    PrototypeWebIntercept(
      PrototypeWebFetchResult(403, "Forbidden"),
      blockedUrl = url.takeIf { mainFrame },
    )

  private fun empty(status: Int, reason: String) =
    PrototypeWebIntercept(PrototypeWebFetchResult(status, reason))

  private fun resolve(base: String, location: String): String =
    try {
      val target = URI(location)
      // URI.resolve treats query-only references as siblings. Keep the current path.
      if (location.startsWith("?")) base.substringBefore('#').substringBefore('?') + location
      else URI(base).resolve(target).toString()
    } catch (_: URISyntaxException) {
      // The policy rejects malformed Location values, including ones that name a forbidden scheme.
      location
    }

  private companion object {
    const val MAX_REDIRECTS = 5
    val requestHeaders = setOf("accept", "accept-language", "user-agent")
  }
}

private val pinnedSubresourceTypes = listOf("image/", "text/css", "font/", "audio/", "video/")
private val pinnedFontTypes =
  setOf(
    "application/font-woff",
    "application/font-woff2",
    "application/x-font-woff",
    "application/x-font-ttf",
    "application/x-font-opentype",
    "application/vnd.ms-fontobject",
  )

/**
 * Images, styles, fonts and media; a missing type would be sniffed, so it is refused. SVG is served
 * only when [requestHeaders] ask for an image: an SVG document in a frame could follow its links.
 */
internal fun pinnedSubresource(
  headers: Map<String, String>,
  requestHeaders: Map<String, String>,
): Boolean {
  val type =
    headerValue(headers, "Content-Type")?.substringBefore(';')?.trim()?.lowercase() ?: return false
  if (type.startsWith("image/svg"))
    return headerValue(requestHeaders, "Accept")?.trim()?.lowercase()?.startsWith("image/") == true
  return pinnedSubresourceTypes.any { type.startsWith(it) } || type in pinnedFontTypes
}

private fun headerValue(headers: Map<String, String>, name: String): String? =
  headers.entries.firstOrNull { it.key.equals(name, true) }?.value
