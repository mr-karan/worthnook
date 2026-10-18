import Foundation
import Testing
@testable import WorthnookKit

private let https = ServerOrigin("https://money.example.org")!
private let loopback = ServerOrigin("http://127.0.0.1:18999", allowsHTTP: true)!
private let secureName = "__Secure-worthnook.session_token"
private let scope = "Path=/; HttpOnly; Secure; SameSite=Strict"

@Test func serverCookieIsIssuedWithItsExpiry() throws {
    let now = Date()
    let evidence = SessionCookieEvidence(setCookie: "\(secureName)=abc.def; Max-Age=2592000; \(scope)", server: https, now: now)
    guard case .issued(let cookie) = evidence else { Issue.record("Expected an issued cookie, got \(evidence)"); return }
    #expect(cookie.value == "abc.def")
    #expect(abs(cookie.expiresAt.timeIntervalSince(now) - 2_592_000) < 5)
}

@Test(arguments: [
    "\(secureName)=; Max-Age=0; \(scope)",
    "\(secureName)=abc; Max-Age=-1; \(scope)",
    "\(secureName)=abc; Expires=Thu, 01 Jan 1970 00:00:00 GMT; \(scope)",
    "\(secureName)=; Max-Age=2592000; \(scope)",
])
func serverDeletionEndsTheCookie(_ header: String) {
    #expect(SessionCookieEvidence(setCookie: header, server: https) == .deleted)
}

@Test(arguments: [
    "\(secureName)=abc; Max-Age=2592000; Path=/; HttpOnly; Secure; Domain=evil.example",
    "\(secureName)=abc; Max-Age=2592000; Path=/; HttpOnly; Secure; Domain=example.org",
    "\(secureName)=abc; Max-Age=2592000; Path=/api; HttpOnly; Secure",
    "\(secureName)=abc; Max-Age=2592000; HttpOnly; Secure",
    "\(secureName)=abc; Max-Age=2592000; Path=/; Secure",
    "\(secureName)=abc; Max-Age=2592000; Path=/; HttpOnly",
    "\(secureName)=abc; Max-Age=soon; \(scope)",
    "\(secureName)=abc; \(scope)",
    "\(secureName)",
    "\(secureName)=abc; Max-Age=2592000; \(scope), \(secureName)=def; Max-Age=2592000; \(scope)",
    "\(secureName)=; Max-Age=0; Path=/api; HttpOnly; Secure",
    "\(secureName)=; Max-Age=0; Path=/; HttpOnly; Secure; Domain=evil.example",
])
func cookieOutsideTheServerScopeIsMalformed(_ header: String) {
    #expect(SessionCookieEvidence(setCookie: header, server: https) == .malformed)
}

@Test func domainEqualToTheHostIsAccepted() {
    let evidence = SessionCookieEvidence(setCookie: "\(secureName)=abc; Max-Age=60; \(scope); Domain=money.example.org", server: https)
    guard case .issued(let cookie) = evidence else { Issue.record("Expected an issued cookie, got \(evidence)"); return }
    #expect(cookie.value == "abc")
}

@Test func otherCookiesAreIgnoredAndExpiresCommasDoNotSplit() {
    let header = "worthnook.session_data=x; Path=/, \(secureName)=abc; Expires=Wed, 21 Oct 2099 07:28:00 GMT; \(scope)"
    guard case .issued(let cookie) = SessionCookieEvidence(setCookie: header, server: https) else {
        Issue.record("The session cookie after another cookie was not read")
        return
    }
    #expect(cookie.value == "abc")
    #expect(SessionCookieEvidence(setCookie: "worthnook.session_data=x; Path=/", server: https) == .absent)
    #expect(SessionCookieEvidence(setCookie: "", server: https) == .absent)
}

@Test func eachOriginAcceptsOnlyItsOwnCookieName() {
    let bare = "worthnook.session_token=abc; Max-Age=60; Path=/; HttpOnly; SameSite=Strict"
    #expect(SessionCookieEvidence(setCookie: bare, server: https) == .absent)
    guard case .issued = SessionCookieEvidence(setCookie: bare, server: loopback) else {
        Issue.record("A loopback http server's cookie was refused")
        return
    }
    #expect(SessionCookieEvidence(setCookie: "\(secureName)=abc; Max-Age=60; \(scope)", server: loopback) == .absent)
    #expect(SessionCookieEvidence(setCookie: "worthnook.session_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict", server: loopback) == .deleted)
    #expect(SessionCookieEvidence(setCookie: bare + "; Secure", server: loopback) == .malformed)
}

@Test func originsKeepSchemeHostAndPortExactly() throws {
    let typed = try #require(ServerOrigin("Money.Example.org"))
    #expect(typed.serialized == "https://money.example.org")
    #expect(typed.port == 443)
    #expect(ServerOrigin("https://money.example.org:443/") == typed)
    let other = try #require(ServerOrigin("https://money.example.org:8443"))
    #expect(other != typed)
    #expect(other.serialized == "https://money.example.org:8443")
    #expect(other.baseURL.absoluteString == "https://money.example.org:8443")
    for refused in ["https://money.example.org/app", "https://money.example.org/?a=1", "https://money.example.org/#x",
                    "https://me:pw@money.example.org", "ftp://money.example.org", "https://"] {
        #expect(ServerOrigin(refused) == nil, "\(refused) should be refused")
    }
}

@Test func plainHTTPIsOnlyForLoopbackInDebugBuilds() throws {
    #expect(ServerOrigin("http://127.0.0.1:18999", allowsHTTP: false) == nil)
    #expect(ServerOrigin("http://192.168.1.4:8080", allowsHTTP: true) == nil)
    #expect(ServerOrigin("http://money.example.org", allowsHTTP: true) == nil)
    #expect(ServerOrigin("http://localhost:8787", allowsHTTP: true)?.serialized == "http://localhost:8787")
    let ipv6 = try #require(ServerOrigin("http://[::1]:8080", allowsHTTP: true))
    #expect(ipv6.host == "::1")
    #expect(ipv6.serialized == "http://[::1]:8080")
}

@Test func originsRoundTripThroughJSON() throws {
    let origin = try #require(ServerOrigin("https://money.example.org:8443"))
    let data = try JSONEncoder().encode([origin])
    #expect(String(decoding: data, as: UTF8.self) == #"["https:\/\/money.example.org:8443"]"#)
    #expect(try JSONDecoder().decode([ServerOrigin].self, from: data) == [origin])
    #expect(throws: DecodingError.self) { try JSONDecoder().decode([ServerOrigin].self, from: Data(#"["https://money.example.org/app"]"#.utf8)) }
}
