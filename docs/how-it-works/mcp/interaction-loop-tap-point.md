# Tap point

Selector resolution for `tapOn` and other actions skips the
[interaction loop's](interaction-loop.md) visible-text check. This page covers where the tap lands
once a row is resolved.

## Covers

A row stays tappable while part of it is on screen and uncovered, whichever sources built its
label. The tap point lies in that part, away from the keyboard, application windows above the
row's window and AutoMobile's prototype windows.

For a row inside a scroll container, it also avoids controls drawn over the row in its own window.
iOS counts a control outside that container, or after the row inside it. Android counts a control
outside the container that comes after it in capture order, and only in captures with per-window
trees.

When covers leave no exposed point, the tap fails with a `no-visible-tap-area` error that names the
cover; the same check makes observe report that row `occluded`, with no affordances. A row with no
on-screen part fails with an error that says to scroll it into view.

## Android system bars

The status bar and a three-button navigation bar take every touch in their bands, even over an app
drawn edge to edge. The tap point of a row in an application window avoids them:

- A row partly under a bar is tapped in its part outside the bar.
- A row wholly under a bar fails with an error that names the bar.
- Only bars the capture's window-metrics insets report as visible count. Hidden bars, the gesture
  navigation bar and captures with only resource-derived insets leave the point unchanged.
- Rows in SystemUI, keyboard and overlay windows are not judged: their controls live in the bars.

AutoMobile's own prototype controls follow the same bands with a prototype-specific error that
names the safe-area fix.
