import Foundation
import Testing
import UniformTypeIdentifiers
@testable import WorthnookKit

// The fixtures come from a seeded server reading ios/WorthnookUITests/Fixtures/statement.csv
// (ios/scripts/generate-import-fixtures.ts). The ledger already held the Swiggy row.

private func fixture(_ name: String) throws -> Data {
    try Data(contentsOf: Bundle.module.resourceURL!.appendingPathComponent("Fixtures/\(name).json"))
}

@Test func statementUploadDecodesTheServerAnswer() throws {
    let upload = try JSONDecoder().decode(StatementUpload.self, from: fixture("statement-upload"))
    #expect(upload.source == .text)
    #expect(upload.currency == "INR")
    #expect(upload.readRows.count == 5)
    #expect(upload.readRows.map(\.line.payee) == ["Zomato", "Blinkit", "Meridian Software India", "Swiggy", "Uber"])
    #expect(upload.readRows.first?.line.amountCents == -45_437)
    #expect(upload.balanceCheck.status == .agrees)
    #expect(upload.balanceCheck.openingBalanceCents == 5_000_000)
    #expect(upload.refusedRows.isEmpty)
    #expect(upload.readRows.allSatisfy { $0.verified })
}

@Test func readRowsCarryTheServerVerdicts() throws {
    let upload = try JSONDecoder().decode(StatementUpload.self, from: fixture("statement-upload"))
    let rows = upload.readRows
    let swiggy = try #require(rows.first { $0.payee == "Swiggy" })
    #expect(swiggy.status == .recorded)
    #expect(swiggy.transactionIds.count == 1)
    #expect(!swiggy.bookable)
    #expect(!swiggy.selectedByDefault)
    let zomato = try #require(rows.first { $0.payee == "Zomato" })
    #expect(zomato.status == .new)
    #expect(zomato.bookable)
    #expect(zomato.selectedByDefault)
    #expect(zomato.lineId == "line-1")
    #expect(zomato.description == "UPI-ZOMATO LIMITED-zomato@hdfcbank-627512300002")
    #expect(zomato.categoryId != nil)
}

