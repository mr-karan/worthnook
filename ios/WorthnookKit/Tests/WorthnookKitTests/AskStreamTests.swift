import Foundation
import Testing
@testable import WorthnookKit

@Test func askLinesParseIntoEvents() throws {
    #expect(try AskEvent.parse(line: #"data: {"type":"tool","name":"budget_plan","label":"budget_plan(2026-12)"}"#)
        == .tool(name: "budget_plan", label: "budget_plan(2026-12)"))
    #expect(try AskEvent.parse(line: #"data: {"type":"delta","text":"You have "}"#) == .delta("You have "))
    #expect(try AskEvent.parse(line: #"data:{"type":"done","tools":["budget_plan(2026-12)"]}"#) == .done(tools: ["budget_plan(2026-12)"]))
    #expect(try AskEvent.parse(line: #"data: {"type":"error","message":"The model timed out."}"#) == .error("The model timed out."))
    #expect(try AskEvent.parse(line: "") == nil)
    #expect(try AskEvent.parse(line: ": keep-alive") == nil)
    #expect(throws: APIError.incompatibleResponse) { try AskEvent.parse(line: #"data: {"type":"poem"}"#) }
}

@Test func askStreamsEventsInOrderWithTheBearerToken() async throws {
    let stream = [
        #"data: {"type":"tool","name":"budget_plan","label":"budget_plan(2026-12)"}"#,
        #"data: {"type":"delta","text":"₹1,05,092 "}"#,
        #"data: {"type":"delta","text":"is ready to assign."}"#,
        #"data: {"type":"done","tools":["budget_plan(2026-12)"]}"#,
    ].map { $0 + "\n\n" }.joined()
    let server = StubServer()
    server.route { _ in .reply(StubServer.Reply(headers: ["Content-Type": "text/event-stream"], body: Data(stream.utf8))) }
    let test = try TestGroup()
    let client = test.client(try await test.signIn(server))
    var events: [AskEvent] = []
    for try await event in AskStreamClient(client: client).ask([AskMessage(role: .user, content: "How much is ready to assign?")]) {
        events.append(event)
    }
    #expect(events == [.tool(name: "budget_plan", label: "budget_plan(2026-12)"), .delta("₹1,05,092 "), .delta("is ready to assign."),
                       .done(tools: ["budget_plan(2026-12)"])])
    let request = try #require(server.requests.last)
    #expect(request.url.path == "/api/v1/ai/ask")
    #expect(request.header("Authorization") == "Bearer \(StubServer.token)")
    let body = try JSONDecoder().decode(AskBody.self, from: try #require(request.body))
    #expect(body.messages == [AskMessage(role: .user, content: "How much is ready to assign?")])
}

@Test func askWithAIOffThrowsUnavailable() async throws {
    let server = StubServer()
    server.route { _ in StubServer.fixtureReply("error-ai-unavailable", status: 503) }
    let test = try TestGroup()
    let client = test.client(try await test.signIn(server))
    await #expect(throws: APIError.aiUnavailable) {
        for try await _ in AskStreamClient(client: client).ask([AskMessage(role: .user, content: "Hi")]) {}
    }
}

@Test func askAfterRevocationEndsTheSession() async throws {
    let server = StubServer()
    server.route { _ in StubServer.fixtureReply("error-unauthorized", status: 401) }
    let test = try TestGroup()
    let client = test.client(try await test.signIn(server))
    await #expect(throws: APIError.signedOut) {
        for try await _ in AskStreamClient(client: client).ask([AskMessage(role: .user, content: "Hi")]) {}
    }
    #expect(try test.store.current() == nil)
}
