import XCTest

final class WorthnookUITests: XCTestCase {
    /// Sign in, walk the four tabs, log by hand, mark a bill paid, open Accounts and Settings, all against a seeded server.
    @MainActor
    func testStandaloneAppAgainstSeededServer() async throws {
        let base = serverURL()
        guard await seededServerReady(base: base) else { throw XCTSkip("Start the seeded server: ios/scripts/run-uitest.sh") }
        let app = XCUIApplication()
        signInSeededServer(app, base: base)

        for title in ["Plan", "Activity", "Bills", "Ask"] {
            app.tabBars.buttons[title].tap()
            attach(app, name: title)
        }
        app.tabBars.buttons["Plan"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["plan.readyToAssign"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["log.accessory"].exists, "Log floats above every tab")

        // Quick Log by hand: the seeded server runs without a model, so the form is the whole sheet.
        app.buttons["log.accessory"].tap()
        XCTAssertTrue(app.navigationBars["Log"].waitForExistence(timeout: 10))
        let amount = app.textFields["form.amount"]
        XCTAssertTrue(amount.waitForExistence(timeout: 5))
        amount.tap()
        amount.typeText("123")
        let payee = app.textFields["form.payee"]
        payee.tap()
        payee.typeText("UI smoke test")
        attach(app, name: "Log")
        app.buttons["log.save"].tap()
        XCTAssertTrue(app.buttons["log.accessory"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.navigationBars["Log"].exists, "Save closes Log")

        app.tabBars.buttons["Activity"].tap()
        let logged = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "UI smoke test")).firstMatch
        XCTAssertTrue(logged.waitForExistence(timeout: 15), "The new row is in Activity")

        app.tabBars.buttons["Bills"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["bills.committed"].waitForExistence(timeout: 15))
        let markPaid = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "bills.markPaid.")).firstMatch
        if markPaid.waitForExistence(timeout: 5) {
            markPaid.tap()
            attach(app, name: "Bills after Mark paid")
        }

        app.tabBars.buttons["Plan"].tap()
        app.buttons["plan.more"].tap()
        app.buttons["Accounts"].tap()
        XCTAssertTrue(app.navigationBars["Accounts"].waitForExistence(timeout: 10))
        attach(app, name: "Accounts")
        app.navigationBars["Accounts"].buttons.firstMatch.tap()
        app.buttons["plan.more"].tap()
        app.buttons["Settings"].tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
        attach(app, name: "Settings")

        app.terminate()
        app.launch()
        XCTAssertTrue(app.tabBars.buttons["Plan"].waitForExistence(timeout: 12), "A relaunch keeps the session")
    }
}
