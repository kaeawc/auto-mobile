import Foundation
import XCTest

@testable import CtrlProxy

/// The bridge-driven gesture paths compile only for iOS, so a macOS test host
/// cannot execute them. Keep this source guard close to the extracted pure
/// tests so the availability signal cannot be silently disconnected. See #3985.
///
/// Mirrors `CtrlProxyTests.GesturePerformerSymbolsUnavailableWiringTests`; reads the
/// implementation's `Sources/CtrlProxy/GesturePerformer*.swift`. The ported `pinch`/
/// `multiFingerSwipe` keep the same bridge-availability wiring, so the same substring
/// ordering must hold.
final class GesturePerformerSymbolsUnavailableWiringTests: XCTestCase {
    func testPerformTapUsesDisplayGestureFactoryWithRequestedPressDuration() throws {
        let tap = try gesturePerformerFunction(named: "performTap(")
        let factory = try XCTUnwrap(tap.range(of: "let factory = try DisplayGestureFactory("))
        let delivery = try XCTUnwrap(tap.range(of: "try factory.deliver("))

        XCTAssertLessThan(factory.lowerBound, delivery.lowerBound)
        XCTAssertTrue(tap.contains("start: GesturePoint(x: x, y: y), press: duration, forced: forced"))
        XCTAssertFalse(tap.contains("GestureCoordinateFactory("))
    }

    func testPinchRoutesBridgeAvailabilitySignalToFallback() throws {
        let pinch = try gesturePerformerFunction(named: "pinch(")

        let bridgeArgument = try XCTUnwrap(pinch.range(of: "&symbolsUnavailable"))
        let availabilityGuard = try XCTUnwrap(pinch.range(of: "guard symbolsUnavailable.boolValue else"))
        let fallback = try XCTUnwrap(pinch.range(of: "PinchFallback.parameters("))

        XCTAssertLessThan(
            bridgeArgument.lowerBound,
            availabilityGuard.lowerBound,
            "pinch must consume the bridge's symbolsUnavailable out-parameter"
        )
        XCTAssertLessThan(
            availabilityGuard.lowerBound,
            fallback.lowerBound,
            "only unavailable private symbols may route pinch through PinchFallback"
        )
    }

    func testMultiFingerSwipeRoutesBridgeAvailabilitySignalToDiagnostics() throws {
        let multiFingerSwipe = try gesturePerformerFunction(named: "multiFingerSwipe(")

        let bridgeArgument = try XCTUnwrap(multiFingerSwipe.range(of: "&symbolsUnavailable"))
        let diagnosticsArgument = try XCTUnwrap(
            multiFingerSwipe.range(of: "symbolsUnavailable: symbolsUnavailable.boolValue")
        )
        let diagnostics = try XCTUnwrap(
            multiFingerSwipe.range(of: "MultiFingerSwipeDiagnostics.failureMessage(")
        )

        XCTAssertLessThan(
            bridgeArgument.lowerBound,
            diagnosticsArgument.lowerBound,
            "multiFingerSwipe must pass the bridge's symbolsUnavailable out-parameter to diagnostics"
        )
        XCTAssertLessThan(
            diagnostics.lowerBound,
            diagnosticsArgument.lowerBound,
            "symbolsUnavailable must be an argument to MultiFingerSwipeDiagnostics.failureMessage"
        )
    }

    func testImeActionRequiresKeyboardFocusBeforeDispatch() throws {
        let imeAction = try gesturePerformerFunction(named: "performImeAction(")
        let focusGuard = try XCTUnwrap(imeAction.range(of: "try requireKeyboardFocus("))
        let dispatch = try XCTUnwrap(imeAction.range(of: "switch action.lowercased()"))

        XCTAssertLessThan(
            focusGuard.lowerBound,
            dispatch.lowerBound,
            "IME actions must require keyboard focus before dispatch"
        )
    }

