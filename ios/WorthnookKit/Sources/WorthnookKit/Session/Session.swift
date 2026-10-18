import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct SessionIdentity: Hashable, Codable, Sendable {
    public let server: ServerOrigin
    public let userID: String
    public init(server: ServerOrigin, userID: String) { self.server = server; self.userID = userID }
}

/// One sign-in. `generation` is new for every successful login and names the
/// session's Keychain item and cache partition, so every operation that can
/// race between processes targets exactly one sign-in. Two values are equal
/// when they are the same sign-in.
public struct Session: Hashable, Sendable {
    public let generation: UUID
    public let server: ServerOrigin
    public let user: User
    public var identity: SessionIdentity { SessionIdentity(server: server, userID: user.id) }

    public static func == (lhs: Session, rhs: Session) -> Bool { lhs.generation == rhs.generation }
    public func hash(into hasher: inout Hasher) { hasher.combine(generation) }
}

struct SessionCookie: Codable, Sendable, Equatable {
    let value: String
    let expiresAt: Date

    static func name(for server: ServerOrigin) -> String {
        server.scheme == .https ? "__Secure-worthnook.session_token" : "worthnook.session_token"
    }
}

enum SessionCookieEvidence: Equatable {
    case absent
    case malformed
    case deleted
    case issued(SessionCookie)

    init(response: HTTPURLResponse, server: ServerOrigin, now: Date = Date()) {
        let header = response.value(forHTTPHeaderField: "Set-Cookie") ?? ""
        self.init(setCookie: header, server: server, from: response.url ?? server.baseURL, now: now)
    }

    /// `url` is the request the header answered: a cookie without `Path` takes its directory.
    init(setCookie header: String, server: ServerOrigin,
         from url: URL? = nil, now: Date = Date()) {
        let name = SessionCookie.name(for: server)
        let raw = Self.segments(of: header).filter { Self.cookieName(of: $0) == name }
        guard !raw.isEmpty else { self = .absent; return }
        let parsed = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header],
                                        for: url ?? server.baseURL.appending(path: "api/v1/auth/login"))
            .filter { $0.name == name }
        guard raw.count == 1, parsed.count == 1, let cookie = parsed.first,
              let maxAge = MaxAge(segment: raw[0]),
              let expiresAt = cookie.expiresDate,
              cookie.isSecure == (server.scheme == .https),
              cookie.isHTTPOnly,
              cookie.path == "/",
              cookie.domain.lowercased() == server.host || cookie.domain.lowercased() == "." + server.host else {
            self = .malformed
            return
        }
        if cookie.value.isEmpty || maxAge.endsCookie || expiresAt <= now {
            self = .deleted
        } else {
            self = .issued(SessionCookie(value: cookie.value, expiresAt: expiresAt))
        }
    }

    /// Splits a combined `Set-Cookie` value at each comma that starts a new
    /// `name=value` pair. A comma inside `Expires` is followed by a space and a
    /// day number, so it does not split.
    private static func segments(of header: String) -> [Substring] {
        header.split(separator: /,\s*(?=[!#$%&'*+\-.^_`|~0-9A-Za-z]+=)/)
    }

    private static func cookieName(of segment: Substring) -> String {
        String(segment.prefix { $0 != "=" && $0 != ";" }).trimmingCharacters(in: .whitespaces)
    }

    /// The raw `Max-Age` attribute. Foundation reads a malformed one as zero,
    /// which would look like a deletion, so it is checked here first.
    private enum MaxAge {
        case absent, seconds(Int)

        init?(segment: Substring) {
            self = .absent
            for attribute in segment.split(separator: ";").dropFirst() {
                let pair = attribute.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
                guard pair.first?.lowercased() == "max-age" else { continue }
                guard pair.count == 2, let seconds = Int(pair[1]) else { return nil }
                self = .seconds(seconds)
            }
        }

        var endsCookie: Bool {
            if case .seconds(let seconds) = self { return seconds <= 0 }
            return false
        }
    }
}
