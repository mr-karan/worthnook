import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct AppGroup: Sendable {
    public static let identifier = "group.dev.mrkaran.worthnook"
    public enum Failure: Error { case containerUnavailable }

    public let sessions: SessionStore
    public let spool: EvidenceSpool
    public let statements: StatementInbox

    public init() throws {
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.identifier) else {
            throw Failure.containerUnavailable
        }
        let accessGroup = Self.keychainAccessGroup()
        try self.init(container: container,
                      keychain: SessionKeychain(service: SessionStore.service, accessGroup: accessGroup),
                      transport: .worthnook)
    }

    init(container: URL, keychain: SessionKeychain, transport: URLSession) throws {
        sessions = SessionStore(keychain: keychain,
                                cacheRoot: container.appending(path: "response-cache", directoryHint: .isDirectory),
                                transport: transport)
        spool = try EvidenceSpool(directory: container.appending(path: "evidence-spool", directoryHint: .isDirectory))
        statements = StatementInbox(directory: container.appending(path: "statement-inbox", directoryHint: .isDirectory))
    }

    private static func keychainAccessGroup() -> String? {
        let suffix = "dev.mrkaran.worthnook"
        guard let group = Bundle.main.object(forInfoDictionaryKey: "WorthnookKeychainAccessGroup") as? String,
              group != suffix, !group.contains("$("), group.hasSuffix(suffix) else { return nil }
        return group
    }
}
