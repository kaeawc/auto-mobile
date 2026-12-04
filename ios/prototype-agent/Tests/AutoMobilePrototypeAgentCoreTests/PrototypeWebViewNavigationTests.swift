@testable import AutoMobilePrototypeAgentCore
import Foundation
import XCTest

final class PrototypeWebViewNavigationTests: XCTestCase {
    @MainActor
    func testBlockedInitialLoadAndSubframe() async throws {
        let page = FakeWebPage()
        let probe = try NavigationProbe(page: page)
        await probe.navigation.prepare { _ in }
        probe.navigation.load("https://other.com")
        XCTAssertTrue(page.loads.isEmpty)
        XCTAssertEqual(probe.status, "blocked")
        XCTAssertEqual(probe.lastActionURL, "page https://other.com")

        XCTAssertFalse(probe.navigation.permits("http://example.com", mainFrame: false))
        XCTAssertEqual(probe.updates.count, 1)
    }

    @MainActor
    func testPinnedPageFollowsNoLinkAndLoadsNoSubframeInsideItsOrigins() async throws {
        let page = FakeWebPage()
        let probe = try NavigationProbe(page: page, pinned: true)
        await probe.navigation.prepare { _ in }
        probe.navigation.load("https://example.com/")
        XCTAssertEqual(page.loads.map(\.absoluteString), ["https://example.com/"])
        XCTAssertTrue(probe.navigation.permits("https://example.com/", mainFrame: true))
        XCTAssertFalse(probe.navigation.permits("https://example.com/frame", mainFrame: false))
        XCTAssertEqual(probe.status, "loading", "a refused subframe publishes nothing")

        let link = "https://example.com/elsewhere"
        XCTAssertFalse(probe.navigation.permits(link, mainFrame: true, newAttempt: true, followed: true))
        XCTAssertEqual(probe.status, "blocked")
        XCTAssertEqual(probe.lastActionURL, "page \(link)")
        XCTAssertEqual(page.loads.count, 1)
    }

    @MainActor
    func testUnpinnedPageFollowsLinksAndSubframesInsideItsOrigins() async throws {
        let page = FakeWebPage()
        let probe = try NavigationProbe(page: page)
        await probe.navigation.prepare { _ in }
        probe.navigation.load("https://example.com/")
        XCTAssertTrue(probe.navigation.permits("https://example.com/frame", mainFrame: false))
        XCTAssertTrue(probe.navigation.permits(
            "https://example.com/elsewhere", mainFrame: true, newAttempt: true, followed: true
        ))
        XCTAssertEqual(probe.status, "loading")
    }

    func testOnlyAFragmentOfTheCurrentDocumentIsTheSameDocument() {
        let page = "https://example.com/a?q=1"
        XCTAssertTrue(PrototypeWebViewNavigation.sameDocument("\(page)#top", current: page))
        XCTAssertTrue(PrototypeWebViewNavigation.sameDocument("\(page)#b", current: "\(page)#a"))
        XCTAssertFalse(PrototypeWebViewNavigation.sameDocument("https://example.com/b#top", current: page))
        XCTAssertFalse(PrototypeWebViewNavigation.sameDocument("\(page)#top", current: nil))
    }

    func testOnlyAFragmentLinkIsExemptFromFollowing() {
        let page = "https://example.com/a"
        let nav = PrototypeWebViewNavigation.self
        XCTAssertFalse(nav.followed("\(page)#top", current: page, link: true, form: false))
        XCTAssertTrue(nav.followed("https://example.com/b", current: page, link: true, form: false))
        XCTAssertTrue(nav.followed(page, current: page, link: false, form: true))
        XCTAssertTrue(nav.followed("\(page)#top", current: page, link: false, form: true))
        XCTAssertFalse(nav.followed("https://example.com/b", current: page, link: false, form: false))
    }

