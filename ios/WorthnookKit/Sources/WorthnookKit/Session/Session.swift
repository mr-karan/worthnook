import Foundation

/// `generation` is new per login and names the Keychain item and cache partition, so cross-process races target one sign-in.
public struct Session: Hashable, Sendable {
    public let generation: UUID
    public let server: ServerOrigin
    public let owner: Owner

    public static func == (lhs: Session, rhs: Session) -> Bool { lhs.generation == rhs.generation }
    public func hash(into hasher: inout Hasher) { hasher.combine(generation) }
}

/// What the Keychain holds for one sign-in: the server, who signed in, and the Bearer token the server issued.
struct StoredSession: Codable, Sendable {
    var version = 2
    let server: ServerOrigin
    let owner: Owner
    let token: String
}

/// The body `POST /auth/setup` and `POST /auth/login` answer with.
struct IssuedToken: Decodable, Sendable { let token: String; let user: Owner }