@Test func refusedAndCardPaymentRowsDecode() throws {
    let rows = Data(#"""
    [{"status":"card_payment","line":{"lineId":"l","importedId":"i","date":"2026-10-02","amountCents":-100,"payee":null,"notes":null},
      "source":2,"description":"CRED CLUB","balanceCents":null,"reference":null,"verified":true,"categoryId":null,"categorySource":"none",
      "transactionIds":[],"bookable":true,"selectedByDefault":false},
     {"status":"refused","source":3,"description":"08/09/26 | Mystery","reason":"amount_not_in_text",
      "refusal":"The amount is not on this line.","bookable":false,"selectedByDefault":false}]
    """#.utf8)
    let decoded = try JSONDecoder().decode([StatementRow].self, from: rows)
    guard case .read(let card) = decoded[0], case .refused(let refused) = decoded[1] else { Issue.record("Wrong row kinds"); return }
    #expect(card.status == .cardPayment)
    #expect(card.bookable && !card.selectedByDefault)
    #expect(card.payee == "CRED CLUB")
    #expect(refused == StatementRefusedRow(source: 3, description: "08/09/26 | Mystery", reason: "amount_not_in_text", refusal: "The amount is not on this line."))
}

@Test func statementConfirmationDecodes() throws {
    let result = try JSONDecoder().decode(StatementConfirmation.self, from: fixture("statement-confirm"))
    #expect(result.created == 3)
    #expect(result.createdIds.count == 3)
    #expect(result.enriched == 2)
}

@Test func confirmLinesSendNullsAndOnlyTheChosenCategory() throws {
    let upload = try JSONDecoder().decode(StatementUpload.self, from: fixture("statement-upload"))
    let line = StatementLine(lineId: "l", importedId: "i", date: try #require(LedgerDate(rawValue: "2026-10-02")), amountCents: -1, payee: nil, notes: nil)
    let encoded = try JSONEncoder().encode(StatementConfirmBody(accountId: upload.accountId, lines: [
        StatementConfirmLine(line: line),
        StatementConfirmLine(line: line, category: .uncategorised),
        StatementConfirmLine(line: line, category: .id("food")),
    ], selectedMissingLineIds: ["l"]))
    let json = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    let lines = try #require(json["lines"] as? [[String: Any]])
    #expect(lines[0]["payee"] is NSNull)
    #expect(lines[0]["notes"] is NSNull)
    #expect(lines[0]["categoryId"] == nil)
    #expect(lines[1]["categoryId"] is NSNull)
    #expect(lines[2]["categoryId"] as? String == "food")
    #expect(json["selectedMissingLineIds"] as? [String] == ["l"])
    #expect(json["reviewedBy"] == nil, "The confirm route is strict and takes no reviewer")
    #expect(json["force"] == nil)
}

@Test func statementRefusalsMapToDocumentErrors() throws {
    #expect(try APIError.map(status: 422, data: fixture("error-statement-password")) == .document(.passwordRequired))
    #expect(try APIError.map(status: 422, data: fixture("error-statement-empty")) == .document(.unreadable("The file is empty.")))
    let wrong = Data(#"{"error":"The password does not open this PDF.","code":"password_incorrect"}"#.utf8)
    #expect(APIError.map(status: 422, data: wrong) == .document(.passwordIncorrect("The password does not open this PDF.")))
    let off = Data(#"{"error":"Reading a statement needs AI, and AI is not configured on this server.","code":"ai_not_configured"}"#.utf8)
    #expect(APIError.map(status: 503, data: off) == .aiUnavailable)
}

@Test func multipartFormCarriesFieldsAndFile() throws {
    var form = MultipartForm()
    form.append(name: "accountId", value: "bank")
    form.append(name: "file", fileName: "a\"b.csv", mimeType: "text/csv", data: Data("x,y".utf8))
    let finished = form.finished()
    let body = try #require(String(data: finished.body, encoding: .utf8))
    #expect(finished.contentType == "multipart/form-data; boundary=\(finished.boundary)")
    #expect(body.contains("Content-Disposition: form-data; name=\"accountId\"\r\n\r\nbank\r\n"))
    #expect(body.contains("name=\"file\"; filename=\"a'b.csv\"\r\nContent-Type: text/csv\r\n\r\nx,y\r\n"))
    #expect(body.hasSuffix("--\(finished.boundary)--\r\n"))
}

@Test func statementFileTypes() {
    #expect(StatementFile.isSupported(name: "may.PDF"))
    #expect(StatementFile.isSupported(name: "may.csv"))
    #expect(StatementFile.isSupported(name: "may.xlsx"))
    #expect(!StatementFile.isSupported(name: "may.xls"))
    #expect(StatementFile(name: "s.xlsx", data: Data()).mimeType == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
}

@Test func inboxHandsOverOnceAndKeepsNothing() throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let inbox = StatementInbox(directory: directory)
    let older = try inbox.deposit(StatementFile(name: "april.csv", data: Data("a".utf8)))
    let token = try inbox.deposit(StatementFile(name: "../../may.pdf", data: Data("b".utf8)))
    #expect(!inbox.isEmpty)
    let file = try #require(inbox.take(token))
    #expect(file == StatementFile(name: "may.pdf", data: Data("b".utf8)))
    #expect(inbox.isEmpty, "Taking one file empties the inbox")
    #expect(inbox.take(older) == nil)
    #expect(!FileManager.default.fileExists(atPath: directory.path()))
}

@Test func inboxTakesTheNewestWithoutAToken() throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let inbox = StatementInbox(directory: directory)
    _ = try inbox.deposit(StatementFile(name: "april.csv", data: Data("a".utf8)))
    Thread.sleep(forTimeInterval: 0.02)
    _ = try inbox.deposit(StatementFile(name: "may.csv", data: Data("b".utf8)))
    #expect(inbox.take()?.name == "may.csv")
    #expect(inbox.isEmpty)
    #expect(inbox.take() == nil)
}

@Test func usersPublishCurrencyScales() throws {
    let data = Data(#"{"users":[],"currencyCode":"INR","minorDigits":2,"timezone":"UTC","aiEnabled":true,"currencies":[{"code":"INR","minorDigits":2},{"code":"JPY","minorDigits":0}]}"#.utf8)
    let users = try JSONDecoder().decode(Users.self, from: data)
    #expect(users.minorDigits(for: "JPY") == 0)
    #expect(users.minorDigits(for: "INR") == 2)
    #expect(users.minorDigits(for: "USD") == nil)
}

@Test func sharedStatementNamesKeepAReadableExtension() {
    #expect(StatementShare.fileName("May statement", type: .pdf) == "May statement.pdf")
    #expect(StatementShare.fileName("may.csv", type: .commaSeparatedText) == "may.csv")
    #expect(StatementShare.fileName(nil, type: .commaSeparatedText) == "statement.csv")
}

@Test func sharedPDFBecomesAStatementAndTextDoesNot() async {
    let pdf = NSItemProvider(item: Data("%PDF-1.4".utf8) as NSData, typeIdentifier: UTType.pdf.identifier)
    pdf.suggestedName = "hdfc-may"
    let file = await StatementShare.read([pdf])
    #expect(file == StatementFile(name: "hdfc-may.pdf", data: Data("%PDF-1.4".utf8)))
    let text = NSItemProvider(item: "Paid 450 at Cafe" as NSString, typeIdentifier: UTType.plainText.identifier)
    #expect(await StatementShare.read([text]) == nil)
}
