import Foundation

/// The published terms of use (#19269); the docs site builds it from `docs/protoviewer/terms.md`.
enum PrototypeTermsOfUse {
    // A constant, well-formed literal.
    // swiftlint:disable:next force_unwrapping
    static let url = URL(string: "https://kaeawc.github.io/auto-mobile/protoviewer/terms/")!

    /// Raise when the published terms change materially, so every user accepts them again before
    /// their next share.
    static let version = 1
}

/// The two `UserDefaults` calls terms acceptance needs, so tests can supply an in-memory fake.
protocol PrototypeIntegerDefaults: AnyObject {
    func integer(forKey defaultName: String) -> Int
    func set(_ value: Int, forKey defaultName: String)
}

extension UserDefaults: PrototypeIntegerDefaults {}

/// One-time acceptance of the terms of use before the user's first share. Importing a received
/// prototype never asks (owner decision, #19269).
final class PrototypeTermsAcceptance {
    static let key = "accepted_terms_version"
    private let defaults: any PrototypeIntegerDefaults
    private let version: Int

    init(defaults: any PrototypeIntegerDefaults = UserDefaults.standard, version: Int = PrototypeTermsOfUse.version) {
        self.defaults = defaults
        self.version = version
    }

    /// True once the user accepted this version of the terms or a later one.
    var accepted: Bool { defaults.integer(forKey: Self.key) >= version }

    func accept() { defaults.set(version, forKey: Self.key) }
}
