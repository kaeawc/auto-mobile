# settleMs excludes the adopted observation's screenshot capture

- Kind: decision
- Date: 2026-12-01
- Source: #19495 (stall behind it: #19494)
- Shaped: [Interaction loop](../how-it-works/mcp/interaction-loop.md)

## Context

`settleMs` was read after the adopted observation's screenshot capture, and that capture waited
only on caller cancellation. A slow screenshot therefore read as a slow settle, and captures queued
behind one stalled capture (`queueAfterPending`) stacked their waits until an action blocked for
25–30 s.

## Options

- Report the capture as a perf timing entry. The settle outcome has no timing channel of its own, so
  this would have meant a second route onto the wire.
- Bound the capture with the settle fence. The fence ends before the capture starts, so it cannot
  cover it.
- Bound the capture with the CtrlProxy capture timeout alone. That cuts off the ADB fallback that
  follows a CtrlProxy timeout.

## Decision

`settleMs` is read before the capture. The capture's duration is a new optional `captureMs` that
rides the same path as `settleMs` and `settlePolls`. The capture runs under a deadline of the
CtrlProxy capture timeout plus the settle fence margin, started when the capture is requested, so
time queued behind another capture counts. On expiry the settled observation is returned without a
screenshot and with a `freshness.warning`; the abandoned capture is told to stop and its late pixels
are discarded.

## Consequences

The deadline sits in the host settle gate, not in the screenshot queue, so queueing is unchanged for
other callers. A stalled capture still holds its place in the per-device queue until the device-side
fix for #19494 lands.
