import XCTest
import WorthnookKit

final class OverviewUITests: XCTestCase {
    @MainActor
    func testConfiguredMonthWithoutModeToggle() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard environment["WORTHNOOK_TEST_ISOLATED"] == "1" else { throw XCTSkip("Requires an isolated ledger") }
        let base = environment["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:19002"
        guard let settingsURL = URL(string: base + "/api/v1/settings/salary-day"),
              let overviewURL = URL(string: base + "/api/v1/overview") else { throw XCTSkip("Invalid fixture URL") }
        guard await seededUser(base: base) != nil else {
            return XCTFail("The seeded dev user cannot sign in at \(base).")
        }
        var settings = URLRequest(url: settingsURL)
        settings.httpMethod = "PUT"
        try await authorize(&settings, base: base)
        settings.setValue("application/json", forHTTPHeaderField: "content-type")
        settings.httpBody = Data(#"{"salaryDay":26}"#.utf8)
        let (_, response) = try await URLSession.shared.data(for: settings)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        var request = URLRequest(url: overviewURL)
        try await authorize(&request, base: base)
        let (data, _) = try await URLSession.shared.data(for: request)
        let overview = try JSONDecoder().decode(Overview.self, from: data)
        XCTAssertEqual(overview.period.salaryDay, 26)
        XCTAssertNotNil(overview.period.month)
        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        XCTAssertTrue(openSpendingDetails(app))
        let range = app.staticTexts["overview.monthRange"]
        XCTAssertTrue(range.waitForExistence(timeout: 15))
        XCTAssertTrue(range.label.contains("26"))
        XCTAssertTrue(range.label.contains("25"))
        XCTAssertTrue(app.staticTexts["overview.throughDate"].exists)
        XCTAssertFalse(app.segmentedControls["overview.period"].exists)
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = "Configured month Overview"
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTAssertTrue(selectTab("Activity", in: app))
        let period = app.buttons["registerPeriod"]
        XCTAssertTrue(period.waitForExistence(timeout: 10))
        period.tap()
        XCTAssertTrue(app.buttons["Last month"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["This cycle"].exists)
        app.buttons["Last month"].tap()
        XCTAssertTrue(app.staticTexts["Daily spending"].waitForExistence(timeout: 10))
        let activity = XCTAttachment(screenshot: app.screenshot())
        activity.name = "Configured previous month Activity"
        activity.lifetime = .keepAlways
        add(activity)
    }

    /// An Overview cached before household months has no `period.month`. The
    /// period reports must load from it, and History must load once the fresh
    /// response brings the month.
    @MainActor
    func testBreakdownsLoadOverCachedOverviewWithoutMonth() async throws {
        #if !targetEnvironment(simulator)
        throw XCTSkip("Seeds the app's response cache through the simulator file system")
        #else
        let environment = ProcessInfo.processInfo.environment
        let base = environment["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999"
        guard await seededUser(base: base) != nil else {
            throw XCTSkip("Start seeded server at \(base)")
        }
        let cacheQuery = [URLQueryItem(name: "period", value: "month")]
        guard let overviewURL = URL(string: base + "/api/v1/overview?period=month") else { throw XCTSkip("Invalid seeded server URL") }
        var request = URLRequest(url: overviewURL)
        try await authorize(&request, base: base)
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        var body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var period = try XCTUnwrap(body["period"] as? [String: Any])
        XCTAssertNotNil(period.removeValue(forKey: "month"))
        body["period"] = period
        let stale = try JSONSerialization.data(withJSONObject: body)

        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        let cache = ResponseCache(directory: try sessionPartition())
        let deadline = Date().addingTimeInterval(15)
        while try await cache.load(path: "overview", query: cacheQuery) == nil, Date() < deadline {
            try await Task.sleep(for: .milliseconds(250))
        }
        try await cache.store(stale, path: "overview", query: cacheQuery)

        XCTAssertTrue(openSpendingDetails(app))
        XCTAssertTrue(app.staticTexts["Categories"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Six-month history"].waitForExistence(timeout: 15))
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = "Overview over a cached response without a month"
        attachment.lifetime = .keepAlways
        add(attachment)
        #endif
    }

    private func sessionPartition() throws -> URL {
        let root = try appGroupContainer().appending(path: "response-cache")
        let partitions = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
            .filter { UUID(uuidString: $0.lastPathComponent) != nil }
        guard partitions.count == 1, let partition = partitions.first else { throw XCTSkip("Expected one session cache partition under \(root.path)") }
        return partition
    }

    /// The runner has no App Group entitlement, so `containerURL` returns nil.
    /// The simulator does not sandbox it, so find the group by its metadata.
    private func appGroupContainer() throws -> URL {
        let group = "group.dev.mrkaran.worthnook"
        let groups = URL(fileURLWithPath: NSHomeDirectory())
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Shared/AppGroup")
        for container in try FileManager.default.contentsOfDirectory(at: groups, includingPropertiesForKeys: nil) {
            let metadata = container.appending(path: ".com.apple.mobile_container_manager.metadata.plist")
            guard let data = try? Data(contentsOf: metadata),
                  let values = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
                  values["MCMMetadataIdentifier"] as? String == group else { continue }
            return container
        }
        throw XCTSkip("App Group \(group) not found under \(groups.path)")
    }

    @MainActor
    func testHeadlineMatchesSeededServer() async throws {
        let environment = ProcessInfo.processInfo.environment
        let base = environment["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999"
        guard let usersURL = URL(string: base + "/api/v1/users"),
              let overviewURL = URL(string: base + "/api/v1/overview?period=month") else {
            throw XCTSkip("Invalid seeded server URL")
        }
        func request(_ url: URL) async throws -> URLRequest {
            var value = URLRequest(url: url)
            try await authorize(&value, base: base)
            return value
        }
        var probe = try await request(usersURL)
        probe.timeoutInterval = 3
        guard let (usersData, usersResponse) = try? await URLSession.shared.data(for: probe),
              (usersResponse as? HTTPURLResponse)?.statusCode == 200 else {
            throw XCTSkip("Start the seeded authenticated server for the Overview flow.")
        }
        let (overviewData, overviewResponse) = try await URLSession.shared.data(for: try await request(overviewURL))
        XCTAssertEqual((overviewResponse as? HTTPURLResponse)?.statusCode, 200)
        let users = try JSONDecoder().decode(Users.self, from: usersData)
        let overview = try JSONDecoder().decode(Overview.self, from: overviewData)
        let expected = MoneyFormatter(currencyCode: users.currencyCode, minorDigits: users.minorDigits)
            .format(overview.flows.spendingCents)

        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        XCTAssertTrue(openSpendingDetails(app))
        let spending = app.descendants(matching: .any)["overview.spending"]
        XCTAssertTrue(spending.waitForExistence(timeout: 15))
        XCTAssertEqual(spending.label, "Spending, \(expected)")
        XCTAssertFalse(app.segmentedControls["overview.period"].exists)
        let monthRange = app.staticTexts["overview.monthRange"]
        XCTAssertTrue(monthRange.exists)
        if let fullEnd = overview.period.cycleEnd {
            XCTAssertTrue(monthRange.label.contains(String(Int(fullEnd.rawValue.suffix(2)) ?? 0)))
        }
        XCTAssertTrue(app.staticTexts["overview.throughDate"].exists)
        XCTAssertTrue(app.staticTexts["Spending over time"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Categories"].exists)
        XCTAssertTrue(app.staticTexts["Six-month history"].exists)
        app.buttons["Previous month"].tap()
        let previousAmount = app.descendants(matching: .any).matching(identifier: "overview.spending")
            .matching(NSPredicate(format: "label != %@", "Spending, \(expected)")).firstMatch
        XCTAssertTrue(previousAmount.waitForExistence(timeout: 15))
        app.buttons["Next month"].tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "overview.spending")
            .matching(NSPredicate(format: "label == %@", "Spending, \(expected)")).firstMatch.waitForExistence(timeout: 15))
        app.scrollViews.firstMatch.swipeDown()
        XCTAssertTrue(spending.waitForExistence(timeout: 10))
        XCTAssertEqual(spending.label, "Spending, \(expected)")
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = "Overview server headline"
        attachment.lifetime = .keepAlways
        add(attachment)
        app.swipeUp()
        let chartAttachment = XCTAttachment(screenshot: app.screenshot())
        chartAttachment.name = "Overview spending chart and categories"
        chartAttachment.lifetime = .keepAlways
        add(chartAttachment)
        app.swipeUp()
        let categoryAttachment = XCTAttachment(screenshot: app.screenshot())
        categoryAttachment.name = "Overview categories"
        categoryAttachment.lifetime = .keepAlways
        add(categoryAttachment)
        app.swipeUp()
        app.swipeUp()
        let historyAttachment = XCTAttachment(screenshot: app.screenshot())
        historyAttachment.name = "Overview history"
        historyAttachment.lifetime = .keepAlways
        add(historyAttachment)
        XCUIDevice.shared.appearance = .dark
        try await Task.sleep(for: .seconds(1))
        app.terminate()
        app.launch()
        XCTAssertTrue(openSpendingDetails(app))
        XCTAssertTrue(app.staticTexts["Spending over time"].waitForExistence(timeout: 15))
        let darkAttachment = XCTAttachment(screenshot: app.screenshot())
        darkAttachment.name = "Overview dark"
        darkAttachment.lifetime = .keepAlways
        add(darkAttachment)
        app.swipeUp()
        let darkCategories = XCTAttachment(screenshot: app.screenshot())
        darkCategories.name = "Overview dark categories"
        darkCategories.lifetime = .keepAlways
        add(darkCategories)
        app.swipeUp()
        app.swipeUp()
        let darkHistory = XCTAttachment(screenshot: app.screenshot())
        darkHistory.name = "Overview dark history"
        darkHistory.lifetime = .keepAlways
        add(darkHistory)
    }
}