    @MainActor
    func testPresentationKeepsTheWebViewModulePinned() {
        for pinned in [false, true] {
            let presentation = PrototypePlatformRegistry(modules: [PrototypeWebViewModule(pinned: pinned)])
                .forPresentation()
            XCTAssertEqual((presentation.modules["webview"] as? PrototypeWebViewModule)?.pinned, pinned)
        }
    }

    @MainActor
    func testRedirectsAreCheckedAndCancellationPreservesBlockedState() async throws {
        for target in ["https://other.com/redirect", "http://example.com/downgrade"] {
            let page = FakeWebPage()
            let probe = try NavigationProbe(page: page)
            await probe.navigation.prepare { _ in }
            probe.navigation.load("https://example.com/")
            XCTAssertEqual(page.loads.map(\.absoluteString), ["https://example.com/"])
            XCTAssertEqual(probe.status, "loading")
            XCTAssertFalse(probe.navigation.permits(target, mainFrame: true))
            probe.navigation.failed(url: target)
            probe.navigation.finished("https://example.com/")
            XCTAssertEqual(probe.updates.count, 2)
            XCTAssertEqual(probe.status, "blocked")
            XCTAssertEqual(probe.lastActionURL, "page \(target)")
        }
    }

    @MainActor
    func testOversizedPageTitleIsBoundedBeforeItIsWritten() async throws {
        let page = FakeWebPage()
        let probe = try NavigationProbe(page: page)
        await probe.navigation.prepare { _ in }
        probe.navigation.load("https://example.com/")
        page.title = String(repeating: "t", count: 256_000)
        probe.navigation.finished("https://example.com/article")
        let title = probe.updates.last?.writes.first(where: { $0.0 == "title" })?.1
        XCTAssertEqual(title, .string(String(repeating: "t", count: 256)))
    }

    @MainActor
    func testAllowedFinishPublishesStateAndAction() async throws {
        let page = FakeWebPage()
        let probe = try NavigationProbe(page: page)
        await probe.navigation.prepare { _ in }
        probe.navigation.load("https://example.com/")
        page.title = "Article"
        page.canGoBack = true
        probe.navigation.finished("https://example.com/article")
        XCTAssertEqual(probe.status, "loaded")
        XCTAssertEqual(probe.updates.last?.writes.first(where: { $0.0 == "title" })?.1, .string("Article"))
        XCTAssertEqual(probe.updates.last?.writes.first(where: { $0.0 == "back" })?.1, .bool(true))
        XCTAssertEqual(probe.lastActionURL, "page https://example.com/article")
    }

    @MainActor
    func testTitleSetAfterFinishIsWrittenOnceTheTitleChanges() async throws {
        let page = FakeWebPage()
        let probe = try NavigationProbe(page: page)
        await probe.navigation.prepare { _ in }
        probe.navigation.load("https://example.com/")
        probe.navigation.titleChanged()
        XCTAssertEqual(probe.updates.count, 1, "no title is written before the page has loaded")
        probe.navigation.finished("https://example.com/")
        XCTAssertEqual(probe.updates.last?.writes.first(where: { $0.0 == "title" })?.1, .string(""))
        page.title = "Example Domain"
        probe.navigation.titleChanged()
        XCTAssertEqual(probe.updates.last?.writes.map(\.0), ["title"])
        XCTAssertEqual(probe.updates.last?.writes.first?.1, .string("Example Domain"))
        XCTAssertTrue(probe.updates.last?.actions.isEmpty ?? false)
        let count = probe.updates.count
        probe.navigation.titleChanged()
        XCTAssertEqual(probe.updates.count, count, "an unchanged title is not written again")
    }

    @MainActor
    func testRuleCompilationFailureCannotLoad() async throws {
        enum CompilationError: Error { case badRules }
        let page = FakeWebPage()
        let probe = try NavigationProbe(page: page)
        await probe.navigation.prepare { _ in throw CompilationError.badRules }
        probe.navigation.load("https://example.com/")
        XCTAssertTrue(page.loads.isEmpty)
        XCTAssertEqual(probe.status, "error")
    }

