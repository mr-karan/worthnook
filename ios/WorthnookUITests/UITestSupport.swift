import XCTest

/// The owner login `seed-demo --dev-passwords` writes (server/scripts/dev-login.ts).
let seededUsername = "dev"
let seededPassword = "worthnook-dev"

func serverURL() -> String { ProcessInfo.processInfo.environment["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999" }

/// True when the seeded server answers and has an owner.
func seededServerReady(base: String) async -> Bool {
    guard let url = URL(string: base + "/api/v1/auth/status"),
          let (data, response) = try? await URLSession.shared.data(from: url),
          (response as? HTTPURLResponse)?.statusCode == 200,
          let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
    return body["setupRequired"] as? Bool == false
}

@MainActor
func signInSeededServer(_ app: XCUIApplication, base: String) {
    app.launch()
    if app.tabBars.buttons["Plan"].waitForExistence(timeout: 3) { return }
    XCTAssertTrue(app.textFields["serverURL"].waitForExistence(timeout: 12))
    replaceText(of: app.textFields["serverURL"], with: base)
    let username = app.textFields["username"]
    username.tap()
    username.typeText(seededUsername)
    let password = app.secureTextFields["password"]
    password.tap()
    password.typeText(seededPassword)
    app.buttons["signIn.submit"].tap()
    dismissPasswordOfferIfPresent(in: app, timeout: 8)
    XCTAssertTrue(app.tabBars.buttons["Plan"].waitForExistence(timeout: 20), "The seeded owner could not sign in")
}

@MainActor
func dismissPasswordOfferIfPresent(in app: XCUIApplication, timeout: TimeInterval = 3) {
    let offer = app.buttons["Not Now"]
    let springboardOffer = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Not Now"]
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
        if offer.waitForExistence(timeout: 0.4) { offer.tap(); continue }
        if springboardOffer.waitForExistence(timeout: 0.2) { springboardOffer.tap(); continue }
        return
    } while Date() < deadline
}

@MainActor
func replaceText(of field: XCUIElement, with text: String) {
    // A tap at the right edge puts the cursor after the text, whatever the field's alignment.
    field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
    let current = field.value as? String ?? ""
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count + 2) + text)
}

extension XCTestCase {
    @MainActor
    func attach(_ app: XCUIApplication, name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
