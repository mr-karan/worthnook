import XCTest

final class WorthnookUITests: XCTestCase {
    @MainActor
    func testPlanningAndAccountReviews() async throws {
        let app = XCUIApplication()
        signInSeededServer(app, base: serverURL())
        app.tabBars.buttons["Plan"].tap()
        XCTAssertTrue(app.buttons["plan.autoAssign"].waitForExistence(timeout: 12))
        app.buttons["plan.autoAssign"].tap()
        let payday = app.buttons["plan.payday"]
        XCTAssertTrue(payday.waitForExistence(timeout: 10))
        payday.tap()
        XCTAssertTrue(app.navigationBars["Payday"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["plan.review.Ready to Assign"].waitForExistence(timeout: 8))
        attach(app, name: "Payday")
        app.navigationBars["Payday"].buttons.firstMatch.tap()
        app.buttons["Cancel"].tap()

        let row = app.buttons["plan.row.Rent"]
        XCTAssertTrue(row.waitForExistence(timeout: 6))
        row.tap()
        app.buttons["plan.sheet.purchase"].tap()
        let amount = app.textFields["plan.move.amount"]
        XCTAssertTrue(amount.waitForExistence(timeout: 6))
        amount.tap()
        amount.typeText("340")
        let result = app.descendants(matching: .any)["plan.review.Rent"].firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 10))
        attach(app, name: "Price entry")
        app.buttons["Review"].tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertTrue(result.isHittable)
        attach(app, name: "What if")
        app.navigationBars["What if I spend?"].buttons.firstMatch.tap()
        app.buttons["Done"].tap()
        app.tabBars.buttons["Bills"].tap()
        app.buttons["bills.cashFlow"].tap()
        XCTAssertTrue(app.switches["Include expected income"].waitForExistence(timeout: 8))
        attach(app, name: "Cash flow")
        // Open the same category URL a widget or Live Activity uses from another tab.
        let groceries = "b21f83fe-6ffc-5743-8df3-7e562a0ec70e" // demo:cat:groceries
        app.open(try XCTUnwrap(URL(string: "worthnook://plan?category=\(groceries)")))
        XCTAssertTrue(app.navigationBars["Groceries"].waitForExistence(timeout: 10))
        let shopping = app.buttons["plan.shopping"]
        if shopping.exists {
            shopping.tap()
            let active = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == 'Stop showing balance'"), object: shopping)
            XCTAssertEqual(XCTWaiter.wait(for: [active], timeout: 8), .completed)
            attach(app, name: "Shopping")
            shopping.tap()
            let stopped = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == 'Show balance on Lock Screen'"), object: shopping)
            XCTAssertEqual(XCTWaiter.wait(for: [stopped], timeout: 8), .completed)
        }
        app.buttons["Done"].tap()
        app.buttons["plan.more"].tap()
        app.buttons["Accounts"].tap()
        app.buttons["accounts.reconcile"].tap()
        let bank = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'HDFC'")).firstMatch
        XCTAssertTrue(bank.waitForExistence(timeout: 5))
        bank.tap()
        XCTAssertTrue(app.textFields["review.statement"].waitForExistence(timeout: 10))
        attach(app, name: "Check balance")
    }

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

        let currentMonth = app.navigationBars.firstMatch.identifier
        app.buttons["Previous month"].tap()
        XCTAssertTrue(app.navigationBars[currentMonth].waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["plan.readyToAssign"].waitForExistence(timeout: 10))
        app.buttons["Next month"].tap()
        XCTAssertTrue(app.navigationBars[currentMonth].waitForExistence(timeout: 10))
        app.buttons["plan.autoAssign"].tap()
        let preview = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Assigned last month")).firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 5))
        attach(app, name: "Assign preview")
        app.buttons["Cancel"].tap()
        let categorySearch = app.textFields["plan.search"]
        categorySearch.tap()
        categorySearch.typeText("Internet")
        XCTAssertTrue(app.buttons["plan.row.Internet & phone"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["plan.row.Rent"].exists)
        app.buttons["Clear"].tap()
        XCTAssertTrue(app.buttons["plan.row.Rent"].waitForExistence(timeout: 5))

        // Quick Log by hand: the seeded server runs without a model, so the form is the whole sheet.
        app.buttons["log.accessory"].tap()
        XCTAssertTrue(app.navigationBars["Log"].waitForExistence(timeout: 10))
        let amount = app.textFields["form.amount"]
        XCTAssertTrue(amount.waitForExistence(timeout: 5))
        for id in ["capture.receipt", "capture.nearby", "capture.voice"] {
            XCTAssertTrue(app.buttons[id].isHittable)
        }
        amount.tap()
        amount.typeText("340")
        let payee = app.textFields["form.payee"]
        payee.tap()
        payee.typeText("Swiggy")
        app.buttons["Done"].tap()
        app.buttons["form.category"].tap()
        app.buttons["Eating out"].firstMatch.tap()
        XCTAssertTrue(app.buttons["log.save"].isEnabled)
        attach(app, name: "Log")
        app.buttons["log.save"].tap()
        XCTAssertTrue(app.buttons["log.accessory"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.navigationBars["Log"].exists, "Save closes Log")

        app.tabBars.buttons["Activity"].tap()
        let logged = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@ AND label CONTAINS %@", "Swiggy", "340.00")).firstMatch
        XCTAssertTrue(logged.waitForExistence(timeout: 15), "The new row is in Activity")

        app.tabBars.buttons["Bills"].tap()
        let unpaid = app.descendants(matching: .any)["bills.unpaid"]
        XCTAssertTrue(unpaid.waitForExistence(timeout: 15))
        let markPaid = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "bills.markPaid.")).firstMatch
        if markPaid.waitForExistence(timeout: 5) {
            let before = unpaid.label
            markPaid.tap()
            let changed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label != %@", before), object: unpaid)
            await fulfillment(of: [changed], timeout: 10)
            attach(app, name: "Bills after Mark paid")
        }

        // The seeded electricity bill falls outside the current month in its last five days.
        let bescom = app.buttons["bills.markPaid.Bescom"]
        if bescom.exists {
            app.buttons["log.accessory"].tap()
            XCTAssertTrue(amount.waitForExistence(timeout: 5))
            amount.tap()
            amount.typeText("1875")
            payee.tap()
            payee.typeText("BESCOM")
            app.buttons["log.save"].tap()
            XCTAssertTrue(bescom.waitForExistence(timeout: 10))
            let previous = unpaid.label
            bescom.tap()
            let link = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Link ")).firstMatch
            XCTAssertTrue(link.waitForExistence(timeout: 5))
            XCTAssertTrue(link.label.contains("1,875.00"))
            XCTAssertEqual(unpaid.label, previous)
            attach(app, name: "Link payment")
            link.tap()
            XCTAssertTrue(bescom.waitForNonExistence(timeout: 10))
            XCTAssertNotEqual(unpaid.label, previous)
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

    #if targetEnvironment(simulator)
    @MainActor
    func testReceiptAndCaptureCancellation() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["WORTHNOOK_RECEIPT_FIXTURE"] == "1")
        let app = XCUIApplication()
        signInSeededServer(app, base: serverURL())
        app.buttons["log.accessory"].tap()
        app.buttons["capture.receipt"].tap()
        let receipt = app.images.matching(NSPredicate(format: "label BEGINSWITH[c] 'Photo,'")).firstMatch
        guard receipt.waitForExistence(timeout: 12) else {
            attach(app, name: "Picker failure")
            XCTFail("Receipt missing from Photos")
            return
        }
        attach(app, name: "Sample receipt in Photos")
        receipt.tap()
        let amount = app.textFields["form.amount"]
        let parsed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value BEGINSWITH %@", "252"), object: amount)
        XCTAssertEqual(XCTWaiter.wait(for: [parsed], timeout: 15), .completed)
        attach(app, name: "Receipt draft")
        for (id, title) in [("nearby", "Choose payee"), ("voice", "Voice entry")] {
            app.buttons["capture." + id].tap()
            let bar = app.navigationBars[title]
            XCTAssertTrue(bar.waitForExistence(timeout: 6))
            let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            let deny = springboard.alerts.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'allow' AND label BEGINSWITH[c] 'don'")).firstMatch
            if deny.waitForExistence(timeout: 3) { deny.tap() }
            attach(app, name: title)
            bar.buttons["Cancel"].tap()
            XCTAssertTrue(bar.waitForNonExistence(timeout: 5))
            XCTAssertTrue((amount.value as? String)?.hasPrefix("252") == true)
        }
        app.navigationBars["Log"].buttons["Cancel"].tap()
        XCTAssertTrue(app.buttons["log.accessory"].waitForExistence(timeout: 5))
    }
    #endif
}
