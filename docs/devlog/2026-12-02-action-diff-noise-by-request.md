# Action diffs leave out advisory data unless the request asks for it

- Kind: decision
- Date: 2026-12-02
- Source: #19467 (earlier returns: #7217, #11637, #17464)
- Shaped: [Interaction Loop](../how-it-works/mcp/interaction-loop.md)

## Context

Whole `layoutWarnings` `from`/`to` arrays came back on action diffs four times. Each fix
left them out only where the served observation was skeleton-projected. Only tools
declaring the `defaultsToSkeletonObservation` trait are projected. `setUIState` started
returning its observation (#18350) without the trait, so its diffs used the full scalar
list again. They also missed the reflow summary and the skeleton-only node projection. The
test helper that listed the trait's tools registered 5 of the tool groups, so the drift
tests never saw `setUIState` or `siri`.

## Options

- Add the trait to `setUIState` only. This fixes the reported tool, and the next new tool
  that returns an observation brings the arrays back.
- Key the omission on the request: an action diff carries `layoutWarnings` only when the
  call explicitly asked for `project:"full"` or `raw:true`.

## Decision

Both. `setUIState` and `siri` declare the trait and advertise `raw`/`project`. The
omission is keyed on the request, so a tool without the trait cannot bring the arrays back.
Two guards stop it returning:

- A test runs every tool in the generated contract through the action finalizer with its
  registered traits, and also runs a tool with no traits.
- The drift test fails when a tool whose generated output schema embeds an observation
  (one with an `isDiff` arm) lacks the trait and has no exemption with a reason.

The trait helper registers every tool group through `registerAllTools`.

## Consequences

A new tool that returns an observation is covered by the finalizer guard without any list
to update. Advertising an observe-shaped output also requires the trait or a named
exemption. `project:"full"` keeps `layoutWarnings` as `{from, to}` on a diff.
