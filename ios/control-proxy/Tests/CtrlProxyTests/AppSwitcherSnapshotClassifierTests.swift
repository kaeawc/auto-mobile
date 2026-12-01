@testable import CtrlProxy
import Foundation
import XCTest

final class AppSwitcherSnapshotClassifierTests: XCTestCase {
    private func snapshots(_ name: String) throws -> [AppSwitcherSnapshotClassifier.ElementSnapshot] {
        let url = try XCTUnwrap(Bundle.module.url(
            forResource: name, withExtension: "txt", subdirectory: "Fixtures/recent-apps"
        ))
        let dump = try String(contentsOf: url, encoding: .utf8)
        // XCUIApplication.debugDescription is captured text, not an owned structured schema.
        let pattern =
            #"\{\{([-\d.]+), ([-\d.]+)\}, \{([-\d.]+), ([-\d.]+)\}\}.*identifier: '([^']+)'(?:, label: '[^']*')?(?:, value: (.*))?"#
        let regex = try NSRegularExpression(pattern: pattern)
        return try dump.split(separator: "\n").compactMap { line in
            let text = String(line)
            guard let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else {
                return nil
            }
            func group(_ index: Int) -> String? {
                guard let range = Range(match.range(at: index), in: text) else { return nil }
                return String(text[range])
            }
            let numbers = try (1 ... 4).map { try XCTUnwrap(Double(XCTUnwrap(group($0)))) }
            return try AppSwitcherSnapshotClassifier.ElementSnapshot(
                identifier: XCTUnwrap(group(5)),
                frame: CGRect(x: numbers[0], y: numbers[1], width: numbers[2], height: numbers[3]),
                value: group(6)
            )
        }
    }

    func testCapturedForegroundAppsAreNotTheSwitcher() throws {
        for name in ["ios26_5-safari-foreground-no-switcher", "ios27_0-safari-foreground-no-switcher"] {
            let elements = try snapshots(name)
            XCTAssertTrue(elements.contains { $0.identifier == "AppSwitcherContentView" })
            XCTAssertTrue(elements.contains { $0.identifier.hasPrefix("card:") })
            XCTAssertFalse(AppSwitcherSnapshotClassifier.isVisible(elements, isPad: false), name)
        }
    }

    func testCapturedOpenSwitchersAreVisible() throws {
        for name in ["ios26_5-safari-switcher-open", "ios27_0-safari-switcher-open"] {
            let elements = try snapshots(name)
            XCTAssertTrue(elements.contains { $0.identifier.hasPrefix("card:") && $0.value == "Active" })
            XCTAssertTrue(AppSwitcherSnapshotClassifier.isVisible(elements, isPad: false), name)
        }
    }

    func testCapturedHomeScreenIsNotTheSwitcher() throws {
        let elements = try snapshots("ios27_0-home-screen-no-switcher")
        XCTAssertFalse(AppSwitcherSnapshotClassifier.isVisible(elements, isPad: false))
    }

    func testIPhoneSwitcherCardsWithoutValueAreVisible() throws {
        // #19490: on an iPhone 27.2 simulator the runner reads the open switcher's cards with no value.
        for name in ["ios26_5-safari-switcher-open", "ios27_0-safari-switcher-open"] {
            let elements = try snapshots(name).map {
                AppSwitcherSnapshotClassifier.ElementSnapshot(identifier: $0.identifier, frame: $0.frame, value: nil)
            }
            XCTAssertTrue(AppSwitcherSnapshotClassifier.isVisible(elements, isPad: false), name)
        }
    }

    func testIPadFloatingWindowWithoutValueIsNotTheSwitcher() throws {
        // The valueless-card rule still holds on iPad, where a floating window keeps a scaled card.
        let elements = try snapshots("ios27_2-ipad-windowed-files-floating-focused")
        XCTAssertTrue(elements.contains { $0.identifier.hasPrefix("card:") && $0.value == nil })
        XCTAssertFalse(AppSwitcherSnapshotClassifier.isVisible(elements, isPad: true))
    }

    func testEmptyAndScaledCardWithoutContentViewAreNotVisible() throws {
        XCTAssertFalse(AppSwitcherSnapshotClassifier.isVisible([], isPad: false))
        let cards = try snapshots("ios27_0-safari-switcher-open").filter { $0.identifier.hasPrefix("card:") }
        XCTAssertFalse(cards.isEmpty)
        XCTAssertFalse(AppSwitcherSnapshotClassifier.isVisible(cards, isPad: false))
    }

