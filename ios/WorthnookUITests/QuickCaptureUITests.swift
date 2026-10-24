import UIKit
import XCTest

final class QuickCaptureUITests: XCTestCase {
    /// These tests write rows, so they run only against a server named explicitly for them, never a default one.
    private var base: String { ProcessInfo.processInfo.environment["WORTHNOOK_TEST_URL"] ?? "" }
    /// A page that shows one line of text, for the Safari share test. Unset skips that test.
    private var textPage: String? { ProcessInfo.processInfo.environment["WORTHNOOK_TEST_TEXT_PAGE"] }

    override func setUp() { continueAfterFailure = false }

    @MainActor
    func testPasteTextMakesEditableDraftThatSaves() async throws {
        try await requireReadingServer()
        let marker = "PasteText-\(UUID().uuidString.prefix(6))"
        let app = try openLog()
        UIPasteboard.general.string = "Paid 450 at Swiggy"
        pasteButton(in: app).tap()
        let amount = app.textFields["log.amount"]
        XCTAssertTrue(waitForValue("450.00", of: amount), "Pasted text should become a parsed draft")
        XCTAssertEqual(app.textFields["log.payee"].value as? String, "Swiggy")
        screenshot(app, name: "log-paste-text-draft")
        replaceText(of: app.textFields["log.payee"], with: marker, in: app)
        app.buttons["log.save"].tap()
        XCTAssertTrue(app.navigationBars["Log"].waitForNonExistence(timeout: 15))
        try await assertSaved(payee: marker, amountCents: -45_000)
    }

    /// One field with its own send, one icon row, one Cancel: no mode switch, no floating Read it, no Done.
    @MainActor
    func testComposeSheetSendsTheSentenceAndOffersTheFormAsALink() async throws {
        try await requireReadingServer()
        let app = try openLog()
        let sentence = app.textFields["Transaction sentence"]
        XCTAssertTrue(sentence.waitForExistence(timeout: 10))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "Log opens with the keyboard up")
        XCTAssertEqual(app.segmentedControls.count, 0)
        XCTAssertFalse(app.buttons["Done"].exists)
        XCTAssertFalse(app.buttons["Close"].exists)
        XCTAssertTrue(app.buttons["log.cancel"].exists)
        for id in ["log.camera", "log.photos", "log.paste"] { XCTAssertTrue(app.buttons[id].exists, id) }
        screenshot(app, name: "log-compose-empty")

        sentence.typeText("450 swiggy dinner yesterday from hdfc")
        let send = app.buttons["log.readSentence"]
        XCTAssertTrue(send.waitForExistence(timeout: 5) && send.isEnabled, "Text turns on the send button")
        let paste = app.buttons["log.paste"]
        XCTAssertLessThan(sentence.frame.maxY, paste.frame.minY, "The icon row sits below the field")
        XCTAssertLessThanOrEqual(paste.frame.maxY, app.keyboards.firstMatch.frame.minY + 1, "The icon row sits above the keyboard")
        screenshot(app, name: "log-compose-typed")
        send.tap()
        if app.descendants(matching: .any)["log.reading"].waitForExistence(timeout: 2) { screenshot(app, name: "log-compose-reading") }
        let amount = app.textFields["log.amount"]
        XCTAssertTrue(waitForValue("450.00", of: amount), "Send reads the sentence into a draft")
        XCTAssertEqual(sentence.value as? String, "450 swiggy dinner yesterday from hdfc", "The sentence stays above its draft")
        XCTAssertFalse(app.buttons["log.camera"].exists, "The draft's save bar replaces the icon row")
        screenshot(app, name: "log-compose-draft")

