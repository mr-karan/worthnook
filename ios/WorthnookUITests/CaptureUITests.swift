import XCTest

final class CaptureUITests: XCTestCase {
    @MainActor
    func testFormExpenseReachesServerRegister() async throws {
        let environment = ProcessInfo.processInfo.environment
        let base = environment["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999"
        let marker = "CaptureUITest-\(UUID().uuidString.prefix(8))"
        guard await seededUser(base: base) != nil else { throw XCTSkip("Seeded capture server unavailable") }
        let app = XCUIApplication()
        connectToSeededHousehold(app, base: base)
        let activity = app.buttons["Activity"].firstMatch
        XCTAssertTrue(activity.waitForExistence(timeout: 12))
        activity.tap()
        if !app.navigationBars["Activity"].waitForExistence(timeout: 2) {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.50, dy: 0.94)).tap()
        }
        XCTAssertTrue(app.navigationBars["Activity"].waitForExistence(timeout: 12))
        let log = app.buttons["log.accessory"]
        XCTAssertTrue(log.waitForExistence(timeout: 10))
        log.tap()
        XCTAssertTrue(app.navigationBars["Log"].waitForExistence(timeout: 10))
        screenshot(app, name: "Form before entry")
        let amount = app.textFields["log.amount"]
        XCTAssertTrue(amount.waitForExistence(timeout: 15))
        amount.tap(); amount.typeText("23.47")
        let dismissKeyboard = app.buttons["transactionForm.dismissKeyboard"]
        XCTAssertTrue(dismissKeyboard.waitForExistence(timeout: 5))
        dismissKeyboard.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        app.segmentedControls.buttons["Money in"].tap()
        XCTAssertTrue(app.segmentedControls.buttons["Money in"].isSelected)
        app.segmentedControls.buttons["Money out"].tap()
        let payee = app.textFields["log.payee"]
        payee.tap(); payee.typeText(marker)
        screenshot(app, name: "Form before save")
        let save = app.buttons["log.save"]
        XCTAssertTrue(save.isEnabled)
        save.tap()
        XCTAssertTrue(app.navigationBars["Log"].waitForNonExistence(timeout: 15))
        screenshot(app, name: "Form saved")
        let encoded = marker.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!
        let (data, response) = try await request(base: base, path: "transactions/search?query=\(encoded)")
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let transactions = try XCTUnwrap(json["transactions"] as? [[String: Any]])
        XCTAssertTrue(transactions.contains { row in
            row["payeeName"] as? String == marker && row["amountCents"] as? Int == -2347 && row["origin"] as? String == "manual"
        }, "Saved expense should be searchable with signed amount and manual origin")
    }
    @MainActor
    func testLogDeepLinkOpensForm() async throws {
        let base = ProcessInfo.processInfo.environment["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999"
        guard await seededUser(base: base) != nil else { throw XCTSkip("Seeded capture server unavailable") }
        let marker = "CaptureLink-\(UUID().uuidString.prefix(8))"
        let app = XCUIApplication()
        connectToSeededHousehold(app, base: base)
        app.open(URL(string: "worthnook://log")!)
        XCTAssertTrue(app.navigationBars["Log"].waitForExistence(timeout: 10))
        let amount = app.textFields["log.amount"]
        XCTAssertTrue(amount.waitForExistence(timeout: 12))
        screenshot(app, name: "Deep link form")
        amount.tap(); amount.typeText("23.47")
        let payee = app.textFields["log.payee"]
        // With AI on, the capture actions sit above the form and the keyboard can cover the payee.
        for _ in 0..<3 where !payee.isHittable { app.swipeUp() }
        XCTAssertTrue(payee.isHittable)
        payee.tap(); payee.typeText(marker)
        XCTAssertEqual(payee.value as? String, marker)
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        screenshot(app, name: "Deep link before save")
        let save = app.buttons["log.save"]
        XCTAssertTrue(save.isEnabled)
        XCTAssertTrue(save.isHittable)
        XCTAssertTrue(app.buttons["log.save"].isEnabled)
        save.tap()
        XCTAssertTrue(app.navigationBars["Log"].waitForNonExistence(timeout: 15))
        screenshot(app, name: "Deep link saved")
        let query = marker.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!
        let (data, response) = try await request(base: base, path: "transactions/search?query=\(query)")
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let rows = try XCTUnwrap((JSONSerialization.jsonObject(with: data) as? [String: Any])?["transactions"] as? [[String: Any]])
        XCTAssertTrue(rows.contains {
            $0["payeeName"] as? String == marker && $0["amountCents"] as? Int == -2347 &&
            $0["origin"] as? String == "manual"
        })
    }


    @MainActor
    func testUnavailableAIUsesFormWithoutEmptyModes() async throws {
        let base = ProcessInfo.processInfo.environment["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999"
        guard await seededUser(base: base) != nil else { throw XCTSkip("Seeded capture server unavailable") }
        guard try await !aiEnabled(base: base) else { throw XCTSkip("This test requires the AI-off seeded server.") }
        let app = XCUIApplication()
        connectToSeededHousehold(app, base: base)
        app.open(URL(string: "worthnook://log")!)
        XCTAssertTrue(app.navigationBars["Log"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.textFields["log.amount"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.textFields["Transaction sentence"].exists)
        XCTAssertFalse(app.buttons["log.useSentence"].exists, "No way back to a sentence when nothing can read it")
        XCTAssertTrue(app.textFields["log.amount"].exists)
        screenshot(app, name: "Form when AI unavailable")
    }

    @MainActor private func connectToSeededHousehold(_ app: XCUIApplication, base: String) {
        signInSeededServer(app, base: base)
        XCTAssertTrue(app.descendants(matching: .any)["home.readyToAssign"].waitForExistence(timeout: 12))
        app.terminate()
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["home.readyToAssign"].waitForExistence(timeout: 12))
    }

    @MainActor private func request(base: String, path: String) async throws -> (Data, URLResponse) {
        var request = URLRequest(url: URL(string: "\(base)/api/v1/\(path)")!)
        try await authorize(&request, base: base)
        request.timeoutInterval = 4
        return try await URLSession.shared.data(for: request)
    }

    @MainActor private func screenshot(_ app: XCUIApplication, name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
