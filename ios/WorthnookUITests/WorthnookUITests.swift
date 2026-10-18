import XCTest

final class WorthnookUITests: XCTestCase {
    @MainActor
    func testSignInAndNavigateSeededHousehold() async throws {
        let environment = ProcessInfo.processInfo.environment
        let url = environment["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999"
        guard let owner = await seededUser(base: url) else {
            throw XCTSkip("Start the seeded server for the sign-in flow.")
        }
        let keysBefore = try await keyCount(base: url)
        let app = XCUIApplication()
        app.launch()
        if app.tabBars.buttons["Home"].waitForExistence(timeout: 3) {
            app.tabBars.buttons["Home"].tap()
            app.buttons["Settings"].tap()
            for _ in 0..<4 where !app.buttons["Sign out"].exists { app.swipeUp() }
            app.buttons["Sign out"].tap()
        }
        XCTAssertTrue(waitForSignIn(in: app))
        attach(app, name: "Sign in")
        replaceText(of: app.textFields["serverURL"], with: url, in: app)
        let username = app.textFields["username"]
        username.tap()
        username.typeText(seededUsername)
        let password = app.secureTextFields["password"]
        password.tap()
        password.typeText("not-the-password")
        app.buttons["Sign in"].tap()
        XCTAssertTrue(app.staticTexts["The username or password is not correct."].waitForExistence(timeout: 10))
        XCTAssertTrue(["", "Password"].contains(password.value as? String ?? ""), "The refused password must not stay in the field")
        XCTAssertFalse(app.tabBars.buttons["Home"].exists)
        // Earlier tests share this address's login limit, so a refusal here waits the window out.
        for attempt in 0..<4 {
            password.tap()
            password.typeText(seededPassword)
            app.buttons["Sign in"].tap()
            dismissPasswordOfferIfPresent(in: app, timeout: 8)
            if app.tabBars.buttons["Home"].waitForExistence(timeout: 12) { break }
            let error = app.staticTexts["signIn.error"]
            guard attempt < 3, error.exists, error.label.hasPrefix("Too many sign-in attempts") else { break }
            try await Task.sleep(for: .seconds(20))
        }
        XCTAssertTrue(app.tabBars.buttons["Home"].exists)
        XCTAssertFalse(app.buttons["Sign in"].exists)
        let keysAfter = try await keyCount(base: url)
        XCTAssertEqual(keysAfter, keysBefore, "Signing in must not create an API key")
        app.terminate()
        app.launch()
        XCTAssertTrue(app.tabBars.buttons["Home"].waitForExistence(timeout: 12), "A relaunch keeps the session")
        for title in ["Home", "Plan", "Activity"] {
            app.tabBars.buttons[title].tap()
            attach(app, name: title)
        }
        XCTAssertTrue(app.buttons["log.accessory"].exists, "Log stays available on every tab")
        app.tabBars.buttons["Activity"].tap()
        let transaction = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Croma")).firstMatch
        for _ in 0..<8 where !transaction.exists { app.swipeUp() }
        XCTAssertTrue(transaction.waitForExistence(timeout: 10))
        transaction.tap()
        XCTAssertTrue(app.navigationBars["Transaction"].waitForExistence(timeout: 10))
        attach(app, name: "Transaction")
        app.navigationBars["Transaction"].buttons["Activity"].tap()

        app.buttons["log.accessory"].tap()
        XCTAssertTrue(app.navigationBars["Log"].waitForExistence(timeout: 10))
        attach(app, name: "Log")
        app.buttons["Close Log"].tap()
        app.buttons["Settings"].tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Version"].exists)
        XCTAssertTrue(app.staticTexts["Signed in as \(owner.name) (@\(seededUsername))"].exists)
        XCTAssertTrue(app.buttons["settings.captureSetup"].exists)
        attach(app, name: "Settings")
        app.buttons["settings.captureSetup"].tap()
        XCTAssertTrue(app.staticTexts["Bank message notifications"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Copy capture URL"].exists, "Capture runs through the signed-in app, not a raw endpoint")
        if app.buttons["Enable notifications"].exists {
            app.buttons["Enable notifications"].tap()
            let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"]
            if allow.waitForExistence(timeout: 5) { allow.tap() }
            XCTAssertTrue(app.staticTexts["Notifications enabled"].waitForExistence(timeout: 5))
        }
        app.swipeUp()
        XCTAssertTrue(app.staticTexts["Recent senders"].exists)
        attach(app, name: "Capture guide")
        app.navigationBars["Capture setup"].buttons.firstMatch.tap()
        for _ in 0..<5 where !app.buttons["Sign out"].exists { app.swipeUp() }
        app.buttons["Sign out"].tap()
        XCTAssertTrue(waitForSignIn(in: app))
        XCTAssertEqual(app.textFields["serverURL"].value as? String, url, "Sign-in keeps the server address")
        let keysAtEnd = try await keyCount(base: url)
        XCTAssertEqual(keysAtEnd, keysBefore)
    }

    @MainActor
    private func attach(_ app: XCUIApplication, name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}

private func keyCount(base: String) async throws -> Int {
    var request = URLRequest(url: try XCTUnwrap(URL(string: base + "/api/v1/keys")))
    try await authorize(&request, base: base)
    let (data, _) = try await URLSession.shared.data(for: request)
    let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    return try XCTUnwrap(body["keys"] as? [[String: Any]]).count
}
