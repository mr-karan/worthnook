import XCTest

let seededUsername = "dev"
let seededPassword = "devpassword"

private actor RunnerSession {
    static let shared = RunnerSession()
    private var cookies: [String: String] = [:]

    func cookie(base: String) async throws -> String {
        if let cookie = cookies[base] { return cookie }
        var login = URLRequest(url: try XCTUnwrap(URL(string: base + "/api/v1/auth/login")))
        login.httpMethod = "POST"
        login.setValue(base, forHTTPHeaderField: "Origin")
        login.setValue("application/json", forHTTPHeaderField: "Content-Type")
        login.httpBody = try JSONSerialization.data(withJSONObject: ["username": seededUsername, "password": seededPassword])
        login.httpShouldHandleCookies = false
        login.timeoutInterval = 5
        let (_, response) = try await URLSession.shared.data(for: login)
        let http = try XCTUnwrap(response as? HTTPURLResponse)
        guard http.statusCode == 200,
              let setCookie = http.value(forHTTPHeaderField: "Set-Cookie"),
              let pair = setCookie.split(separator: ";").first,
              pair.hasPrefix("worthnook.session_token=") else { throw URLError(.userAuthenticationRequired) }
        cookies[base] = String(pair)
        return String(pair)
    }
}

func authorize(_ request: inout URLRequest, base: String) async throws {
    request.setValue(try await RunnerSession.shared.cookie(base: base), forHTTPHeaderField: "Cookie")
    request.setValue(base, forHTTPHeaderField: "Origin")
    request.httpShouldHandleCookies = false
}

func seededUser(base: String) async -> (id: String, name: String)? {
    guard let url = URL(string: base + "/api/v1/users/me") else { return nil }
    var request = URLRequest(url: url)
    request.timeoutInterval = 3
    guard (try? await authorize(&request, base: base)) != nil,
          let (data, response) = try? await URLSession.shared.data(for: request),
          (response as? HTTPURLResponse)?.statusCode == 200,
          let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let user = body["user"] as? [String: Any],
          let id = user["id"] as? String, let name = user["name"] as? String else { return nil }
    return (id, name)
}

func aiEnabled(base: String) async throws -> Bool {
    var request = URLRequest(url: try XCTUnwrap(URL(string: base + "/api/v1/users")))
    try await authorize(&request, base: base)
    let (data, _) = try await URLSession.shared.data(for: request)
    let users = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    return users["aiEnabled"] as? Bool == true
}

@MainActor
func signInSeededServer(_ app: XCUIApplication, base: String) {
    app.launch()
    if app.tabBars.buttons["Home"].waitForExistence(timeout: 3) {
        app.tabBars.buttons["Home"].tap()
        app.buttons["Settings"].tap()
        for _ in 0..<5 where !app.buttons["Log out"].exists { app.swipeUp() }
        app.buttons["Log out"].tap()
    }
    XCTAssertTrue(waitForSignIn(in: app, timeout: 12))
    replaceText(of: app.textFields["serverURL"], with: base, in: app)
    let username = app.textFields["username"]
    username.tap(); username.typeText(seededUsername)
    for attempt in 0..<4 {
        let password = app.secureTextFields["password"]
        password.tap(); password.typeText(seededPassword)
        app.buttons["Log in"].tap()
        dismissPasswordOfferIfPresent(in: app, timeout: 8)
        if app.tabBars.buttons["Home"].waitForExistence(timeout: 15) { return }
        let error = app.staticTexts["signIn.error"]
        guard attempt < 3, error.exists, error.label.hasPrefix("Too many sign-in attempts") else { break }
        Thread.sleep(forTimeInterval: 20)
    }
    XCTAssertTrue(app.tabBars.buttons["Home"].exists, "The seeded dev user could not sign in")
}

@MainActor
func openSpendingDetails(_ app: XCUIApplication) -> Bool {
    guard selectTab("Home", in: app) else { return false }
    let link = app.descendants(matching: .any)["home.spendingDetails"]
    guard link.waitForExistence(timeout: 10) else { return false }
    for _ in 0..<6 where !link.isHittable { app.swipeUp() }
    // A tap while the list still glides only stops the scroll, so let it settle and retry once.
    for _ in 0..<2 {
        Thread.sleep(forTimeInterval: 1)
        link.tap()
        if app.navigationBars["Spending"].waitForExistence(timeout: 5) { return true }
    }
    return false
}

@MainActor
func waitForSignIn(in app: XCUIApplication, timeout: TimeInterval = 10) -> Bool {
    app.textFields["serverURL"].waitForExistence(timeout: timeout)
}

/// A late "Save Password?" sheet makes the tab tap a silent no-op, so dismiss it, retry, and read the selection directly.
@MainActor
func selectTab(_ title: String, in app: XCUIApplication, timeout: TimeInterval = 45) -> Bool {
    let tab = app.tabBars.buttons[title]
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
        dismissPasswordOfferIfPresent(in: app, timeout: 0.5)
        // A scrolled screen shrinks the tab bar to its one current tab; tapping that tab brings the others back.
        guard tab.waitForExistence(timeout: 2) else {
            let shrunk = app.tabBars.buttons.firstMatch
            if shrunk.exists && shrunk.isHittable { shrunk.tap() } else { app.swipeDown() }
            continue
        }
        if tab.isSelected { return true }
        if tab.isHittable { tab.tap() }
        let selected = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isSelected == true"), object: tab)
        if XCTWaiter().wait(for: [selected], timeout: 3) == .completed || tab.isSelected { return true }
    } while Date() < deadline
    return false
}

@MainActor
func dismissPasswordOfferIfPresent(in app: XCUIApplication, timeout: TimeInterval = 3) {
    let offer = app.buttons["Not Now"]
    let springboardOffer = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Not Now"]
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
        if offer.waitForExistence(timeout: 0.4) {
            offer.tap()
            continue
        }
        if springboardOffer.waitForExistence(timeout: 0.2) {
            springboardOffer.tap()
            continue
        }
        return
    } while Date() < deadline
}

@MainActor
func replaceText(of field: XCUIElement, with text: String, in app: XCUIApplication) {
    // A tap at the right edge puts the cursor after the text, whatever the field's alignment.
    field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
    let current = field.value as? String ?? ""
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count + 2) + text)
    XCTAssertEqual(field.value as? String, text, "The field should hold only the new text")
    if app.buttons["transactionForm.dismissKeyboard"].exists { app.buttons["transactionForm.dismissKeyboard"].tap() }
}
