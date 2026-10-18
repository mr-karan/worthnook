import XCTest

/// A bank message the server could not book shows as one line in Activity.
/// The person adds it through the Log form or says it is not spending.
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
        XCTAssertTrue(line.label.contains("could not be read"), line.label)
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
        XCTAssertTrue(waitForLabel(older, of: body), "Not spending should step to the next message")
        let droppedStatus = try await status(of: dropped)
        XCTAssertEqual(droppedStatus, 404, "Not spending removes the message")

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
