import Foundation
@testable import WorthnookKit

final class StubServer: @unchecked Sendable {
    struct Reply: Sendable {
        var status = 200
        var headers: [String: String] = ["Content-Type": "application/json"]
        var body = Data("{}".utf8)
    }
    struct Recorded: Sendable {
        let method: String
        let url: URL
        let headers: [String: String]
        let body: Data?
        func header(_ name: String) -> String? { headers.first { $0.key.lowercased() == name.lowercased() }?.value }
    }
    enum Outcome: Sendable { case reply(Reply), redirect(to: URL), offline, cancelled }

    let origin: ServerOrigin
    private let lock = NSLock()
    private var routes: @Sendable (Recorded) -> Outcome
    private var log: [Recorded] = []

    init(port: Int? = nil) {
        origin = ServerOrigin("https://\(UUID().uuidString.lowercased()).example.test\(port.map { ":\($0)" } ?? "")")!
        routes = { _ in .reply(Reply()) }
        StubProtocol.register(self)
    }

    deinit { StubProtocol.unregister(origin.host) }

    func route(_ other: @escaping @Sendable (Recorded) -> Outcome) {
        lock.withLock {
            routes = { request in
                switch request.url.path {
                case "/api/v1/auth/status": .reply(Reply(body: fixture("auth-status")))
                case "/api/v1/auth/login": .reply(StubServer.login())
                default: other(request)
                }
            }
        }
    }

    func routeAll(_ routes: @escaping @Sendable (Recorded) -> Outcome) { lock.withLock { self.routes = routes } }

    var requests: [Recorded] { lock.withLock { log } }
    func forgetRequests() { lock.withLock { log.removeAll() } }

    fileprivate func handle(_ request: Recorded) -> Outcome {
        lock.withLock {
            log.append(request)
            return routes
        }(request)
    }

    static let token = "token-1"
    static func login(token: String = StubServer.token) -> Reply {
        Reply(body: Data(#"{"token":"\#(token)","user":{"id":"owner","username":"asha","name":"Asha"}}"#.utf8))
    }
    static func json(_ text: String, status: Int = 200) -> Outcome {
        .reply(Reply(status: status, body: Data(text.utf8)))
    }
    static func fixtureReply(_ name: String, status: Int = 200) -> Outcome {
        .reply(Reply(status: status, body: fixture(name)))
    }
}

final class StubProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var servers: [String: StubServer] = [:]

    static func register(_ server: StubServer) { lock.withLock { servers[server.origin.host] = server } }
    static func unregister(_ host: String) { _ = lock.withLock { servers.removeValue(forKey: host) } }

    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubProtocol.self]
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        return URLSession(configuration: configuration)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url, let host = url.host,
              let server = Self.lock.withLock({ Self.servers[host] }) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotFindHost))
            return
        }
        let recorded = StubServer.Recorded(method: request.httpMethod ?? "GET", url: url,
                                           headers: request.allHTTPHeaderFields ?? [:], body: Self.body(of: request))
        switch server.handle(recorded) {
        case .offline:
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
        case .cancelled:
            client?.urlProtocol(self, didFailWithError: URLError(.cancelled))
        case .redirect(let target):
            let response = HTTPURLResponse(url: url, statusCode: 302, httpVersion: nil, headerFields: ["Location": target.absoluteString])!
            var next = request
            next.url = target
            client?.urlProtocol(self, wasRedirectedTo: next, redirectResponse: response)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocolDidFinishLoading(self)
        case .reply(let reply):
            let response = HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: nil, headerFields: reply.headers)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: reply.body)
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    private static func body(of request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: buffer.count)
            guard read > 0 else { break }
            data.append(buffer, count: read)
        }
        return data
    }
}

final class TestGroup: Sendable {
    let directory: URL
    let keychain: SessionKeychain
    let group: AppGroup
    var store: SessionStore { group.sessions }

    /// `deleteStatus` stands in for `SecItemDelete` on the group's deletions; `keychain` itself always deletes for real.
    init(transport: URLSession = StubProtocol.session(), deleteStatus: OSStatus? = nil) throws {
        directory = FileManager.default.temporaryDirectory.appending(path: "worthnook-test-\(UUID().uuidString)")
        let service = "WorthnookSessionTest-\(UUID().uuidString)"
        keychain = SessionKeychain(service: service, accessGroup: nil)
        var groupKeychain = keychain
        if let deleteStatus { groupKeychain.deleteItem = { _ in deleteStatus } }
        group = AppGroup(container: directory, keychain: groupKeychain, transport: transport)
    }

    func reopened(transport: URLSession = StubProtocol.session()) -> AppGroup {
        AppGroup(container: directory, keychain: keychain, transport: transport)
    }

    deinit {
        for account in (try? keychain.accounts()) ?? [] { try? keychain.delete(account) }
        try? FileManager.default.removeItem(at: directory)
    }

    func signIn(_ server: StubServer) async throws -> Session {
        try await store.signIn(server: server.origin, username: "asha", password: "correct horse")
    }

    func client(_ session: Session?, onEnded: @escaping @Sendable (Session) -> Void = { _ in }) -> APIClient {
        APIClient(session: session, group: group, onEnded: onEnded)
    }

    func partitionExists(_ session: Session) -> Bool {
        FileManager.default.fileExists(atPath: store.partition(for: session.generation).path)
    }
}

final class Collected<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: [Value] = []
    func append(_ value: Value) { lock.withLock { stored.append(value) } }
    var values: [Value] { lock.withLock { stored } }
}

func fixture(_ name: String) -> Data {
    let url = Bundle.module.resourceURL!.appendingPathComponent("Fixtures/\(name).json")
    return (try? Data(contentsOf: url)) ?? Data()
}

func decodeFixture<T: Decodable>(_ name: String, as type: T.Type = T.self) throws -> T {
    try JSONDecoder().decode(T.self, from: fixture(name))
}
