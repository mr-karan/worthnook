import XCTest

final class VoiceUITests: XCTestCase {
    private var base: String { ProcessInfo.processInfo.environment["WORTHNOOK_TEST_URL"] ?? "http://127.0.0.1:18999" }
    /// `say` recorded this file; the stub transcriber answers with the sentence it speaks.
    private let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/voice-note.m4a")

    override func setUp() { continueAfterFailure = false }

    @MainActor
    func testLogBarMicTranscribesIntoADraft() async throws {
        guard await seededUser(base: base) != nil else { throw XCTSkip("Seeded server unavailable") }
        guard try await Self.voiceEnabled(base: base) else { throw XCTSkip("Voice is off; run with WORTHNOOK_TEST_STATEMENT_MODEL=1.") }
        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        app.terminate()
        app.launchArguments = ["-voiceNoteFixture", fixture.path]
        app.launch()

        let mic = app.buttons["log.accessory.voice"]
        XCTAssertTrue(mic.waitForExistence(timeout: 15), "The Log bar offers a mic when the server can transcribe")
        mic.tap()
        XCTAssertTrue(app.descendants(matching: .any)["log.listening"].waitForExistence(timeout: 10), "Log opens listening")
        try await Task.sleep(for: .seconds(1))
        app.buttons["log.voice"].tap()

        let amount = app.textFields["log.amount"]
        let read = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "450.00"), object: amount)
        XCTAssertEqual(XCTWaiter().wait(for: [read], timeout: 30), .completed, "The spoken sentence becomes a draft")
        XCTAssertEqual(app.textFields["Transaction sentence"].value as? String, "450 swiggy dinner yesterday from hdfc", "The words stay above the draft")
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = "Voice note read into a draft"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    func testLogOpensOnTheSentenceWithTheKeyboardUp() async throws {
        guard await seededUser(base: base) != nil else { throw XCTSkip("Seeded server unavailable") }
        guard try await aiEnabled(base: base) else { throw XCTSkip("AI is off, so Log opens on the form.") }
        let app = XCUIApplication()
        signInSeededServer(app, base: base)
        app.buttons["log.accessory"].tap()
        let sentence = app.textFields["Transaction sentence"]
        XCTAssertTrue(sentence.waitForExistence(timeout: 10))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "The sentence takes focus on open")
        XCTAssertFalse(app.textFields["log.amount"].exists, "The form waits until the sentence is read")
    }

    private static func voiceEnabled(base: String) async throws -> Bool {
        var request = URLRequest(url: try XCTUnwrap(URL(string: base + "/api/v1/users")))
        try await authorize(&request, base: base)
        let (data, _) = try await URLSession.shared.data(for: request)
        let users = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        return users["voiceEnabled"] as? Bool == true
    }
}
