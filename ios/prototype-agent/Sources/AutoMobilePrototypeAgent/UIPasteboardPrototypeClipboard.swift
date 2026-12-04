#if canImport(UIKit)
    import UIKit

    @MainActor
    public final class UIPasteboardPrototypeClipboard: PrototypeClipboard {
        private let pasteboard: UIPasteboard
        private let now: () -> Date
        public init(pasteboard: UIPasteboard = .general, now: @escaping () -> Date = Date.init) {
            self.pasteboard = pasteboard
            self.now = now
        }

        public func copy(text: String, sensitive: Bool, label _: String?) {
            var options: [UIPasteboard.OptionsKey: Any] = [:]
            if sensitive {
                options[.localOnly] = true
                options[.expirationDate] = now().addingTimeInterval(60)
            }
            pasteboard.setItems([["public.utf8-plain-text": text]], options: options)
        }

        public var hasText: Bool { pasteboard.hasStrings }
        public func paste() async throws -> String {
            guard pasteboard.hasStrings else { return "" }
            guard let text = pasteboard.string else { throw PrototypeClipboardError.permissionDenied }
            return text
        }
    }

    extension PrototypePlatformRegistry {
        public static let system = makeSystemRegistry()

        static func makeSystemRegistry(
            notifications: (any NotificationCenterClient)? = nil,
            webView: PrototypeWebViewModule? = nil,
            inAppLinks: Bool = true
        )
            -> PrototypePlatformRegistry
        {
            systemModules(
                clipboard: UIPasteboardPrototypeClipboard(),
                connectivity: NWPathConnectivitySource(),
                links: UIKitLinkOpener(),
                inAppLinks: inAppLinks,
                settings: UIKitSettingsURLOpener(),
                deviceStatus: [
                    PrototypeDeviceStatusModule.battery(source: UIDeviceBatterySource()),
                    PrototypeDeviceStatusModule.power(source: ProcessInfoPowerSource()),
                    PrototypeDeviceStatusModule.audio(source: AVAudioSessionAudioSource()),
                ],
                location: CLLocationManagerPrototypeLocationSource(),
                sensors: CoreMotionPrototypeSensorSource(),
                permissions: UNUserNotificationCenterPrototypePermissionsSource(),
                permissionAuthorities: FrameworkPrototypePermissionAuthority.hostAuthorities(),
                biometric: LAContextPrototypeBiometricSource(),
                secureStorage: KeychainPrototypeSecureValueStore(),
                notifications: notifications,
                webView: webView
            )
        }
    }
#endif
