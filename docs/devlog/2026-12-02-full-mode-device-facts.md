# Full-mode action responses send only device facts that changed

- Kind: decision
- Date: 2026-12-02
- Source: #19468
- Shaped: [Interaction loop: default compact action metadata](../how-it-works/mcp/interaction-loop-compaction.md)

## Context

Most taps move to a new screen, so most action responses are full observations
(`observationDiff.reason: "screen_changed"`). A dogfood run found each one resending
device facts that had not changed in the session. They were `rotation`, `wakefulness`,
the detection flags and `gfxMetrics` with every frame value `null`. The `backStack`
listed every task on the device, apps left earlier included.

## Options

- Leave `backStack` out until it changes. Every in-app navigation changes it, so this
  saves nothing.
- Send the current task, and the other tasks only when they changed.
- Leave unstable `gfxMetrics` out when unchanged. An unstable reading is a per-call
  warning, so it stays inline unless it measured no frame at all.

## Decision

Compaction treats `rotation`, `wakefulness`, `wakefulnessSource`,
`intentChooserDetected` and `notificationPermissionDetected` as blocks, and always
sends a `true` detection. It leaves out `gfxMetrics` whose frame-timing fields are all
`null`. A changed `backStack` whose other tasks are unchanged carries only the current
task, marked `otherTasksUnchanged: true`, while the session record keeps every task. A
diff's `fields` change to one of these blocks updates the record, so a later full
response never omits a value the client last saw changed.

## Consequences

A client merges a `backStack` marked `otherTasksUnchanged` into the tasks it holds.
`observe`, internal calls and compaction-off responses keep every field.
