import XCTest

///
/// Every statement is read by the model, so this test needs
/// `WORTHNOOK_TEST_STATEMENT_MODEL=1 ios/scripts/run-uitest.sh`, which points the
/// server at ios/scripts/statement-model-stub.ts. The server still grounds and
/// reconciles every row for real.
final class ImportUITests: XCTestCase {
    private let base = ProcessInfo.processInfo.environment["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999"
    private let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/statement.csv")

    @MainActor
    func testSharedCSVBooksOnlyNewSelectedRows() async throws {
        guard await seededUser(base: base) != nil else { throw XCTSkip("Seeded server unavailable") }
        guard try await aiEnabled(base: base) else { throw XCTSkip("Run with WORTHNOOK_TEST_STATEMENT_MODEL=1: every statement is read by the model") }
        let account = try await accountID(named: "HDFC Savings")
        try await post("transactions", ["accountId": account, "amountCents": -38_941, "date": "2026-10-07", "payeeName": "Swiggy"])

        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        app.terminate()
        app.launchEnvironment["WORTHNOOK_TEST_STATEMENT"] = fixture.path
        app.launch()

        let fileName = app.descendants(matching: .any)["import.fileName"]
        XCTAssertTrue(fileName.waitForExistence(timeout: 20), "The shared statement should open Upload statement")
        XCTAssertTrue(fileName.label.contains("statement.csv"))
        let picker = app.buttons["import.account"]
        XCTAssertTrue(picker.waitForExistence(timeout: 10))
        picker.tap()
        app.buttons["HDFC Savings"].firstMatch.tap()
        screenshot(app, name: "import-shared-file")
        app.buttons["import.read"].tap()

        XCTAssertTrue(app.descendants(matching: .any)["import.table"].waitForExistence(timeout: 90), "The server should return the rows")
        let summary = app.descendants(matching: .any)["import.summary"]
        XCTAssertTrue(summary.label.contains("5 transactions read"), summary.label)
        XCTAssertTrue(app.descendants(matching: .any)["import.balance"].label.contains("add up to the closing balance"))
        let swiggy = app.descendants(matching: .any)["import.status.line-4"]
        XCTAssertTrue(swiggy.label.contains("Already in Worthnook"), swiggy.label)
        XCTAssertFalse(app.buttons["import.select.line-4"].exists, "A recorded row cannot be selected")
        let zomato = app.buttons["import.select.line-1"]
        XCTAssertTrue(zomato.isSelected, "A new verified row starts selected")
        screenshot(app, name: "import-table")

        let uber = app.buttons["import.select.line-5"]
        XCTAssertTrue(uber.isSelected)
        uber.tap()
        XCTAssertFalse(uber.isSelected)
        let selection = app.staticTexts["import.selection"].label
        screenshot(app, name: "import-table-selection")
        app.buttons["import.book"].tap()

        let booked = app.descendants(matching: .any)["import.booked"]
        XCTAssertTrue(booked.waitForExistence(timeout: 30), "Booking should finish")
        screenshot(app, name: "import-booked")

        let rows = try await statementRows(account: account)
        XCTAssertTrue(rows.contains { $0["payeeName"] as? String == "Zomato" && $0["amountCents"] as? Int == -45_437 })
        XCTAssertFalse(rows.contains { $0["payeeName"] as? String == "Uber" }, "An unselected row must not be booked")
        XCTAssertFalse(rows.contains { $0["amountCents"] as? Int == -38_941 }, "A recorded row must not be booked again")
        XCTAssertTrue(booked.label.hasPrefix("\(rows.count) "), "\(booked.label) after \(selection)")

        app.buttons["import.openActivity"].tap()
        XCTAssertTrue(app.navigationBars["Activity"].waitForExistence(timeout: 10))
    }

    @MainActor
    func testActivityOpensUploadAStatement() async throws {
        guard await seededUser(base: base) != nil else { throw XCTSkip("Seeded server unavailable") }
        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        XCTAssertTrue(selectTab("Activity", in: app))
        app.buttons["activity.import"].tap()
        XCTAssertTrue(app.navigationBars["Upload statement"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["import.choose"].waitForExistence(timeout: 10))
        screenshot(app, name: "import-choose")
        app.buttons["import.close"].tap()
        XCTAssertTrue(app.navigationBars["Activity"].waitForExistence(timeout: 10))
    }

    @MainActor private func send(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> [String: Any] {
        var request = URLRequest(url: try XCTUnwrap(URL(string: "\(base)/api/v1/\(path)")))
        request.httpMethod = method
        try await authorize(&request, base: base)
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = try XCTUnwrap(response as? HTTPURLResponse).statusCode
        XCTAssertTrue((200..<300).contains(status), "\(method) \(path) answered \(status)")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @MainActor private func post(_ path: String, _ body: [String: Any]) async throws {
        _ = try await send(path, method: "POST", body: body)
    }

    @MainActor private func accountID(named name: String) async throws -> String {
        let body = try await send("accounts")
        let accounts = try XCTUnwrap(body["accounts"] as? [[String: Any]])
        return try XCTUnwrap(accounts.first { $0["name"] as? String == name }?["id"] as? String)
    }

    @MainActor private func statementRows(account: String) async throws -> [[String: Any]] {
        let page = try await send("transactions/search?accountId=\(account)&startDate=2026-10-01&endDate=2026-10-10&limit=200")
        let rows = try XCTUnwrap(page["transactions"] as? [[String: Any]])
        return rows.filter { $0["origin"] as? String == "statement" }
    }

    @MainActor private func screenshot(_ app: XCUIApplication, name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
