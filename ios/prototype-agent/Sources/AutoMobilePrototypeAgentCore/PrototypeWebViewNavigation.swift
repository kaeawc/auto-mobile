import Foundation

@MainActor
protocol PrototypeWebPage: AnyObject {
    var title: String? { get }
    var canGoBack: Bool { get }
    func loadPage(_ url: URL)
    func backPage()
    func reloadPage()
}

/// Navigation state and the authored interactions it emits. A pinned page stays on its authored URL:
/// it follows no link and loads no subframe, even inside allowedOrigins (#19512).
@MainActor
final class PrototypeWebViewNavigation {
    struct Update {
        let writes: [(String, JSONValue)]
        let actions: [PrototypeAction]
    }

    var node: PrototypeNode
    private weak var page: (any PrototypeWebPage)?
    private let pinned: Bool
    private let publish: (Update) -> Void
    private var ready = false
    private var loading = false
    private var blockedURL: String?
    /// The navigation state last published, and the title written with it.
    private var status: String?
    private var publishedTitle = ""

    init(
        node: PrototypeNode, page: any PrototypeWebPage, pinned: Bool = false,
        publish: @escaping (Update) -> Void
    ) {
        self.node = node
        self.page = page
        self.pinned = pinned
        self.publish = publish
    }

    func prepare(installRules: @MainActor (String) async throws -> Void) async {
        do {
            try await installRules(PrototypeWebViewPolicy.contentRules(allowedOrigins: node.webViewOrigins))
            ready = !Task.isCancelled
        } catch {
            if !Task.isCancelled { update("error") }
        }
    }

    func load(_ url: String) {
        guard ready else { return }
        loading = false
        blockedURL = nil
        guard permits(url, mainFrame: true), let address = URL(string: url) else { return }
        started(url)
        page?.loadPage(address)
    }

    /// `followed` marks a page-initiated navigation (a link tap or form submission).
    func permits(_ url: String, mainFrame: Bool, newAttempt: Bool = false, followed: Bool = false) -> Bool {
        guard ready else { return false }
        if mainFrame, newAttempt { blockedURL = nil }
        let pinnedOut = pinned && (followed || !mainFrame)
        if !pinnedOut, PrototypeWebViewPolicy.check(url, allowedOrigins: node.webViewOrigins) == .allow {
            return true
        }
        if mainFrame, blockedURL != url {
            blockedURL = url
            loading = false
            update("blocked", url: url, handlers: node.webViewOnBlockedNavigation)
        }
        return false
    }

    /// Whether `url` only moves to a fragment of the `current` document, which a pinned page allows.
    nonisolated static func sameDocument(_ url: String, current: String?) -> Bool {
        guard let current else { return false }
        return url.prefix { $0 != "#" } == current.prefix { $0 != "#" }
    }

    /// Whether a page-initiated navigation counts as followed. Only a link to a fragment of the
    /// current document is exempt: a form submitted to the current URL is still a followed navigation.
    nonisolated static func followed(_ url: String, current: String?, link: Bool, form: Bool) -> Bool {
        form || (link && !sameDocument(url, current: current))
    }

    func started(_ url: String) {
        guard permits(url, mainFrame: true), !loading else { return }
        blockedURL = nil
        loading = true
        update("loading")
    }

    func finished(_ url: String) {
        guard loading, permits(url, mainFrame: true) else { return }
        loading = false
        update("loaded", url: url, handlers: node.webViewOnNavigate)
    }

    func failed(url: String? = nil) {
        if let url, !permits(url, mainFrame: true) { return }
        guard blockedURL == nil else { return }
        loading = false
        update("error")
    }

    /// WebKit can set a page's title after the navigation finished, so a loaded page's title is
    /// written again whenever it changes (#19097). Nothing is written before the page has loaded.
    func titleChanged() {
        guard status == "loaded", let key = node.titleKey else { return }
        let title = Self.boundedTitle(page?.title ?? "")
        guard title != publishedTitle else { return }
        publishedTitle = title
        publish(.init(writes: [(key, .string(title))], actions: []))
    }

    private func update(_ status: String, url: String = "", handlers: [JSONValue] = []) {
        self.status = status
        publishedTitle = status == "loaded" ? Self.boundedTitle(page?.title ?? "") : ""
        let writes: [(String, JSONValue)] = [
            node.navigationStateKey.map { ($0, .string(status)) },
            node.titleKey.map { ($0, .string(publishedTitle)) },
            node.canGoBackKey.map { ($0, .bool(page?.canGoBack ?? false)) },
        ].compactMap { $0 }
        let actions: [PrototypeAction]
        if handlers.isEmpty {
            actions = []
        } else {
            let bound = JSONValue.array(handlers.map { Self.bindURL($0, url: url) })
            actions = (try? JSONDecoder().decode([PrototypeAction].self, from: JSONEncoder().encode(bound))) ?? []
        }
        publish(.init(writes: writes, actions: actions))
    }

    /// A page controls its title; an oversized one would push the state write past the spec size
    /// limit and lose the navigation outcome, so it is bounded before it is written.
    static let maxTitleLength = 256

    static func boundedTitle(_ title: String) -> String {
        String(title.prefix(maxTitleLength))
    }

    private static func bindURL(_ value: JSONValue, url: String) -> JSONValue {
        switch value {
        case let .object(fields): .object(fields.mapValues { bindURL($0, url: url) })
        case let .array(items): .array(items.map { bindURL($0, url: url) })
        case let .string(text): .string(text.replacingOccurrences(of: "{url}", with: url))
        default: value
        }
    }
}
