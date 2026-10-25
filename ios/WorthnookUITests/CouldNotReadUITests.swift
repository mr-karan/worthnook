import XCTest

final class CouldNotReadUITests: XCTestCase {
    private var base: String { ProcessInfo.processInfo.environment["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999" }

    @MainActor
    func testCouldNotReadLineAddsOneMessageAndDropsAnother() async throws {
        guard let owner = await seededUser(base: base) else { throw XCTSkip("Seeded server unavailable") }
        let marker = UUID().uuidString.prefix(8)
        let older = "Rs 321.00 debited from your account at Kept \(marker). Ref 41\(Int.random(in: 1_000_000...9_999_999))"
        let newer = "Rs 99.00 debited from your account at Dropped \(marker). Ref 42\(Int.random(in: 1_000_000...9_999_999))"
        let now = Int(Date().timeIntervalSince1970 * 1000)
        let kept = try await ingest(older, receivedAt: now - 1, capturedBy: owner.id)
        let dropped = try await ingest(newer, receivedAt: now, capturedBy: owner.id)
        let account = try await accountID(named: "HDFC Savings")

        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        XCTAssertTrue(selectTab("Activity", in: app))
        let line = app.buttons["activity.couldNotRead"]
        XCTAssertTrue(line.waitForExistence(timeout: 15), "Activity should show the could-not-read line")
        XCTAssertTrue(line.label.contains("bank message") || line.label.contains("account paid"), line.label)
        screenshot(app, "Could-not-read line")
        line.tap()

        // The server lists captures newest first, so the dropped message comes first.
        XCTAssertTrue(app.navigationBars["Log"].waitForExistence(timeout: 10))
        let body = app.staticTexts["bankMessage.body"]
        XCTAssertTrue(body.waitForExistence(timeout: 10))
        XCTAssertEqual(body.label, newer)
        XCTAssertTrue(app.staticTexts["bankMessage.reason"].exists)
        screenshot(app, "Bank message in Log")
        app.buttons["bankMessage.notSpending"].tap()
        XCTAssertTrue(waitForLabel(older, of: body), "Delete message should step to the next message")
        let droppedStatus = try await status(of: dropped)
        XCTAssertEqual(droppedStatus, 404, "Delete message removes the message")

        replaceText(of: app.textFields["bankMessage.amount"], with: "321.00", in: app)
        let picker = app.buttons["bankMessage.account"]
        for _ in 0..<4 where !picker.isHittable { app.swipeUp() }
        picker.tap()
        app.buttons["HDFC Savings"].firstMatch.tap()
        screenshot(app, "Bank message filled in")
        let save = app.buttons["bankMessage.save"]
        XCTAssertTrue(save.isEnabled)
        save.tap()
        var capture: [String: Any]?
        let deadline = Date().addingTimeInterval(15)
        repeat {
            capture = try await json("captures/\(kept)")["capture"] as? [String: Any]
            if capture?["status"] as? String == "confirmed" { break }
            try await Task.sleep(for: .milliseconds(300))
        } while Date() < deadline
        XCTAssertEqual(capture?["status"] as? String, "confirmed", "Save should book the message")
        XCTAssertFalse(body.exists && body.label == older, "Save should step past the added message")
        let transactionID = try XCTUnwrap(capture?["transactionId"] as? String)
        let stored = try await json("transactions/\(transactionID)")
        let row = try XCTUnwrap(stored["transaction"] as? [String: Any])
        XCTAssertEqual(row["amountCents"] as? Int, -32_100)
        XCTAssertEqual(row["accountId"] as? String, account)
        XCTAssertEqual(row["origin"] as? String, "sms")
        if app.buttons["Close Log"].exists { app.buttons["Close Log"].tap() }
        screenshot(app, "Activity after adding")
    }

    /// The app is closed when the notification arrives, so the tap cold-launches it, as on a phone that ran the shortcut in the background.
    @MainActor
    func testNotificationTapOpensThatMessage() async throws {
        guard let owner = await seededUser(base: base) else { throw XCTSkip("Seeded server unavailable") }
        let text = "Rs 640.00 debited from your account at Tapped \(UUID().uuidString.prefix(8)). Ref 43\(Int.random(in: 1_000_000...9_999_999))"
        let captureID = try await ingest(text, receivedAt: Int(Date().timeIntervalSince1970 * 1000), capturedBy: owner.id)

        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        app.terminate()
        app.launchEnvironment["WORTHNOOK_TEST_NOTIFY_CAPTURE"] = captureID
        app.launch()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.buttons["Allow"]
        if allow.waitForExistence(timeout: 5) { allow.tap() }
        XCTAssertTrue(app.tabBars.buttons["Home"].waitForExistence(timeout: 10))
        // The app schedules the notification fifteen seconds out once it has the capture, and must be closed by then.
        try await Task.sleep(for: .seconds(3))
        app.terminate()

        let banner = springboard.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@ OR label CONTAINS %@", "bank message", "account paid")).firstMatch
        XCTAssertTrue(banner.waitForExistence(timeout: 30), "The capture notification should arrive")
        screenshot(springboard, "Capture notification")
        banner.tap()

        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 15))
        XCTAssertTrue(app.navigationBars["Log"].waitForExistence(timeout: 15), "The tap should open the message's form")
        let body = app.staticTexts["bankMessage.body"]
        XCTAssertTrue(body.waitForExistence(timeout: 10))
        XCTAssertEqual(body.label, text)
        screenshot(app, "Form after notification tap")
    }

    /// Needs the stub model (WORTHNOOK_TEST_STATEMENT_MODEL=1): it reads the amount and category but names no account.
    @MainActor
    func testAccountlessMessageSaysWhichAccountPaid() async throws {
        guard let owner = await seededUser(base: base) else { throw XCTSkip("Seeded server unavailable") }
        let captureID = try await ingest("Spent INR 3500 on groceries", receivedAt: Int(Date().timeIntervalSince1970 * 1000), capturedBy: owner.id)
        let stored = try await json("captures/\(captureID)")["capture"] as? [String: Any]
        guard stored?["draft"] is [String: Any] else { throw XCTSkip("Needs the stub model to draft the message") }
        // The row names one message only when it is the only one waiting.
        for other in try await openCaptureIDs() where other != captureID { try await dismissCapture(other) }
        let wording = "₹3,500.00 · Groceries: which account paid?"

        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        XCTAssertTrue(selectTab("Activity", in: app))
        let line = app.buttons["activity.couldNotRead"]
        XCTAssertTrue(line.waitForExistence(timeout: 15))
        XCTAssertTrue(line.label.contains(wording), line.label)
        let activityTab = app.tabBars.buttons["Activity"]
        XCTAssertTrue(waitForValue(containing: "1", of: activityTab), "The Activity tab should badge the waiting message: \(String(describing: activityTab.value))")
        screenshot(app, "Activity asks which account paid")

        app.terminate()
        app.launchEnvironment["WORTHNOOK_TEST_NOTIFY_CAPTURE"] = captureID
        app.launch()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.buttons["Allow"]
        if allow.waitForExistence(timeout: 5) { allow.tap() }
        XCTAssertTrue(app.tabBars.buttons["Home"].waitForExistence(timeout: 10))
        try await Task.sleep(for: .seconds(3))
        app.terminate()
        let banner = springboard.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "which account paid")).firstMatch
        XCTAssertTrue(banner.waitForExistence(timeout: 30), "The notification should say what is missing")
        screenshot(springboard, "Notification asks which account paid")
        let icon = springboard.icons["Worthnook"]
        XCTAssertTrue(waitForValue(containing: "1", of: icon), "The app icon should badge the waiting message: \(String(describing: icon.value))")
        banner.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 15))
        let body = app.staticTexts["bankMessage.body"]
        XCTAssertTrue(body.waitForExistence(timeout: 15), "The tap should open the message's form")
        XCTAssertEqual(body.label, "Spent INR 3500 on groceries")
        XCTAssertEqual(app.textFields["bankMessage.amount"].value as? String, "3500.00")
        screenshot(app, "Form prefilled after the tap")

        let picker = app.buttons["bankMessage.account"]
        for _ in 0..<4 where !picker.isHittable { app.swipeUp() }
        picker.tap()
        app.buttons["HDFC Savings"].firstMatch.tap()
        app.buttons["bankMessage.save"].tap()
        if app.buttons["Close Log"].waitForExistence(timeout: 5) { app.buttons["Close Log"].tap() }
        XCTAssertTrue(waitForValue(containing: "", of: app.tabBars.buttons["Activity"], exactly: true),
                      "Adding the last message should clear the badge: \(String(describing: app.tabBars.buttons["Activity"].value))")
        screenshot(app, "Badge cleared after adding")
    }

    @MainActor private func ingest(_ body: String, receivedAt: Int, capturedBy: String) async throws -> String {
        var request = URLRequest(url: URL(string: "\(base)/api/v1/sms/ingest")!)
        request.httpMethod = "POST"
        try await authorize(&request, base: base)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "sender": "UITEST-BANK", "body": body, "receivedAt": receivedAt, "capturedBy": capturedBy,
        ])
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        XCTAssertTrue([200, 202].contains(status), String(decoding: data, as: UTF8.self))
        let capture = try XCTUnwrap((JSONSerialization.jsonObject(with: data) as? [String: Any])?["capture"] as? [String: Any])
        // AI is off on the default run, so the message waits pending; with the stub model it names no account.
        XCTAssertTrue(["pending", "unreadable"].contains(capture["status"] as? String ?? ""), "The server must not book this message")
        return try XCTUnwrap(capture["id"] as? String)
    }

    @MainActor private func openCaptureIDs() async throws -> [String] {
        let page = try await json("captures")
        return (page["captures"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
    }

    @MainActor private func dismissCapture(_ id: String) async throws {
        var request = URLRequest(url: URL(string: "\(base)/api/v1/captures/\(id)/dismiss")!)
        request.httpMethod = "POST"
        try await authorize(&request, base: base)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{}".utf8)
        _ = try await URLSession.shared.data(for: request)
    }

    @MainActor private func accountID(named name: String) async throws -> String {
        let list = try await json("accounts")
        let accounts = try XCTUnwrap(list["accounts"] as? [[String: Any]])
        return try XCTUnwrap(accounts.first { $0["name"] as? String == name }?["id"] as? String)
    }

    @MainActor private func json(_ path: String) async throws -> [String: Any] {
        var request = URLRequest(url: URL(string: "\(base)/api/v1/\(path)")!)
        try await authorize(&request, base: base)
        let (data, _) = try await URLSession.shared.data(for: request)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @MainActor private func status(of capture: String) async throws -> Int {
        var request = URLRequest(url: URL(string: "\(base)/api/v1/captures/\(capture)")!)
        try await authorize(&request, base: base)
        let (_, response) = try await URLSession.shared.data(for: request)
        return (response as? HTTPURLResponse)?.statusCode ?? 0
    }

    @MainActor private func waitForValue(containing text: String, of element: XCUIElement, exactly: Bool = false, timeout: TimeInterval = 15) -> Bool {
        let predicate = exactly ? NSPredicate(format: "value == nil OR value == %@", text) : NSPredicate(format: "value CONTAINS %@", text)
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: element)], timeout: timeout) == .completed
    }

    @MainActor private func waitForLabel(_ label: String, of element: XCUIElement, timeout: TimeInterval = 10) -> Bool {
        let predicate = NSPredicate(format: "label == %@", label)
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: element)], timeout: timeout) == .completed
    }

    @MainActor private func screenshot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
