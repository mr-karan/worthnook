import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct AppGroup: Sendable {
    public static let identifier = "group.dev.mrkaran.worthnook"
    public enum Failure: Error { case containerUnavailable }

    public let sessions: SessionStore

    public init() throws {
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.identifier) else {
            throw Failure.containerUnavailable
        }
        self.init(container: container,
                  keychain: SessionKeychain(service: SessionStore.service, accessGroup: Self.keychainAccessGroup()),
                  transport: .worthnook)
    }

    init(container: URL, keychain: SessionKeychain, transport: URLSession) {
        sessions = SessionStore(keychain: keychain,
                                cacheRoot: container.appending(path: "response-cache", directoryHint: .isDirectory),
                                transport: transport)
    }

    /// The signed-in client every extension and intent shares; it reads the Keychain item the app wrote.
    public static func signedInClient() throws -> APIClient {
        let group = try AppGroup()
        let session: Session?
        do { session = try group.sessions.current() } catch { throw APIError.storageUnavailable }
        guard let session else { throw APIError.signedOut }
        return APIClient(session: session, group: group)
    }

    private static func keychainAccessGroup() -> String? {
        let suffix = "dev.mrkaran.worthnook"
        guard let group = Bundle.main.object(forInfoDictionaryKey: "WorthnookKeychainAccessGroup") as? String,
              group != suffix, !group.contains("$("), group.hasSuffix(suffix) else { return nil }
        return group
    }
}
