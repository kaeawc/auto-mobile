@testable import AutoMobilePrototypeAgentCore
import XCTest

/// Models UIKit: which schemes an installed app opens, and whether a view controller can present.
@MainActor
private final class FakeLinkOpener: PrototypeLinkOpener {
    var handledSchemes: Set<String> = ["http", "https", "maps", "sms"]
    var canPresent = true
    private(set) var external: [URL] = []
    private(set) var inApp: [URL] = []

    func openExternally(_ url: URL) async -> Bool {
        guard handledSchemes.contains(url.scheme ?? "") else { return false }
        external.append(url)
        return true
    }

    func presentInApp(_ url: URL) -> Bool {
        guard canPresent else { return false }
        inApp.append(url)
        return true
    }
}

@MainActor
private final class RegistryServices: PrototypeConnectivitySource, PrototypeSettingsURLOpener {
    func start(_: @escaping @MainActor @Sendable (PrototypeConnectivityReading) -> Void) {}
    func stop() {}
    var appSettingsURL: URL? { nil }
    var notificationSettingsURL: URL? { nil }
    func open(_: URL) async -> Bool { false }
}

@MainActor
final class PrototypeLinksRuntimeTests: XCTestCase {
    private func open(_ module: PrototypeLinksModule, _ url: String, mode: String? = nil) async
        -> PlatformCallResult
    {
        var args: [String: JSONValue] = ["url": .string(url)]
        if let mode { args["mode"] = .string(mode) }
        return await module.call(PlatformCall(callId: "c", call: "links.open", args: args))
    }

    private func result(_ outcome: String, _ url: String, _ mode: String) -> PlatformCallResult {
        .success(.object(["outcome": .string(outcome), "url": .string(url), "mode": .string(mode)]))
    }

    func testWebUrlsOpenInAppByDefaultAndInInAppMode() async {
        let opener = FakeLinkOpener()
        let module = PrototypeLinksModule(opener: opener)
        let auto = await open(module, "https://example.com")
        XCTAssertEqual(auto, result("opened", "https://example.com", "inApp"))
        let inApp = await open(module, "http://example.com", mode: "inApp")
        XCTAssertEqual(inApp, result("opened", "http://example.com", "inApp"))
        XCTAssertEqual(opener.inApp.count, 2)
        XCTAssertTrue(opener.external.isEmpty)
    }

    func testExternalModeAndNonWebSchemesOpenExternally() async {
        let opener = FakeLinkOpener()
        let module = PrototypeLinksModule(opener: opener)
        let web = await open(module, "https://example.com", mode: "external")
        XCTAssertEqual(web, result("opened", "https://example.com", "external"))
        let maps = await open(module, "maps://?q=coffee")
        XCTAssertEqual(maps, result("opened", "maps://?q=coffee", "external"))
        XCTAssertTrue(opener.inApp.isEmpty)
        XCTAssertEqual(opener.external.count, 2)
    }

    func testNoPresenterFallsBackToExternalAndReportsItOnlyForInApp() async {
        let opener = FakeLinkOpener()
        opener.canPresent = false
        let module = PrototypeLinksModule(opener: opener)
        let inApp = await open(module, "https://example.com", mode: "inApp")
        XCTAssertEqual(inApp, result("fallback", "https://example.com", "external"))
        XCTAssertEqual(opener.external.map(\.absoluteString), ["https://example.com"])
        let auto = await open(module, "https://example.com")
        XCTAssertEqual(auto, result("opened", "https://example.com", "external"))
    }

    func testWithoutAnInAppBrowserWebUrlsOpenExternally() async {
        let opener = FakeLinkOpener()
        let module = PrototypeLinksModule(opener: opener, inAppBrowser: false)
        let auto = await open(module, "https://example.com")
        XCTAssertEqual(auto, result("opened", "https://example.com", "external"))
        let inApp = await open(module, "https://example.com/a", mode: "inApp")
        XCTAssertEqual(inApp, result("fallback", "https://example.com/a", "external"))
        XCTAssertTrue(opener.inApp.isEmpty)
        XCTAssertEqual(opener.external.count, 2)
    }

    func testSystemModulesPassTheInAppChoiceToLinks() async {
        for inAppLinks in [true, false] {
            let opener = FakeLinkOpener()
            let services = RegistryServices()
            let registry = PrototypePlatformRegistry.systemModules(
                clipboard: FakePrototypeClipboard(), connectivity: services, links: opener, inAppLinks: inAppLinks,
                settings: services
            )
            _ = await registry.modules["links"]?.call(
                PlatformCall(callId: "c", call: "links.open", args: ["url": .string("https://example.com")])
            )
            XCTAssertEqual(opener.inApp.count, inAppLinks ? 1 : 0)
        }
    }

    func testAnUnhandledSchemeIsUnavailable() async {
        let module = PrototypeLinksModule(opener: FakeLinkOpener())
        let phone = await open(module, "tel:+15551234567")
        XCTAssertEqual(phone, .failure(.unavailable, "No installed app opens tel links"))
    }

    func testTheResultUrlIsCutAndBadArgumentsOpenNothing() async {
        let opener = FakeLinkOpener()
        let module = PrototypeLinksModule(opener: opener)
        let long = "https://example.com/" + String(repeating: "x", count: 3000)
        let cut = await open(module, long, mode: "external")
        XCTAssertEqual(cut, result("opened", String(long.prefix(2048)), "external"))
        let missing = await module.call(PlatformCall(callId: "c", call: "links.open", args: [:]))
        XCTAssertEqual(missing, .failure(.invalidArgs, "url is required"))
        let mode = await open(module, "https://example.com", mode: "popup")
        XCTAssertEqual(mode, .failure(.invalidArgs, "mode must be external, inApp or auto"))
        let unknown = await module.call(PlatformCall(callId: "c", call: "links.close", args: [:]))
        XCTAssertEqual(unknown, .failure(.unsupported, "Unknown call"))
        let hostless = await open(module, "https:example.com")
        XCTAssertEqual(hostless, .failure(.invalidArgs, "url must include a host for http or https links"))
        XCTAssertEqual(opener.external.count, 1)
    }
}
