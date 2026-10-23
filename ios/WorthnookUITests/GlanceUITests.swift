import XCTest

final class GlanceUITests: XCTestCase {
    @MainActor
    func testPlanLinkOpensTheCategory() async throws {
        let base = ProcessInfo.processInfo.environment["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999"
        guard await seededUser(base: base) != nil else { throw XCTSkip("Seeded server unavailable") }
        var request = URLRequest(url: try XCTUnwrap(URL(string: base + "/api/v1/budget/plan")))
        try await authorize(&request, base: base)
        let (data, _) = try await URLSession.shared.data(for: request)
        let plan = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let groups = try XCTUnwrap(plan["groups"] as? [[String: Any]])
        let category = try XCTUnwrap(groups.compactMap { ($0["categories"] as? [[String: Any]])?.last }.last)
        let id = try XCTUnwrap(category["categoryId"] as? String)
        let name = try XCTUnwrap(category["categoryName"] as? String)

        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        XCTAssertTrue(app.descendants(matching: .any)["home.readyToAssign"].waitForExistence(timeout: 12))
        app.open(try XCTUnwrap(URL(string: "worthnook://plan?category=\(id)")))
        XCTAssertTrue(app.descendants(matching: .any)["plan.sheet.assignAmount"].waitForExistence(timeout: 12))
        XCTAssertTrue(app.staticTexts[name].exists)
        XCTAssertTrue(app.tabBars.buttons["Plan"].isSelected)
    }

    @MainActor
    func testSettingsOffersCardBillReminders() async throws {
        let base = ProcessInfo.processInfo.environment["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999"
        guard await seededUser(base: base) != nil else { throw XCTSkip("Seeded server unavailable") }
        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        app.buttons["Settings"].tap()
        let toggle = app.switches["settings.cardBillReminders"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 8))
        // A phone preference, like App lock: it outlives a sign-out, so the start value is not fixed.
        XCTAssertTrue(["0", "1"].contains(toggle.value as? String))
        XCTAssertTrue(toggle.label.contains("A notification at 9:00, three days before a card bill is due. It says if the payment is covered or short. Made on this phone."), toggle.label)
    }
}
