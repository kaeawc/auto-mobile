# ProtoViewer terms of use and acceptance before the first share

- Kind: decision
- Date: 2026-12-02
- Source: #19269, #16437
- Shaped: [ProtoViewer data model](../how-it-works/protoviewer-data-model.md)

## Context

Google Play's [User Generated Content policy](https://support.google.com/googleplay/android-developer/answer/9876937)
requires that users "accept the app's terms of use and/or user policy before users can create or
upload UGC", and that those terms define and prohibit objectionable content. ProtoViewer had Report,
Hide and Block but no terms and no acceptance step. App Store guideline
[1.2](https://developer.apple.com/app-store/review/guidelines/#user-generated-content) does not
require terms, but asks for filtering, reporting, blocking abusive users "from the service" and
published contact information.

## Options

- Where to ask: at first launch, before every share, or once before the first share.
- What receiving needs: the same acceptance, or none.
- How to record acceptance: a boolean, or the accepted terms version.

## Decision

- The owner decided (2026-12-01, #19269) to add a terms-of-use page, ask for acceptance once before
  the user's first share, and link the page from Settings. Importing a received prototype needs no
  acceptance.
- The page is `docs/protoviewer/terms.md`, published on the docs site beside the privacy and
  support pages.
- Each app stores the accepted terms version. Raising the version asks every user again before
  their next share.
- iOS still offers Report and Hide but not Block: it has no link import, so a received prototype has
  no source identity to block. This keeps the v1 position recorded on #16437; iOS link import and
  Block are a separate owner decision.

## Consequences

- The store-listing check requires the terms page to exist, the App Review notes to name its URL,
  and both apps to link that URL.
- The privacy page lists the accepted terms version as data stored on the device.
- A material change to the terms raises the version in both apps in the same change.
