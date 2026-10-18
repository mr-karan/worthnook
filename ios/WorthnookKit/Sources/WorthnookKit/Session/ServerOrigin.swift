import Foundation

/// The exact scheme, host and port a session belongs to. Two origins that differ
/// only in port are different servers, because cookies do not isolate ports.
public struct ServerOrigin: Hashable, Sendable {
    public enum Scheme: String, Sendable { case https, http }
    public let scheme: Scheme
    /// Lowercased; an IPv6 address without brackets.
    public let host: String
    public let port: Int

    /// Parses an address a person typed, adding `https://` when it has no scheme.
    /// Refuses user info, a path other than "/", a query and a fragment. Plain
    /// http is accepted only for a loopback host, and only when `allowsHTTP`.
    public init?(_ text: String, allowsHTTP: Bool = ServerOrigin.appAllowsLocalHTTP) {
        var typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !typed.contains("://") { typed = "https://" + typed }
        guard let components = URLComponents(string: typed),
              let scheme = components.scheme.flatMap({ Scheme(rawValue: $0.lowercased()) }),
              let rawHost = components.host, !rawHost.isEmpty,
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil,
              components.path.isEmpty || components.path == "/" else { return nil }
        let host = rawHost.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if scheme == .http, !(allowsHTTP && Self.isLoopback(host)) { return nil }
        let port = components.port ?? (scheme == .https ? 443 : 80)
        guard (1...65_535).contains(port) else { return nil }
        self.scheme = scheme
        self.host = host
        self.port = port
    }

    public var serialized: String {
        let defaultPort = scheme == .https ? 443 : 80
        let name = host.contains(":") ? "[\(host)]" : host
        return "\(scheme.rawValue)://\(name)\(port == defaultPort ? "" : ":\(port)")"
    }

    public var baseURL: URL {
        guard let url = URL(string: serialized) else { preconditionFailure("A parsed origin always forms a URL") }
        return url
    }

    static func isLoopback(_ host: String) -> Bool {
        if host == "localhost" || host == "::1" { return true }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        return parts.count == 4 && parts[0] == "127" && parts.allSatisfy { UInt8($0) != nil }
    }

    public static var appAllowsLocalHTTP: Bool {
        let security = Bundle.main.object(forInfoDictionaryKey: "NSAppTransportSecurity") as? [String: Any]
        return security?["NSAllowsLocalNetworking"] as? Bool == true
    }
}

extension ServerOrigin: Codable {
    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let text = try container.decode(String.self)
        guard let origin = ServerOrigin(text, allowsHTTP: true), origin.serialized == text else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Not a server origin")
        }
        self = origin
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(serialized)
    }
}
