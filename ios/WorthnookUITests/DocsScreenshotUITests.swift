import XCTest

/// Captures the iPhone screens the docs site shows, in light and dark.
/// website/scripts/export-ios-screenshots.py reads these attachment names.
final class DocsScreenshotUITests: XCTestCase {
    private var base: String { ProcessInfo.processInfo.environment["WORTHNOOK_TEST_URL"] ?? "" }

    override func setUp() { continueAfterFailure = false }

    override func tearDown() { XCUIDevice.shared.appearance = .light }

    @MainActor
    func testCaptureDocsScreens() async throws {
        guard !base.isEmpty, await seededUser(base: base) != nil else {
            throw XCTSkip("Start the seeded server with ios/scripts/run-uitest.sh.")
        }
        guard try await aiEnabled(base: base) else {
            throw XCTSkip("Set WORTHNOOK_TEST_STATEMENT_MODEL=1 so Log can read a typed line.")
        }
        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        for (appearance, suffix) in [(XCUIDevice.Appearance.light, ""), (.dark, "-dark")] {
            XCUIDevice.shared.appearance = appearance
            try captureTabs(app, suffix: suffix)
            try captureLog(app, suffix: suffix)
        }
    }

    @MainActor private func captureTabs(_ app: XCUIApplication, suffix: String) throws {
        XCTAssertTrue(selectTab("Home", in: app))
        XCTAssertTrue(app.descendants(matching: .any)["home.readyToAssign"].waitForExistence(timeout: 15))
        attach(app, "overview" + suffix)

        XCTAssertTrue(selectTab("Plan", in: app))
        XCTAssertTrue(app.descendants(matching: .any)["plan.readyToAssign"].waitForExistence(timeout: 15))
        // The seed overspends Gifts & Festivals, the last Lifestyle row, so scroll it above the Log bar.
        let gifts = app.descendants(matching: .any)["plan.row.Gifts & Festivals"]
        for _ in 0..<16 where !gifts.exists || gifts.frame.maxY > app.frame.height * 0.62 { scroll(app, by: 120) }
        settleTabBar(app)
        XCTAssertGreaterThan(gifts.frame.minY, app.buttons["plan.filter.all"].frame.maxY, "The overspent row should be below the header")
        XCTAssertLessThan(gifts.frame.maxY, app.buttons["log.accessory"].frame.minY, "The overspent row should be above the Log bar")
        attach(app, "plan" + suffix)
        for _ in 0..<4 { app.swipeDown() }

        XCTAssertTrue(selectTab("Activity", in: app))
        XCTAssertTrue(app.navigationBars["Activity"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Period net"].waitForExistence(timeout: 15))
        // The day groups start below the period summary and the spending chart.
        scroll(app, by: 560)
        settleTabBar(app)
        attach(app, "activity" + suffix)
        for _ in 0..<4 { app.swipeDown() }
    }

    @MainActor private func captureLog(_ app: XCUIApplication, suffix: String) throws {
        app.buttons["log.accessory"].tap()
        XCTAssertTrue(app.navigationBars["Log"].waitForExistence(timeout: 10))
        let sentence = app.textFields["Transaction sentence"]
        if !sentence.waitForExistence(timeout: 3) {
            app.segmentedControls.buttons.element(boundBy: 0).tap()
        }
        XCTAssertTrue(sentence.waitForExistence(timeout: 5))
        sentence.tap()
        sentence.typeText("450 swiggy dinner yesterday from hdfc")
        app.buttons["log.readSentence"].tap()
        XCTAssertTrue(app.textFields["log.amount"].waitForExistence(timeout: 15))
        let amount = app.textFields["log.amount"]
        let read = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "450.00"), object: amount)
        XCTAssertEqual(XCTWaiter().wait(for: [read], timeout: 15), .completed, "The typed line should become a draft")
        // Reading switches Log to the form; Sentence shows the typed line above the same draft.
        app.segmentedControls.buttons["Sentence"].tap()
        XCTAssertEqual(sentence.value as? String, "450 swiggy dinner yesterday from hdfc")
        if app.buttons["Done"].exists { app.buttons["Done"].tap() }
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        attach(app, "log" + suffix)
        app.buttons["Close Log"].tap()
        XCTAssertTrue(app.navigationBars["Log"].waitForNonExistence(timeout: 10))
    }

    /// Drags the content up by `points` and holds, so the list stops without momentum.
    @MainActor private func scroll(_ app: XCUIApplication, by points: CGFloat) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
        let end = start.withOffset(CGVector(dx: 0, dy: -points))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.5)
    }

    /// Scrolling minimises the tab bar to the selected tab; tapping that tab expands it again.
    @MainActor private func settleTabBar(_ app: XCUIApplication) {
        let collapsed = app.tabBars.buttons.matching(NSPredicate(format: "value == %@", "Collapsed")).firstMatch
        if collapsed.waitForExistence(timeout: 2) { collapsed.tap() }
        XCTAssertTrue(app.tabBars.buttons["Home"].waitForExistence(timeout: 5), "The tab bar should be expanded for the capture")
    }

    @MainActor private func attach(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