    @MainActor
    func testPlatformCallsRouteOnlyToAttachedNodeInTheirPresentation() async {
        let root = PrototypePlatformRegistry(modules: [PrototypeWebViewModule()])
        let first = root.forPresentation()
        let second = root.forPresentation()
        guard let module = first.modules["webview"] as? PrototypeWebViewModule,
              let other = second.modules["webview"] as? PrototypeWebViewModule
        else { return XCTFail("Missing presentation modules") }
        let page = FakeWebPage()
        page.canGoBack = true
        module.attach("page", page: page)
        let back = PlatformCall(callId: "1", call: "webview.back", args: ["node": .string("page")])
        let reload = PlatformCall(callId: "2", call: "webview.reload", args: ["node": .string("page")])
        let missing = await other.call(reload)
        let backResult = await module.call(back)
        let reloadResult = await module.call(reload)
        XCTAssertEqual(missing, .failure(.unavailable, "Web view is not attached"))
        XCTAssertEqual(backResult, .success(.null))
        XCTAssertEqual(reloadResult, .success(.null))
        XCTAssertEqual(page.backCalls, 1)
        XCTAssertEqual(page.reloadCalls, 1)
        module.detach("page", page: page)
        let detached = await module.call(reload)
        XCTAssertEqual(detached, missing)
    }

    func testRendererDoesNotInstallAScriptBridge() throws {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/AutoMobilePrototypeAgent")
        let webSources = try FileManager.default.contentsOfDirectory(at: sources, includingPropertiesForKeys: nil)
            .filter { $0.lastPathComponent.hasPrefix("PrototypeWebView") && $0.pathExtension == "swift" }
        XCTAssertFalse(webSources.isEmpty)
        for source in webSources + [sources.appendingPathComponent("PrototypeRenderer.swift")] {
            let code = try String(contentsOf: source, encoding: .utf8)
            for token in [
                "evaluateJavaScript", "WKUserScript", "addUserScript", "add(_:name:)", "WKScriptMessageHandler",
            ] {
                XCTAssertFalse(code.contains(token), "\(source.lastPathComponent): \(token)")
            }
            XCTAssertNil(code.range(of: #"\.add\s*\([^)]*,\s*name\s*:"#, options: .regularExpression))
        }
    }
}

@MainActor
private final class FakeWebPage: PrototypeWebPage {
    var canGoBack = false
    var title: String?
    var loads: [URL] = []
    var backCalls = 0
    var reloadCalls = 0

    func loadPage(_ url: URL) { loads.append(url) }
    func backPage() { backCalls += 1 }
    func reloadPage() { reloadCalls += 1 }
}

@MainActor
private final class NavigationProbe {
    let node: PrototypeNode
    let page: FakeWebPage
    private(set) var updates: [PrototypeWebViewNavigation.Update] = []
    private let pinned: Bool
    lazy var navigation = PrototypeWebViewNavigation(node: node, page: page, pinned: pinned) { [weak self] update in
        self?.updates.append(update)
    }

    var status: String? { updates.last?.writes.first(where: { $0.0 == "status" })?.1.stringValue }
    var lastActionURL: String? { updates.last?.actions.first?.payload?.stringValue }

    init(page: FakeWebPage, pinned: Bool = false) throws {
        self.page = page
        self.pinned = pinned
        node = try JSONDecoder().decode(PrototypeNode.self, from: Data("""
        {
          "type": "webView", "url": "https://example.com/", "allowedOrigins": ["https://example.com"],
          "navigationStateKey": "status", "titleKey": "title", "canGoBackKey": "back",
          "onBlockedNavigation": [{"type": "emit", "name": "blocked", "payload": "page {url}"}],
          "onNavigate": [{"type": "emit", "name": "loaded", "payload": "page {url}"}]
        }
        """.utf8))
    }
}
