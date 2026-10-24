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
            for _ in 0..<4 where !app.buttons["Log out"].exists { app.swipeUp() }
            app.buttons["Log out"].tap()
        }
        XCTAssertTrue(waitForSignIn(in: app))
        attach(app, name: "Log in")
        replaceText(of: app.textFields["serverURL"], with: url, in: app)
        let username = app.textFields["username"]
        username.tap()
        username.typeText(seededUsername)
        let password = app.secureTextFields["password"]
        password.tap()
        password.typeText("not-the-password")
        app.buttons["Log in"].tap()
        XCTAssertTrue(app.staticTexts["The username or password is not correct."].waitForExistence(timeout: 10))
        XCTAssertTrue(["", "Password"].contains(password.value as? String ?? ""), "The refused password must not stay in the field")
        XCTAssertFalse(app.tabBars.buttons["Home"].exists)
        // Earlier tests share this address's login limit, so a refusal here waits the window out.
        for attempt in 0..<4 {
            password.tap()
            password.typeText(seededPassword)
            app.buttons["Log in"].tap()
            dismissPasswordOfferIfPresent(in: app, timeout: 8)
            if app.tabBars.buttons["Home"].waitForExistence(timeout: 12) { break }
            let error = app.staticTexts["signIn.error"]
            guard attempt < 3, error.exists, error.label.hasPrefix("Too many sign-in attempts") else { break }
            try await Task.sleep(for: .seconds(20))
        }
        XCTAssertTrue(app.tabBars.buttons["Home"].exists)
        XCTAssertFalse(app.buttons["Log in"].exists)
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
        // Settings lives on Home only.
        XCTAssertTrue(selectTab("Home", in: app))
        app.buttons["Settings"].tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Logged in as \(owner.name) (@\(seededUsername))"].exists)
        XCTAssertTrue(app.buttons["settings.captureSetup"].exists)
        // About is the last section of a lazy list, so it exists only once scrolled to.
        let version = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Version")).firstMatch
        for _ in 0..<4 where !version.exists { app.swipeUp() }
        XCTAssertTrue(version.exists)
        // Under the translucent bar a row still reads as hittable, so go back to the top, then let the list settle.
        app.swipeDown(); app.swipeDown(); app.swipeDown()
        try await Task.sleep(for: .seconds(1))
        attach(app, name: "Settings")
        app.buttons["settings.captureSetup"].tap()
        XCTAssertTrue(app.staticTexts["Bank message notifications"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Copy capture URL"].exists, "Capture runs through the signed-in app, not a raw endpoint")
        XCTAssertTrue(app.staticTexts["On each trigger, tap where, turn Automation on."].exists)
        attach(app, name: "Capture guide")
        app.buttons["capture.addShortcut"].tap()
        // The share sheet lists Shortcuts for a .shortcut file; Shortcuts then shows its import sheet.
        let shortcutsTarget = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Shortcuts")).firstMatch
        XCTAssertTrue(shortcutsTarget.waitForExistence(timeout: 10), "The share sheet offers Shortcuts")
        attach(app, name: "Capture share sheet")
        shortcutsTarget.tap()
        let shortcuts = XCUIApplication(bundleIdentifier: "com.apple.shortcuts")
        XCTAssertTrue(shortcuts.buttons["Add Shortcut"].waitForExistence(timeout: 20), "Shortcuts accepts the signed file")
        attach(shortcuts, name: "Capture shortcut import")
        shortcuts.buttons["Cancel"].tap()
        app.activate()
        XCTAssertTrue(app.buttons["capture.addShortcut"].waitForExistence(timeout: 10))
        app.buttons["Set it up by hand"].tap()
        let debited = app.buttons["capture.word.debited"]
        for _ in 0..<3 where !debited.isHittable { app.swipeUp() }
        try await Task.sleep(for: .seconds(1))
        debited.tap()
        let copied = expectation(for: NSPredicate(format: "label == %@", "debited, copied"), evaluatedWith: debited)
        await fulfillment(of: [copied], timeout: 5)
        attach(app, name: "Capture guide words")
        app.swipeUp()
        XCTAssertTrue(app.staticTexts["Next word"].exists, "The second word has its own steps")
        XCTAssertTrue(app.staticTexts["Turn Show When Run off."].exists, "Bullets render their bold labels as plain words")
        XCTAssertFalse(app.buttons["capture.copyPrompt"].exists)
        attach(app, name: "Capture guide steps")
        app.swipeDown(); app.swipeDown()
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
        // A tap during the back animation is lost; Log out sits in the first section.
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 5))
        let logOut = app.buttons["Log out"]
        // Under the translucent bar a row still reads as hittable, so scroll back to the top first.
        app.swipeDown(); app.swipeDown()
        // A tap while the list still glides lands on whichever row slides under it.
        try await Task.sleep(for: .seconds(1))
        logOut.tap()
        XCTAssertTrue(waitForSignIn(in: app))
        // The sign-in screen replaces the tab view as logout finishes, so wait for the settled field.
        let address = app.textFields["serverURL"]
        XCTAssertTrue(address.waitForExistence(timeout: 10))
        XCTAssertEqual(address.value as? String, url, "Sign-in keeps the server address")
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