    func testPressKeyRequiresKeyboardFocusBeforeSynthesis() throws {
        let pressKey = try gesturePerformerFunction(named: "performPressKey(")
        XCTAssertTrue(pressKey.contains("async throws"))
        // Destructive-key confirmation and plain horizontal arrows live in helpers that
        // performPressKey delegates to; the wiring must hold through them.
        XCTAssertTrue(pressKey.contains("return try await confirmDestructiveKeyOutcome("))
        XCTAssertTrue(pressKey.contains("return try performPlainHorizontalArrow("))
        let destructive = try gesturePerformerFunction(named: "confirmDestructiveKeyOutcome(")
        XCTAssertTrue(destructive.contains("try await KeyboardWait.destructivePostCondition("))
        let horizontalArrow = try gesturePerformerFunction(named: "performPlainHorizontalArrow(")
        XCTAssertTrue(horizontalArrow.contains("GesturePerformer.performHorizontalArrow("))
        XCTAssertTrue(horizontalArrow.contains("clock: keyboardClock, key: normalizedKey"))
        let focusGuard = try XCTUnwrap(pressKey.range(of: "requireKeyboardFocus("))
        let keyPressFocus = try XCTUnwrap(pressKey.range(of: "forKeyPress: true"))
        let synthesis = try XCTUnwrap(pressKey.range(of: "app.typeKey(keyboardKey, modifierFlags: modifierFlags)"))
        // The one exemption is a simulator letter+modifier chord (#18908): a system shortcut
        // sent as hardware-keyboard HID that returns early, needing no focused field. Every
        // other key still takes the focus-guarded XCUITest path below.
        let simulatorGate = try XCTUnwrap(pressKey.range(of: "#if targetEnvironment(simulator)"))
        let chordMatch = try XCTUnwrap(pressKey.range(of: "GesturePerformer.letterChordUsages("))
        let chordEnd = try XCTUnwrap(pressKey.range(of: "#endif", range: chordMatch.upperBound ..< pressKey.endIndex))
        let chordBlock = pressKey[simulatorGate.lowerBound ..< chordEnd.upperBound]
        XCTAssertTrue(chordBlock.contains("try await pressKeyboardChordViaHID(usages: usages, key: key)"))
        // Cmd+H must be verified by the home screen appearing, never trusted from the dispatch (#19062).
        XCTAssertTrue(chordBlock.contains("GesturePerformer.isHomeChord(usages)"))
        XCTAssertTrue(chordBlock.contains("SpringBoardHomeScreenDetector.isShowing(in: springboard)"))
        // The icon list alone passes on an iPhone Duo with an app in front (#19491).
        XCTAssertTrue(chordBlock.contains("GesturePerformer.homeChordReachedHome("))
        let previousApp = try XCTUnwrap(chordBlock.range(of: "let previousApp = elementLocator.foregroundBundleId"))
        let chordDispatch = try XCTUnwrap(chordBlock.range(of: "try await pressKeyboardChordViaHID("))
        XCTAssertLessThan(previousApp.lowerBound, chordDispatch.lowerBound)
        XCTAssertTrue(chordBlock.contains("GesturePerformer.homeChordNotDeliveredMessage"))
        XCTAssertTrue(chordBlock.contains("return nil"))
        XCTAssertLessThan(chordEnd.upperBound, focusGuard.lowerBound)

        XCTAssertFalse(
            pressKey[..<simulatorGate.lowerBound].contains("await "),
            "pressKey must not suspend before its first XCUITest dispatch"
        )
        XCTAssertFalse(
            pressKey[chordEnd.upperBound ..< synthesis.lowerBound].contains("await "),
            "pressKey must not suspend before its first XCUITest dispatch"
        )
        XCTAssertLessThan(focusGuard.lowerBound, keyPressFocus.lowerBound)
        XCTAssertLessThan(
            keyPressFocus.lowerBound,
            synthesis.lowerBound,
            "pressKey must require keyboard focus before synthesizing a key event"
        )
    }

    private func gesturePerformerFunction(named name: String) throws -> String {
        let packageRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let sourcesURL = packageRoot.appendingPathComponent("Sources/CtrlProxy")
        let source = try XCTUnwrap(
            FileManager.default.contentsOfDirectory(atPath: sourcesURL.path)
                .filter { $0.hasPrefix("GesturePerformer") && $0.hasSuffix(".swift") && !$0.contains("NonIOSStub") }
                .sorted()
                .map { try String(contentsOf: sourcesURL.appendingPathComponent($0), encoding: .utf8) }
                .first { $0.contains("func " + name) }
        )
        let functionStart = try XCTUnwrap(source.range(of: "func " + name))
        let remainingSource = source[functionStart.upperBound...]
        let nextDeclaration = [
            remainingSource.range(of: "\n        public func ").map(\.lowerBound),
            remainingSource.range(of: "\n        private ").map(\.lowerBound),
            remainingSource.range(of: "\n        func ").map(\.lowerBound),
        ].compactMap { $0 }.min()
        let functionEnd = nextDeclaration ?? source.endIndex

        return String(source[functionStart.lowerBound ..< functionEnd])
    }
}
