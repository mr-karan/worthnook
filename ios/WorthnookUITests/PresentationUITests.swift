import XCTest

final class PresentationUITests: XCTestCase {
    @MainActor
    func testActivityOffersAllDatesAndCustomHouseholdDates() async throws {
        let env = ProcessInfo.processInfo.environment
        let base = env["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999"
        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        app.tabBars.buttons["Activity"].tap()
        let period = app.buttons["registerPeriod"]
        XCTAssertTrue(period.waitForExistence(timeout: 10))
        period.tap()
        XCTAssertTrue(app.buttons["Last month"].waitForExistence(timeout: 3))
        app.buttons["Last month"].tap()
        XCTAssertTrue(app.staticTexts["Daily spending"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Flow: All"].exists)
        attach(app, "Daily spending with labels")
        period.tap()
        app.buttons["Custom range"].tap()
        XCTAssertTrue(app.datePickers.firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(app.datePickers.count, 2)
        XCTAssertTrue(app.staticTexts["From"].exists)
        XCTAssertTrue(app.staticTexts["Through"].exists)
        XCTAssertTrue(app.buttons["Apply"].isEnabled)
        attach(app, "Household date range")
        app.buttons["Apply"].tap()
        period.tap()
        app.buttons["All dates"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["register.totals"].waitForNonExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Daily spending"].exists)
        attach(app, "All dates")
    }

    @MainActor
    func testLedgerRowsAtAccessibilitySize() {
        let app = XCUIApplication()
        app.launchArguments = ["-showDesignGallery", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        let row = app.descendants(matching: .any)["gallery.light.ax5.groceries"]
        let groceries = row.staticTexts["Groceries"]
        let amount = row.staticTexts["-₹45.99"]
        for _ in 0..<24 where !amount.isHittable { app.swipeUp() }
        XCTAssertTrue(row.exists)
        XCTAssertEqual(groceries.label, "Groceries")
        XCTAssertTrue(groceries.isHittable)
        XCTAssertEqual(amount.label, "-₹45.99")
        XCTAssertTrue(amount.isHittable)
        attach(app, "Ledger row at accessibility XXXL")
    }

    @MainActor private func attach(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