        app.buttons["log.cancel"].tap()
        XCTAssertTrue(app.navigationBars["Log"].waitForNonExistence(timeout: 10))
        app.open(URL(string: "worthnook://log")!)
        XCTAssertTrue(app.buttons["log.useForm"].waitForExistence(timeout: 10))
        let again = app
        again.buttons["log.useForm"].tap()
        XCTAssertTrue(again.textFields["log.amount"].waitForExistence(timeout: 5), "The link opens the form")
        XCTAssertFalse(again.textFields["Transaction sentence"].exists)
        again.buttons["log.useSentence"].tap()
        XCTAssertTrue(again.textFields["Transaction sentence"].waitForExistence(timeout: 5), "And goes back to the sentence")
    }

    @MainActor
    func testPasteImageMakesDraftFromReceipt() async throws {
        try await requireReadingServer()
        let marker = "PasteImage-\(UUID().uuidString.prefix(6))"
        let app = try openLog()
        UIPasteboard.general.image = receiptImage()
        pasteButton(in: app).tap()
        let amount = app.textFields["log.amount"]
        XCTAssertTrue(waitForValue("842.50", of: amount), "A pasted image should be read as a receipt")
        XCTAssertEqual((app.textFields["log.payee"].value as? String)?.lowercased(), "cafe nook")
        screenshot(app, name: "log-paste-image-draft")
        replaceText(of: amount, with: "840", in: app)
        replaceText(of: app.textFields["log.payee"], with: marker, in: app)
        app.buttons["log.save"].tap()
        XCTAssertTrue(app.navigationBars["Log"].waitForNonExistence(timeout: 15))
        try await assertSaved(payee: marker, amountCents: -84_000)
    }

    /// The runner adds Fixtures/receipt.png to the simulator's photo library, so the newest photo is the receipt.
    @MainActor
    func testPhotoLibraryMakesDraft() async throws {
        try await requireReadingServer()
        let app = try openLog()
        screenshot(app, name: "log-capture-actions")
        let camera = app.buttons["log.camera"]
        XCTAssertTrue(camera.exists)
        if camera.isEnabled {
            camera.tap()
            // The Simulator has no camera image for VisionKit to scan, so only opening and cancelling the scanner is checked.
            let cancel = app.buttons["Cancel"]
            XCTAssertTrue(cancel.waitForExistence(timeout: 10), "Camera should open the document camera")
            screenshot(app, name: "log-document-camera")
            cancel.tap()
            XCTAssertTrue(app.buttons["log.photos"].waitForExistence(timeout: 10), "Cancelling the scan should return to Log")
        }
        app.buttons["log.photos"].tap()
        // The picker runs out of process, so its cells are not in the app's tree. Wait for it, then tap the newest photo.
        _ = app.staticTexts["log.never"].waitForExistence(timeout: 4)
        screenshot(app, name: "log-photo-picker")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.16, dy: 0.43)).tap()
        XCTAssertTrue(waitForValue("842.50", of: app.textFields["log.amount"]), "A chosen photo should be read as a receipt")
        screenshot(app, name: "log-photo-draft")
        app.buttons["log.cancel"].tap()
    }

    @MainActor
    func testShareImageFromPhotos() async throws {
        try await requireReadingServer()
        let marker = "SharePhoto-\(UUID().uuidString.prefix(6))"
        try signInApp()
        let photos = try shareNewestPhoto()
        let amount = photos.textFields["share.amount"]
        XCTAssertTrue(waitForValue("842.50", of: amount, timeout: 40), "The shared image should become a parsed draft")
        screenshot(photos, name: "share-photo-draft")
        replaceText(of: photos.textFields["share.payee"], with: marker, in: photos)
        screenshot(photos, name: "share-photo-edited")
        photos.buttons["share.save"].tap()
        XCTAssertTrue(amount.waitForNonExistence(timeout: 15), "The extension should close after the server accepts the save")
        screenshot(photos, name: "share-photo-saved")
        try await assertSaved(payee: marker, amountCents: -84_250)
    }

    @MainActor
    func testShareWithoutReadingSavesFilledForm() async throws {
        try await requireServer()
        guard try await !aiEnabled(base: base) else { throw XCTSkip("This test requires the AI-off seeded server.") }
        let marker = "ShareForm-\(UUID().uuidString.prefix(6))"
        try signInApp()
        let photos = try shareNewestPhoto()
        let notice = photos.staticTexts["share.notice"]
        XCTAssertTrue(notice.waitForExistence(timeout: 20))
        XCTAssertTrue(notice.label.hasPrefix("Reading is off on this server."), notice.label)
        XCTAssertFalse(photos.staticTexts["share.error"].exists, "Reading being off is not a failure")
        XCTAssertFalse(photos.buttons["share.save"].isEnabled, "An empty form must not save")
        screenshot(photos, name: "share-form-without-reading")
        replaceText(of: photos.textFields["share.amount"], with: "842.50", in: photos)
        replaceText(of: photos.textFields["share.payee"], with: marker, in: photos)
        XCTAssertTrue(photos.staticTexts["share.effect"].waitForExistence(timeout: 5))
        photos.buttons["share.save"].tap()
        XCTAssertTrue(photos.textFields["share.amount"].waitForNonExistence(timeout: 15),
                      "The extension should close after the server accepts the save")
        try await assertSaved(payee: marker, amountCents: -84_250)
    }

    @MainActor
    func testShareSelectedTextFromSafari() async throws {
        try await requireReadingServer()
        guard let textPage, let page = URL(string: textPage) else { throw XCTSkip("WORTHNOOK_TEST_TEXT_PAGE is not set") }
        let marker = "ShareText-\(UUID().uuidString.prefix(6))"
        try signInApp()
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.launch()
        safari.open(page)
        let note = safari.webViews.textViews.firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 20))
        // A first-run Safari tip swallows the first touch on the page.
        let tipClose = safari.buttons["Close"].firstMatch
        if tipClose.waitForExistence(timeout: 3) { tipClose.tap() }
        // A long press selects one word, so the page uses a text area; the edit menu toggles on taps, so act on what it shows.
        let shareItem = menuEntry("Share…", in: safari)
        let selectAll = menuEntry("Select All", in: safari)
        let more = menuEntry("Forward", in: safari)
        for _ in 0..<6 where !shareItem.waitForExistence(timeout: 2) {
            if selectAll.exists { selectAll.tap() } else if more.exists { more.tap() } else { note.tap() }
        }
        XCTAssertTrue(shareItem.waitForExistence(timeout: 5))
        screenshot(safari, name: "safari-selected-text")
        shareItem.tap()
        openWorthnookShare(from: safari)
        let amount = safari.textFields["share.amount"]
        XCTAssertTrue(waitForValue("615.00", of: amount, timeout: 40), "The selected text should become a parsed draft")
        XCTAssertEqual(safari.textFields["share.payee"].value as? String, "Bistro")
        screenshot(safari, name: "share-text-draft")
        replaceText(of: safari.textFields["share.payee"], with: marker, in: safari)
        safari.buttons["share.save"].tap()
        XCTAssertTrue(amount.waitForNonExistence(timeout: 15))
        try await assertSaved(payee: marker, amountCents: -61_500)
    }

    @MainActor private func requireServer() async throws {
        guard !base.isEmpty else { throw XCTSkip("WORTHNOOK_TEST_URL is not set") }
        guard await seededUser(base: base) != nil else { throw XCTSkip("Seeded capture server unavailable") }
    }

    /// The reading tests need the model, and Log hides its capture actions when AI is off.
    @MainActor private func requireReadingServer() async throws {
        try await requireServer()
        guard try await aiEnabled(base: base) else {
            throw XCTSkip("AI is off on the test server. Set a model in server/.env to run capture reading tests.")
        }
    }

    @MainActor private func signInApp() throws {
        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        XCTAssertTrue(app.descendants(matching: .any)["home.readyToAssign"].waitForExistence(timeout: 12))
        app.terminate()
    }

    @MainActor private func openLog() throws -> XCUIApplication {
        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        XCTAssertTrue(app.descendants(matching: .any)["home.readyToAssign"].waitForExistence(timeout: 12))
        app.open(URL(string: "worthnook://log")!)
        XCTAssertTrue(app.navigationBars["Log"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["log.photos"].waitForExistence(timeout: 10), "Log must show its capture actions")
        return app
    }

    @MainActor private func pasteButton(in app: XCUIApplication) -> XCUIElement {
        let byID = app.buttons["log.paste"]
        let button = byID.waitForExistence(timeout: 3) ? byID : app.buttons["Paste"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 5))
        return button
    }

    /// An edit-menu entry. Its element type differs across iOS releases, so match by label.
    @MainActor private func menuEntry(_ label: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND (elementType == %d OR elementType == %d)",
                                                             label, XCUIElement.ElementType.menuItem.rawValue,
                                                             XCUIElement.ElementType.button.rawValue)).firstMatch
    }

    @MainActor private func shareNewestPhoto() throws -> XCUIApplication {
        let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
        photos.launch()
        // A fresh simulator covers the grid with a welcome sheet, then a notification prompt.
        let welcome = photos.buttons["Continue"]
        if welcome.waitForExistence(timeout: 3) { welcome.tap() }
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let deny = springboard.alerts.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Don")).firstMatch
        if deny.waitForExistence(timeout: 3) { deny.tap() }
        let thumbnail = photos.images.firstMatch
        guard thumbnail.waitForExistence(timeout: 15) else { throw XCTSkip("The photo library is empty") }
        // Photos 26 reports grid tiles as not hittable because their group takes the touch.
        photos.images.allElementsBoundByIndex.last?.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let share = photos.buttons["Share"].firstMatch
        XCTAssertTrue(share.waitForExistence(timeout: 10))
        share.tap()
        openWorthnookShare(from: photos)
        return photos
    }

    @MainActor private func openWorthnookShare(from host: XCUIApplication) {
        let target = host.cells.matching(identifier: "shareCell")["Worthnook"]
        XCTAssertTrue(target.waitForExistence(timeout: 10), "Worthnook should appear in the share sheet")
        screenshot(host, name: "share-sheet")
        target.tap()
    }

    @MainActor private func waitForValue(_ expected: String, of field: XCUIElement, timeout: TimeInterval = 30) -> Bool {
        let predicate = NSPredicate(format: "value == %@", expected)
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: field)], timeout: timeout) == .completed
    }

    @MainActor private func assertSaved(payee: String, amountCents: Int) async throws {
        var request = URLRequest(url: URL(string: "\(base)/api/v1/transactions/search?query=\(payee)")!)
        try await authorize(&request, base: base)
        let (data, _) = try await URLSession.shared.data(for: request)
        let rows = try XCTUnwrap((JSONSerialization.jsonObject(with: data) as? [String: Any])?["transactions"] as? [[String: Any]])
        XCTAssertEqual(rows.count, 1, "Exactly one row should be saved")
        let row = try XCTUnwrap(rows.first)
        XCTAssertEqual(row["payeeName"] as? String, payee)
        XCTAssertEqual(row["amountCents"] as? Int, amountCents)
        XCTAssertEqual(row["origin"] as? String, "manual")
    }

    private func receiptImage() -> UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: 600, height: 900)).image { context in
            UIColor.white.setFill(); context.fill(CGRect(x: 0, y: 0, width: 600, height: 900))
            ("CAFE NOOK\n\nTOTAL 842.50" as NSString).draw(at: CGPoint(x: 40, y: 60), withAttributes: [.font: UIFont.monospacedSystemFont(ofSize: 36, weight: .bold)])
        }
    }

    @MainActor private func screenshot(_ app: XCUIApplication, name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