    func testCapturedParkedIPadWindowIsNotTheSwitcher() throws {
        // #18828: the parked window's card is scaled like a switcher card but reports Stashed.
        let elements = try snapshots("ios27_2-ipad-windowed-files-parked-after-home")
        XCTAssertTrue(elements.contains { $0.identifier.hasPrefix("card:") && $0.value == "Stashed" })
        XCTAssertFalse(AppSwitcherSnapshotClassifier.isVisible(elements, isPad: true))
        let active = elements.map {
            AppSwitcherSnapshotClassifier.ElementSnapshot(identifier: $0.identifier, frame: $0.frame, value: "Active")
        }
        XCTAssertTrue(AppSwitcherSnapshotClassifier.isVisible(active, isPad: true))
    }

    func testCapturedStageManagerStripIsNotTheSwitcher() throws {
        // #19455: Stage Manager strip cards are scaled and Active like switcher cards.
        for name in [
            "ios27_2-ipad-stage-manager-files-focused",
            "ios27_2-ipad-stage-manager-reminders-focused",
            "ios27_2-ipad-stage-manager-strip-no-switcher",
            "ios27_2-ipad-windowed-files-floating-focused",
        ] {
            XCTAssertFalse(try AppSwitcherSnapshotClassifier.isVisible(snapshots(name), isPad: true), name)
        }
    }

    func testCapturedStageManagerStripCardsAloneHideTheSwitcher() throws {
        // On the device every card, the inset stage card included, reports Active.
        let elements = try snapshots("ios27_2-ipad-stage-manager-strip-no-switcher")
        XCTAssertTrue(elements.filter { $0.identifier.hasPrefix("card:") }.allSatisfy { $0.value == "Active" })
        XCTAssertFalse(AppSwitcherSnapshotClassifier.isVisible(elements, isPad: true))
        let withoutStrip = elements.filter { $0.frame.width >= 100 || !$0.identifier.hasPrefix("card:") }
        XCTAssertTrue(AppSwitcherSnapshotClassifier.isVisible(withoutStrip, isPad: true))
    }

    func testCapturedStageManagerSwitcherIsVisible() throws {
        // Opening the switcher in Stage Manager moves the strip cards partly off screen.
        let elements = try snapshots("ios27_2-ipad-stage-manager-switcher-open")
        XCTAssertTrue(elements.filter { $0.identifier.hasPrefix("card:") }.allSatisfy { $0.value == "Active" })
        XCTAssertTrue(AppSwitcherSnapshotClassifier.isVisible(elements, isPad: true))
    }

    func testCapturedHomeScreensShowTheIconList() throws {
        // #18828: Home parks the floating iPad window, which stays .runningForeground.
        for name in ["ios27_0-home-screen-no-switcher", "ios27_2-ipad-windowed-files-parked-after-home"] {
            XCTAssertTrue(try SpringBoardHomeScreenClassifier.isShowing(snapshots(name)), name)
        }
    }

    func testCapturedForegroundAppsAndSwitchersHideTheIconList() throws {
        for name in [
            "ios26_5-safari-foreground-no-switcher",
            "ios27_0-safari-foreground-no-switcher",
            "ios26_5-safari-switcher-open",
            "ios27_0-safari-switcher-open",
            "ios27_2-ipad-windowed-files-floating-focused",
        ] {
            XCTAssertFalse(try SpringBoardHomeScreenClassifier.isShowing(snapshots(name)), name)
        }
    }

    func testZeroSizedIconListIsNotTheHomeScreen() {
        let iconList = AppSwitcherSnapshotClassifier.ElementSnapshot(
            identifier: SpringBoardHomeScreenClassifier.iconListIdentifier, frame: .zero, value: nil
        )
        XCTAssertFalse(SpringBoardHomeScreenClassifier.isShowing([iconList]))
    }

    func testActiveValueAloneCannotVerifyAFullScreenCard() throws {
        let elements = try snapshots("ios27_0-safari-foreground-no-switcher").map {
            AppSwitcherSnapshotClassifier.ElementSnapshot(identifier: $0.identifier, frame: $0.frame, value: "Active")
        }
        XCTAssertFalse(AppSwitcherSnapshotClassifier.isVisible(elements, isPad: false))
    }
}
