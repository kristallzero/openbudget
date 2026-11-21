import CryptoKit
import Foundation
import Security

public struct LedgerStore: Sendable {
    private let fileURL: URL
    private let key: SymmetricKey

    public init(fileURL: URL, key: SymmetricKey) {
        self.fileURL = fileURL
        self.key = key
    }

    public static func appStore() throws -> Self {
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                    appropriateFor: nil, create: true)
        var folder = support.appendingPathComponent("OpenBudget", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        #if os(iOS)
        // The encryption key stays on this device, so this encrypted file is not useful in a backup.
        var properties = URLResourceValues()
        properties.isExcludedFromBackup = true
        try folder.setResourceValues(properties)
        #endif
        let file = folder.appendingPathComponent("guest-ledger")
        let key = try Self.loadKey(create: !FileManager.default.fileExists(atPath: file.path))
        return Self(fileURL: file, key: key)
    }

    public func load() throws -> BudgetLedger {
        try load(BudgetLedger.self) ?? BudgetLedger()
    }

    func companion(_ name: String) -> Self {
        Self(fileURL: fileURL.deletingLastPathComponent().appendingPathComponent(name), key: key)
    }

    func load<Value: Decodable>(_ type: Value.Type) throws -> Value? {
        let bytes: Data
        do {
            bytes = try Data(contentsOf: fileURL)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return nil
        }
        guard bytes.first == 1 else { throw StoreError.unsupportedFormat }
        let box = try AES.GCM.SealedBox(combined: bytes.dropFirst())
        let json = try AES.GCM.open(box, using: key)
        return try JSONDecoder().decode(type, from: json)
    }

    public func save(_ ledger: BudgetLedger) throws { try saveValue(ledger) }

    func saveValue<Value: Encodable>(_ value: Value) throws {
        let json = try JSONEncoder().encode(value)
        guard let sealed = try AES.GCM.seal(json, using: key).combined else { throw StoreError.unsupportedFormat }
        var bytes = Data([1])
        bytes.append(sealed)
        #if os(iOS)
        try bytes.write(to: fileURL, options: [.atomic, .completeFileProtection])
        #else
        try bytes.write(to: fileURL, options: .atomic)
        #endif
    }

    private static func loadKey(create: Bool) throws -> SymmetricKey {
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Bundle.main.bundleIdentifier ?? "io.github.kristallzero.openbudget",
            kSecAttrAccount as String: "local-ledger-key-v1"
        ]
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecSuccess {
            guard let data = result as? Data, data.count == 32 else { throw StoreError.missingKey }
            return SymmetricKey(data: data)
        }
        guard status == errSecItemNotFound else { throw StoreError.keychain(status) }
        guard create else { throw StoreError.missingKey }

        let key = SymmetricKey(size: .bits256)
        var insert = item
        insert[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
        #if os(iOS)
        insert[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        #endif
        let inserted = SecItemAdd(insert as CFDictionary, nil)
        if inserted == errSecDuplicateItem { return try loadKey(create: false) }
        guard inserted == errSecSuccess else { throw StoreError.keychain(inserted) }
        return key
    }

    private enum StoreError: Error, LocalizedError {
        case missingKey, unsupportedFormat, keychain(OSStatus)

        var errorDescription: String? {
            switch self {
            case .missingKey: "The local budget key is unavailable on this device."
            case .unsupportedFormat: "The local budget uses an unsupported storage format."
            case let .keychain(status): "The local budget key could not be opened (Keychain status \(status))."
            }
        }
    }
}
