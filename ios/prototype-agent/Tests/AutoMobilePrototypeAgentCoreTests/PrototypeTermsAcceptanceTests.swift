@testable import AutoMobilePrototypeAgentCore
import Foundation
import XCTest

private final class FakeIntegerDefaults: PrototypeIntegerDefaults {
    var values: [String: Int] = [:]

    func integer(forKey defaultName: String) -> Int { values[defaultName] ?? 0 }

    func set(_ value: Int, forKey defaultName: String) { values[defaultName] = value }
}

final class PrototypeTermsAcceptanceTests: XCTestCase {
    func testStartsUnacceptedAndPersistsAcceptance() {
        let defaults = FakeIntegerDefaults()
        XCTAssertFalse(PrototypeTermsAcceptance(defaults: defaults).accepted)
        PrototypeTermsAcceptance(defaults: defaults).accept()
        XCTAssertTrue(PrototypeTermsAcceptance(defaults: defaults).accepted)
        XCTAssertEqual(defaults.values[PrototypeTermsAcceptance.key], PrototypeTermsOfUse.version)
    }

    func testNewerTermsVersionAsksAgain() {
        let defaults = FakeIntegerDefaults()
        PrototypeTermsAcceptance(defaults: defaults, version: 1).accept()
        let newer = PrototypeTermsAcceptance(defaults: defaults, version: 2)
        XCTAssertFalse(newer.accepted)
        newer.accept()
        XCTAssertTrue(PrototypeTermsAcceptance(defaults: defaults, version: 1).accepted)
    }

    func testTermsURLIsTheDocsSitePage() {
        XCTAssertEqual(
            PrototypeTermsOfUse.url.absoluteString, "https://kaeawc.github.io/auto-mobile/protoviewer/terms/"
        )
    }
}
