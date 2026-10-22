import Foundation
import XCTest

final class ActivityUITests: XCTestCase {
    @MainActor
    func testSearchDetailAndEdit() async throws {
        let env = ProcessInfo.processInfo.environment
        let base = env["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999"
        let root = URL(string: base + "/api/v1/")!
        func fetch(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> [String: Any] {
            var request = URLRequest(url: URL(string: path, relativeTo: root)!)
            try await authorize(&request, base: base)
            request.httpMethod = method
            if let body { request.httpBody = try JSONSerialization.data(withJSONObject: body); request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
            let (bytes, response) = try await URLSession.shared.data(for: request)
            XCTAssertTrue((200..<300).contains((response as! HTTPURLResponse).statusCode), String(decoding: bytes, as: UTF8.self))
            return try JSONSerialization.jsonObject(with: bytes) as! [String: Any]
        }
        guard await seededUser(base: base) != nil else { throw XCTSkip("Start seeded server at \(base)") }
        let account = ((try await fetch("accounts"))["accounts"] as! [[String: Any]])[0]["id"] as! String
        let period = (try await fetch("overview?period=month"))["period"] as! [String: Any]
        let date = period["today"] as? String ?? period["endDate"] as! String
        let payee = "Register UITest \(UUID().uuidString.prefix(8))"
        let created = try await fetch("transactions", method: "POST", body: [
            "accountId": account, "amountCents": -12345, "date": date,
            "origin": "manual", "payeeName": payee
        ])
        let id = (created["transaction"] as! [String: Any])["id"] as! String
        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        XCTAssertTrue(selectTab("Activity", in: app))
        XCTAssertTrue(app.navigationBars["Activity"].waitForExistence(timeout: 10))
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap(); search.typeText(payee)
        XCTAssertTrue(app.staticTexts[payee].waitForExistence(timeout: 12))
        attach(app, "Register search")
        app.staticTexts[payee].tap()
        XCTAssertTrue(app.navigationBars["Transaction"].waitForExistence(timeout: 10))
        attach(app, "Transaction detail")
        dismissPasswordOfferIfPresent(in: app)
        app.buttons["Edit"].tap()
        let editAmount = app.textFields["Amount in INR"]
        XCTAssertTrue(editAmount.waitForExistence(timeout: 10))
        XCTAssertEqual(editAmount.value as? String, "123.45")
        editAmount.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        editAmount.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6) + "1,299.00")
        app.buttons["transactionForm.dismissKeyboard"].tap()
        // The effect line sits below the form, and a Form builds only the rows on screen.
        let effect = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "-₹1,299.00")).firstMatch
        for _ in 0..<4 where !effect.exists { app.swipeUp() }
        XCTAssertTrue(effect.waitForExistence(timeout: 5))
        app.buttons["Save"].tap()
        let edited = try await fetch("transactions/\(id)")
        XCTAssertEqual((edited["transaction"] as? [String: Any])?["amountCents"] as? Int, -129900)
        XCTAssertEqual((edited["transaction"] as? [String: Any])?["date"] as? String, date)
        XCTAssertTrue(openSpendingDetails(app))
        let shopping = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Shopping,")).firstMatch
        for _ in 0..<5 where !shopping.exists { app.swipeUp() }
        XCTAssertTrue(shopping.waitForExistence(timeout: 10))
        shopping.tap()
        XCTAssertTrue(app.navigationBars["Activity"].waitForExistence(timeout: 10))
        let breakdownSearch = app.searchFields.firstMatch
        XCTAssertTrue(breakdownSearch.waitForExistence(timeout: 10))
        breakdownSearch.tap()
        // The seed books one Croma purchase this month on every run; the everyday shops are random.
        breakdownSearch.typeText("Croma")
        XCTAssertTrue(app.staticTexts["Croma"].waitForExistence(timeout: 10))
        breakdownSearch.tap()
        let typed = String(repeating: XCUIKeyboardKey.delete.rawValue, count: "Croma".count)
        breakdownSearch.typeText(typed + "Suresh Rao")
        XCTAssertTrue(app.staticTexts["No transactions found."].waitForExistence(timeout: 10))
        attach(app, "Shopping breakdown excludes rent")
    }

    @MainActor private func attach(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
