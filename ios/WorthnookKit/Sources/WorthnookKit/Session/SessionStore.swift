import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum SessionStoreError: Error, Sendable, Equatable {
    /// The Keychain or the shared container could not be read or written, for
    /// example before the phone's first unlock. This is not "signed out".
    case storageUnavailable
    case storageInconsistent
}

public enum SignInError: Error, Sendable, Equatable {
    case wrongCredentials
    case rateLimited(retryAfter: Int?)
    /// The server trusts only the address people open it at in a browser.
    case originRefused
    case setupRequired
    case loginDisabled
    case unreachable
    case incompatibleServer
    case server(status: Int)
}

public enum SignOutResult: Sendable, Equatable {
    case revoked
    case endedOnThisPhoneOnly
}

struct StoredSession: Codable, Sendable {
    var version = 1
    let server: ServerOrigin
    let user: User
    var cookie: SessionCookie
}

public struct SessionStore: Sendable {
    static let service = "WorthnookSession"
    let keychain: SessionKeychain
    let cacheRoot: URL
    let transport: URLSession

    public func current() throws -> Session? {
        let accounts = try storage { try keychain.accounts() }
        guard let account = accounts.first else { return nil }
        guard accounts.count == 1, let generation = UUID(uuidString: account) else { throw SessionStoreError.storageInconsistent }
        guard let stored = try record(generation) else { return nil }
        guard stored.cookie.expiresAt > Date() else {
            try? end(generation)
            return nil
        }
        return Session(generation: generation, server: stored.server, user: stored.user)
    }

    func record(_ generation: UUID) throws -> StoredSession? {
        guard let data = try storage({ try keychain.read(generation.uuidString) }) else { return nil }
        guard let stored = try? JSONDecoder().decode(StoredSession.self, from: data), stored.version == 1 else {
            throw SessionStoreError.storageInconsistent
        }
        return stored
    }

    func cookie(for generation: UUID) throws -> SessionCookie? {
        guard let stored = try record(generation) else { return nil }
        guard stored.cookie.expiresAt > Date() else {
            try? end(generation)
            return nil
        }
        return stored.cookie
    }

    func apply(_ cookie: SessionCookie, to generation: UUID) {
        guard var stored = try? record(generation) else { return }
        if stored.cookie.value == cookie.value {
            guard cookie.expiresAt > stored.cookie.expiresAt else { return }
        }
        stored.cookie = cookie
        guard let data = try? JSONEncoder().encode(stored) else { return }
        _ = try? keychain.update(generation.uuidString, data)
    }

    /// Throws `storageUnavailable` and keeps the cache partition when the
    /// Keychain item could not be deleted.
    func end(_ generation: UUID) throws {
        try storage { try keychain.delete(generation.uuidString) }
        try? removePartition(generation)
    }

    func partition(for generation: UUID) -> URL {
        cacheRoot.appending(path: generation.uuidString, directoryHint: .isDirectory)
    }

