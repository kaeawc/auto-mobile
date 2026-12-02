import OSLog
import SwiftUI

extension PrototypePlatformRegistry {
    /// A store build has no free web browsing (#19512): each web view stays on the URL its spec
    /// authored, and `links.open` opens web URLs in Safari instead of an in-app browser. Dev builds
    /// (DEBUG or the cleartext opt-in, which takes the `.dev` bundle ID) keep both.
    #if DEBUG || PROTOVIEWER_ALLOW_CLEARTEXT
        static let restrictsWebAccess = false
    #else
        static let restrictsWebAccess = true
    #endif

    static let viewer = makeSystemRegistry(
        webView: PrototypeWebViewModule(pinned: restrictsWebAccess),
        inAppLinks: !restrictsWebAccess
    )

    /// One list for import checks, MCP reports and rendering: the web view module plus
    /// delivery-derived capabilities such as `prototype_links_v1`. Hook delegates first.
    @MainActor static var viewerReportCapabilities: [String] {
        Set(PrototypeInboundLinkSchemes.rendererCapabilities(
            registry: viewer.capabilities.filter { $0 == PrototypeWebViewModule.capabilityName },
            delivery: PrototypeURLDelivery.capabilities
        )).sorted()
    }
}

let libraryLog = Logger(subsystem: "dev.jasonpearson.automobile.protoviewer", category: "library")

@main
@MainActor
struct ProtoViewerApp: App {
    @State private var networkSwitch = PrototypeLibraryNetworkSwitch()
    private let library: Result<(PrototypeLibraryStore, PrototypeLibraryImportService, PrototypeMcpInbox), Error>

    init() {
        PrototypeURLDelivery.hookExistingDelegates()
        library = Result {
            let support = try FileManager.default.url(
                for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
            ).appendingPathComponent("ProtoViewer", isDirectory: true)
            let root = support.appendingPathComponent("library", isDirectory: true)
            let storage = support.appendingPathComponent("storage", isDirectory: true)
            let inbox = try FileManager.default.url(
                for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true
            ).appendingPathComponent("Inbox", isDirectory: true)
            let capabilities = PrototypePlatformRegistry.viewerReportCapabilities
            let supported = Set(capabilities)
            let store = try PrototypeLibraryStore(
                root: root, storageRoot: storage, blocklist: PrototypeDefaultsContentBlocklist(),
                supportedCapabilities: supported,
                secureStorage: PrototypePlatformRegistry.system.secureStorage
            )
            // Retry deletes of hidden content that failed earlier, so it never holds library quota.
            do { try store.purgeHidden() }
            catch { libraryLog.error("Hidden content purge failed: \(error.localizedDescription, privacy: .public)") }
            PrototypeLibraryStartupCleanup(
                exporter: PrototypeLibraryExporter(store: store), inbox: PrototypeLibraryInbox(root: inbox)
            ).run { libraryLog.error("\($0, privacy: .public)") }
            let imports = PrototypeLibraryImportService(
                root: root, storageRoot: storage, inbox: inbox, supportedCapabilities: supported
            ) {
                libraryLog.error("\($0, privacy: .public)")
            }
            let report = Bundle.main.infoDictionary.flatMap {
                PrototypeMcpCapabilitiesReport(info: $0, capabilities: capabilities)
            }
            let mcp = PrototypeMcpInbox(
                root: support.appendingPathComponent("mcp", isDirectory: true), libraryRoot: root, storageRoot: storage,
                supportedCapabilities: supported,
                report: report
            ) {
                libraryLog.warning("\($0, privacy: .private)")
            }
            Task {
                do { try await mcp.ensureDirectories() }
                catch {
                    libraryLog
                        .warning("Cannot create MCP directories: \(error.localizedDescription, privacy: .private)")
                }
                // Drop results and pushed bundles whose host request is long over (#13621).
                await mcp.sweepOrphans()
            }
            return (store, imports, mcp)
        }
    }

    var body: some Scene {
        WindowGroup {
            switch library {
            case let .success((store, imports, mcp)):
                LibraryView(store: store, importService: imports, mcpInbox: mcp, networkSwitch: networkSwitch)
            case let .failure(error): LibraryErrorView(error: error)
            }
        }
    }
}

struct LibraryErrorView: View {
    let error: Error

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("Unable to open prototype").font(.headline).accessibilityAddTraits(.isHeader)
                if let failure = error as? PrototypeLibraryFailure {
                    Text(failure.path).font(.system(.body, design: .monospaced))
                    Text(failure.message)
                } else {
                    Text(error.localizedDescription)
                }
            }
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
            .readableContentWidth()
        }
    }
}
