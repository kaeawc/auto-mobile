# ProtoViewer store builds have no free web browsing

- Kind: decision
- Date: 2026-12-02
- Source: #19512, owner decisions on #19268
- Shaped: [Prototype UX effects](../how-it-works/plat/android/prototype-ux-effects.md)

## Context

Apple's age rating questionnaire asks about Unrestricted Web Access, defined as "Users can navigate
to any webpage within the app or freely browse the web", including "embedded browser functionality".
A yes rates the app 16+. The owner decided on #19268 to restrict ProtoViewer's web view before
answering, so the answer can be no.

Before this change the `webView` node already refused any origin outside the spec's
`allowedOrigins`, ran with JavaScript off and opened no windows. Two paths still allowed browsing:
following links inside an allowed origin (or inside an iframe from one), and iOS `links.open`, whose
default `auto` mode presents `SFSafariViewController`, a full in-app browser.

## Options

- Pin the page to the URL the spec authored in store builds, and open web links outside the app.
- Allow only an exact list of URLs declared in the spec. That adds a contract field, and a templated
  `url` cannot be listed ahead of time.
- Remove the web view module from store builds. That drops a documented capability that prototypes
  rely on.

## Decision

Store builds (Android: not debuggable; iOS: neither `DEBUG` nor the `.dev` cleartext opt-in) pin the
web view. The main frame loads the authored URL, its redirects, a new `url` written by state, reload
and back. A link tap or form submission is blocked and runs `onBlockedNavigation`, even inside
`allowedOrigins`; a link to a fragment of the current page still works. No subframe document loads: iOS cancels subframe navigations, and Android, which
cannot tell a frame from other subresources, serves a pinned page's subresources only as images,
CSS, fonts, audio or video. SVG can hold links, so Android serves it only to a request whose `Accept`
header names images first, as an image fetch does; a frame asks for HTML first. On iOS, `links.open` in a store build always opens web URLs externally,
so `inApp` reports `fallback`. Dev builds keep link navigation inside `allowedOrigins` and the
in-app browser.

## Consequences

On iOS a page-started navigation such as a meta refresh arrives like an authored load and is allowed
inside `allowedOrigins`; Android blocks it. Neither lets the user choose where to go.

The App Review notes list every platform module and describe the web view as a non-browser. The
#19268 age-rating answer for Unrestricted Web Access can be no. A spec that wants a tapped link to
open can call `links.open` from `onBlockedNavigation`; it opens outside the app.