    /// Signs in with the person's web username and password. Sends no cookie and
    /// no API key. The password is used only to encode the request body.
    public func signIn(server: ServerOrigin, username: String, password: String) async throws -> Session {
        try await requireLoginAvailable(server)
        var request = URLRequest(url: server.baseURL.appending(path: "api/v1/auth/login"))
        request.httpMethod = "POST"
        request.setValue(server.serialized, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(LoginBody(username: username, password: password))
        let (data, response) = try await send(request)
        switch response.statusCode {
        case 200: break
        case 401: throw SignInError.wrongCredentials
        case 429: throw SignInError.rateLimited(retryAfter: response.value(forHTTPHeaderField: "Retry-After").flatMap(Int.init))
        case 403 where (try? JSONDecoder().decode(ErrorCode.self, from: data))?.code == "origin_refused":
            throw SignInError.originRefused
        case 300..<400: throw SignInError.incompatibleServer
        default: throw SignInError.server(status: response.statusCode)
        }
        guard let signedIn = try? JSONDecoder().decode(CurrentUser.self, from: data),
              case .issued(let cookie) = SessionCookieEvidence(response: response, server: server) else {
            throw SignInError.incompatibleServer
        }
        let session = Session(generation: UUID(), server: server, user: signedIn.user)
        try replaceAll(with: StoredSession(server: server, user: signedIn.user, cookie: cookie), as: session.generation)
        return session
    }

    /// Ends `session` on this phone first, then asks the server to end it.
    /// Throws only when this phone could not forget it; then nothing is sent.
    public func signOut(_ session: Session) async throws -> SignOutResult {
        guard let stored = try record(session.generation) else { return .revoked }
        try storage { try keychain.delete(session.generation.uuidString) }
        try? removePartition(session.generation)
        var request = URLRequest(url: session.server.baseURL.appending(path: "api/v1/auth/logout"), timeoutInterval: 10)
        request.httpMethod = "POST"
        request.setValue(session.server.serialized, forHTTPHeaderField: "Origin")
        request.setValue("\(SessionCookie.name(for: session.server))=\(stored.cookie.value)", forHTTPHeaderField: "Cookie")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{}".utf8)
        guard let (_, response) = try? await transport.exchange(request) else { return .endedOnThisPhoneOnly }
        return (200..<300).contains(response.statusCode) || response.statusCode == 401 ? .revoked : .endedOnThisPhoneOnly
    }

    public func removeAll() throws {
        try storage {
            for account in try keychain.accounts() {
                try keychain.delete(account)
                if let generation = UUID(uuidString: account) { try removePartition(generation) }
            }
        }
    }

    /// Deletes everything in the response cache except `generation`'s partition:
    /// the unpartitioned cache from before sign-in, and partitions whose session
    /// has ended. Call only while no sign-in runs.
    public func removeCache(except generation: UUID?) {
        let entries = (try? FileManager.default.contentsOfDirectory(at: cacheRoot, includingPropertiesForKeys: nil)) ?? []
        for entry in entries where entry.lastPathComponent != generation?.uuidString {
            try? FileManager.default.removeItem(at: entry)
        }
    }

    /// Recreates the cache partition of the stored `session` when it is missing,
    /// for example after a reinstall kept the Keychain item. Call only while no
    /// sign-in runs. A session that has ended gets no partition.
    public func restorePartition(of session: Session) throws {
        guard try record(session.generation) != nil else { return }
        let partition = partition(for: session.generation)
        try storage { try FileManager.default.createDirectory(at: partition, withIntermediateDirectories: true) }
        ResponseCache.protect(partition)
        if try record(session.generation) == nil { try? removePartition(session.generation) }
    }

    private func requireLoginAvailable(_ server: ServerOrigin) async throws {
        var request = URLRequest(url: server.baseURL.appending(path: "api/v1/auth/status"))
        request.setValue(server.serialized, forHTTPHeaderField: "Origin")
        let (data, response) = try await send(request)
        guard response.statusCode == 200, let status = try? JSONDecoder().decode(AuthStatus.self, from: data) else {
            throw SignInError.incompatibleServer
        }
        if status.setupRequired { throw SignInError.setupRequired }
        if !status.loginEnabled { throw SignInError.loginDisabled }
    }

    private func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        do { return try await transport.exchange(request) }
        catch APIError.unreachable { throw SignInError.unreachable }
    }

    private func replaceAll(with stored: StoredSession, as generation: UUID) throws {
        try removeAll()
        try storage {
            let partition = partition(for: generation)
            try FileManager.default.createDirectory(at: partition, withIntermediateDirectories: true)
            ResponseCache.protect(partition)
            do { try keychain.add(generation.uuidString, JSONEncoder().encode(stored)) }
            catch {
                try? FileManager.default.removeItem(at: partition)
                throw error
            }
        }
    }

    private func removePartition(_ generation: UUID) throws {
        let partition = partition(for: generation)
        guard FileManager.default.fileExists(atPath: partition.path) else { return }
        try FileManager.default.removeItem(at: partition)
    }

    private func storage<T>(_ operation: () throws -> T) throws -> T {
        do { return try operation() }
        catch let error as SessionStoreError { throw error }
        catch { throw SessionStoreError.storageUnavailable }
    }
}

private struct LoginBody: Encodable { let username: String; let password: String }
private struct AuthStatus: Decodable { let loginEnabled: Bool; let setupRequired: Bool }
private struct ErrorCode: Decodable { let code: String? }
