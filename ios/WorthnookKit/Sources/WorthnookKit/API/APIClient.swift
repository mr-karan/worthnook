import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(WidgetKit)
import WidgetKit
#endif

public struct ValidationIssue: Codable, Sendable, Equatable {
    public let path: String; public let message: String
}
public enum DocumentRefusal: Sendable, Equatable {
    case passwordRequired
    case passwordIncorrect(String)
    case unreadable(String)
}

public enum APIError: Error, Sendable, Equatable {
    case validation([ValidationIssue]), notFound, conflict(sourceIdentity: String?), conflictCandidates([String]), projectionInvalid(rule: String?)
    case rateLimited(retryAfter: Int?), aiUnavailable, unreachable, server(String, status: Int? = nil)
    /// The session ended: the server answered 401 or deleted the cookie, it
    /// expired, or this phone signed out or in as someone else. Sign in again.
    case signedOut
    /// The phone could not read its saved sign-in, for example before first unlock.
    /// Not a sign-out: nothing is ended and no cached data is shown.
    case storageUnavailable
    case document(DocumentRefusal)

    public static func map(status: Int, data: Data, retryAfter: String? = nil) -> APIError {
        let envelope = try? JSONDecoder().decode(ErrorEnvelope.self, from: data)
        switch envelope?.code {
        case "validation_failed": return .validation(envelope?.issues ?? [])
        case "not_found": return .notFound
        case "source_identity_conflict": return .conflict(sourceIdentity: envelope?.transactionId)
        case "conflict": return envelope?.candidates.map(APIError.conflictCandidates) ?? .conflict(sourceIdentity: nil)
        case "projection_invalid": return .projectionInvalid(rule: envelope?.rule ?? envelope?.error)
        case "rate_limited": return .rateLimited(retryAfter: retryAfter.flatMap(Int.init))
        case "unauthorized": return .signedOut
        case "unavailable", "ai_unavailable", "ai_not_configured": return .aiUnavailable
        case "password_required": return .document(.passwordRequired)
        case "password_incorrect": return .document(.passwordIncorrect(envelope?.error ?? "The password does not open this PDF."))
        case "empty_file", "unreadable_file", "unsupported_file_type", "file_too_large", "statement_too_long":
            return .document(.unreadable(envelope?.error ?? "The server cannot read this file."))
        default:
            switch status {
            case 400, 422: return .validation(envelope?.issues ?? [])
            case 401: return .signedOut
            case 404: return .notFound
            case 409: return envelope?.candidates.map(APIError.conflictCandidates) ?? .conflict(sourceIdentity: envelope?.transactionId)
            case 429: return .rateLimited(retryAfter: retryAfter.flatMap(Int.init))
            case 503: return .aiUnavailable
            default: return .server(envelope?.error ?? "HTTP \(status)", status: status)
            }
        }
    }
    var shouldRetryEvidence: Bool {
        switch self {
        case .unreachable, .rateLimited, .aiUnavailable: return true
        case .server(_, let status):
            guard let status else { return true }
            return status == 408 || status >= 500
        case .validation, .notFound, .conflict, .conflictCandidates, .projectionInvalid, .signedOut, .storageUnavailable, .document: return false
        }
    }
}
private struct ErrorEnvelope: Decodable { let error: String; let code: String?; let issues: [ValidationIssue]?; let transactionId: String?; let rule: String?; let candidates: [String]? }

/// Sends requests as one signed-in session and nobody else.
///
/// Before every request it reads that session's cookie from the Keychain, so a
/// sign-out or a new sign-in in any process stops this client's next request.
/// It sends the cookie and the exact `Origin`, never an API key, and applies the
/// renewal or deletion cookie of every response to its own session only.
public actor APIClient {
    private struct Binding: Sendable {
        let session: Session
        let store: SessionStore
        let cache: ResponseCache
    }
    private let binding: Binding?
    private let transport: URLSession
    private let onEnded: @Sendable (Session) -> Void
    nonisolated let session: Session?
    public nonisolated var identity: SessionIdentity? { session?.identity }

    public nonisolated func userID() throws -> String {
        guard let session else { throw APIError.signedOut }
        return session.user.id
    }

    public init(session: Session?, group: AppGroup, onEnded: @escaping @Sendable (Session) -> Void = { _ in }) {
        self.init(session: session, store: group.sessions, transport: group.sessions.transport, onEnded: onEnded)
    }

    init(session: Session?, store: SessionStore, transport: URLSession, onEnded: @escaping @Sendable (Session) -> Void = { _ in }) {
        self.session = session
        binding = session.map { Binding(session: $0, store: store, cache: ResponseCache(directory: store.partition(for: $0.generation))) }
        self.transport = transport
        self.onEnded = onEnded
    }

    private func currentCookie(_ binding: Binding) throws -> SessionCookie {
        let cookie: SessionCookie?
        do { cookie = try binding.store.cookie(for: binding.session.generation) }
        catch { throw APIError.storageUnavailable }
        guard let cookie else {
            onEnded(binding.session)
            throw APIError.signedOut
        }
        return cookie
    }

    private func end(_ binding: Binding) -> APIError {
        do { try binding.store.end(binding.session.generation) }
        catch { return .storageUnavailable }
        onEnded(binding.session)
        return .signedOut
    }

    public func cached<T: Decodable & Sendable>(_ type: T.Type, path: String, query: [URLQueryItem] = []) async -> (value: T, fetchedAt: Date)? {
        guard let binding, (try? binding.store.cookie(for: binding.session.generation)) != nil,
              let entry = try? await binding.cache.load(path: path, query: query),
              let value = try? JSONDecoder().decode(T.self, from: entry.body) else { return nil }
        return (value, entry.fetchedAt)
    }

    private func send<T: Decodable & Sendable>(_ method: String = "GET", _ path: String, query: [URLQueryItem] = [], body: (any Encodable & Sendable)? = nil, form: MultipartForm? = nil, timeout: TimeInterval? = nil, invalidating: [String] = []) async throws -> T {
        guard let binding else { throw APIError.signedOut }
        let cookie = try currentCookie(binding)
        let server = binding.session.server
        var components = URLComponents(url: server.baseURL.appending(path: "api/v1/\(path)"), resolvingAgainstBaseURL: false)!
        if !query.isEmpty {
            components.queryItems = query
            components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        var request = URLRequest(url: components.url!)
        request.httpMethod = method
        request.setValue(server.serialized, forHTTPHeaderField: "Origin")
        request.setValue("\(SessionCookie.name(for: server))=\(cookie.value)", forHTTPHeaderField: "Cookie")
        if let body { request.httpBody = try JSONEncoder().encode(AnyEncodable(body)); request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let form { request.httpBody = form.body; request.setValue(form.contentType, forHTTPHeaderField: "Content-Type") }
        if let timeout { request.timeoutInterval = timeout }
        let (data, http) = try await transport.exchange(request)
        switch SessionCookieEvidence(response: http, server: server) {
        case .deleted: throw end(binding)
        case .issued(let renewed): binding.store.apply(renewed, to: binding.session.generation)
        case .absent, .malformed: break
        }
        if http.statusCode == 401 { throw end(binding) }
        if method == "GET" { try Task.checkCancellation() }
        guard (200..<300).contains(http.statusCode) else { throw APIError.map(status: http.statusCode, data: data, retryAfter: http.value(forHTTPHeaderField: "Retry-After")) }
        if method != "GET" {
            // The server committed the write, so a session that ended or storage
            // that cannot be read now only skips the cache work.
            if (try? binding.store.cookie(for: binding.session.generation)) != nil {
                for prefix in invalidating { try? await binding.cache.invalidate(pathPrefix: prefix) }
            }
            #if canImport(WidgetKit)
            if !invalidating.isEmpty { WidgetCenter.shared.reloadAllTimelines() }
            #endif
            return try JSONDecoder().decode(T.self, from: data)
        }
        let current: Bool
        do { current = try binding.store.cookie(for: binding.session.generation) != nil }
        catch { throw APIError.storageUnavailable }
        guard current else {
            onEnded(binding.session)
            throw APIError.signedOut
        }
        let decoded = try JSONDecoder().decode(T.self, from: data)
        try? await binding.cache.store(data, method: method, path: path, query: query)
        return decoded
    }
    public func health() async throws -> Health { try await send("GET", "health") }
    public func users() async throws -> Users { try await send("GET", "users") }
    public func accounts() async throws -> [Account] { let value: AccountsEnvelope = try await send("GET", "accounts"); return value.accounts }
    public func categories() async throws -> [Category] { let value: CategoriesEnvelope = try await send("GET", "categories"); return value.categories }
    public func categoryGroups() async throws -> [CategoryGroup] { let value: GroupsEnvelope = try await send("GET", "category-groups"); return value.groups }
    public func payees() async throws -> [Payee] { let value: PayeesEnvelope = try await send("GET", "payees"); return value.payees }
    public func tags() async throws -> [Tag] { let value: TagsEnvelope = try await send("GET", "tags"); return value.tags }
    public func search(_ query: SearchQuery) async throws -> SearchPage { try await send("GET", "transactions/search", query: query.parameters) }
    public func transaction(_ id: String) async throws -> TransactionEnvelope { try await send("GET", "transactions/\(id)") }
    public func deleteTransaction(_ id: String) async throws -> DeletedTransaction {
        try await send("DELETE", "transactions/\(id)", invalidating: ["transactions", "accounts", "captures", "overview", "reports"])
    }
    public func patchTransaction(_ id: String, changes: TransactionPatch) async throws -> TransactionEnvelope { try await send("PATCH", "transactions/\(id)", body: changes, invalidating: ["transactions", "overview", "reports"]) }
    public func putTags(_ ids: [String], on id: String) async throws -> TransactionEnvelope { try await send("PUT", "transactions/\(id)/tags", body: TagsBody(tagIds: ids), invalidating: ["transactions"]) }
    /// The server sends the recording to its speech-to-text provider and keeps nothing.
    public func transcribe(_ audio: Data, format: VoiceNoteFormat) async throws -> String {
        let result: TranscribeResult = try await send("POST", "ai/transcribe", body: TranscribeBody(audioBase64: audio.base64EncodedString(), format: format))
        return result.transcript
    }
    public func parseQuickEntry(_ request: QuickEntryRequest) async throws -> QuickEntryDraft { try await send("POST", "ai/quick-entry/parse", body: request) }
    public func createTransaction(_ input: TransactionInput) async throws -> TransactionEnvelope { try await send("POST", "transactions", body: input, invalidating: ["transactions", "overview", "reports", "accounts"]) }
    /// A person says the row is a card payment. Several possible other legs is a `conflictCandidates` error; send one back.
    public func convertToTransfer(_ id: String, counterpartAccountId: String, counterpartTransactionId: String? = nil) async throws -> CardConversion {
        try await send("POST", "transactions/\(id)/convert-to-transfer", body: TransferConversionBody(counterpartAccountId: counterpartAccountId, counterpartTransactionId: counterpartTransactionId),
                       invalidating: ["transactions", "accounts", "overview", "reports", "budget"])
    }
    public func overview(asOf: LedgerDate? = nil) async throws -> Overview {
        var query = [URLQueryItem(name: "period", value: "month")]; if let asOf { query.append(.init(name: "asOf", value: asOf.rawValue)) }
        return try await send("GET", "overview", query: query)
    }
    public func periodReport(startDate: LedgerDate, endDate: LedgerDate) async throws -> PeriodReport { try await send("GET", "reports/period", query: [.init(name: "startDate", value: startDate.rawValue), .init(name: "endDate", value: endDate.rawValue)]) }
    public func history(months: Int = 6, endMonth: String? = nil) async throws -> [HistoryMonth] {
        var query = [URLQueryItem(name: "months", value: String(months))]; if let endMonth { query.append(.init(name: "endMonth", value: endMonth)) }
        return try await send("GET", "reports/history", query: query)
    }
    public func standing() async throws -> Standing { try await send("GET", "standing") }
    public func budgetPlan(month: String? = nil) async throws -> BudgetPlan {
        try await send("GET", "budget/plan", query: month.map { [URLQueryItem(name: "month", value: $0)] } ?? [])
    }
    public func assignBudget(categoryId: String, month: String, assignedCents: Int) async throws -> BudgetPlan {
        try await send("POST", "budget/assign", body: AssignBody(categoryId: categoryId, month: month, assignedCents: assignedCents), invalidating: ["budget"])
    }
    public func moveBudget(month: String, fromCategoryId: String?, toCategoryId: String, amountCents: Int) async throws -> BudgetPlan {
        try await send("POST", "budget/move", body: MoveBody(month: month, fromCategoryId: fromCategoryId, toCategoryId: toCategoryId, amountCents: amountCents), invalidating: ["budget"])
    }
    public func setTarget(_ target: CategoryTarget, categoryId: String, month: String) async throws -> BudgetPlan {
        try await send("PUT", "budget/targets/\(categoryId)", body: TargetBody(month: month, target: target), invalidating: ["budget"])
    }
    public func clearTarget(categoryId: String, month: String) async throws -> BudgetPlan {
        try await send("DELETE", "budget/targets/\(categoryId)", query: [URLQueryItem(name: "month", value: month)], invalidating: ["budget"])
    }
    public func autoAssignPreview(month: String, categoryId: String? = nil) async throws -> AutoAssignPreview {
        var query = [URLQueryItem(name: "month", value: month)]
        if let categoryId { query.append(.init(name: "categoryId", value: categoryId)) }
        return try await send("GET", "budget/auto-assign", query: query)
    }
    public func autoAssign(month: String, strategy: AutoAssignStrategy, categoryIds: [String]? = nil) async throws -> BudgetPlan {
        try await send("POST", "budget/auto-assign", body: AutoAssignBody(month: month, strategy: strategy, categoryIds: categoryIds), invalidating: ["budget"])
    }
    public func ingestSMS(sender: String, body: String, receivedAt: Int, capturedBy: String) async throws -> IngestCapture {
        try await send("POST", "sms/ingest", body: SMSBody(sender: sender, body: body, receivedAt: receivedAt, capturedBy: capturedBy), invalidating: ["captures", "transactions", "overview", "reports", "accounts"])
    }
    public func captures(status: [String] = [], cursor: String? = nil, limit: Int? = nil, transactionId: String? = nil) async throws -> CapturePage {
        var query = status.map { URLQueryItem(name: "status", value: $0) }
        if let cursor { query.append(.init(name: "cursor", value: cursor)) }
        if let limit { query.append(.init(name: "limit", value: String(limit))) }
        if let transactionId { query.append(.init(name: "transactionId", value: transactionId)) }
        return try await send("GET", "captures", query: query)
    }
    public func capture(_ id: String) async throws -> CaptureEnvelope { try await send("GET", "captures/\(id)") }
    public func confirmCapture(_ id: String, input: CaptureConfirmInput) async throws -> CaptureConfirmation {
        try await send("POST", "captures/\(id)/confirm", body: input, invalidating: ["captures", "transactions", "overview", "reports", "accounts"])
    }
    public func dismissCapture(_ id: String) async throws -> CaptureDelete {
        try await send("POST", "captures/\(id)/dismiss", body: EmptyBody(), invalidating: ["captures"])
    }
    /// The server reads the file for this request and keeps nothing; the password is sent only when given.
    /// Reading runs a model over every chunk, so it may take far longer than an ordinary request.
    public func uploadStatement(_ file: StatementFile, accountId: String, password: String? = nil) async throws -> StatementUpload {
        var form = MultipartForm()
        form.append(name: "accountId", value: accountId)
        if let password { form.append(name: "password", value: password) }
        form.append(name: "file", fileName: file.name, mimeType: file.mimeType, data: file.data)
        return try await send("POST", "import/statements", form: form.finished(), timeout: 300)
    }
    /// Books only the selected lines that are still missing; the server reconciles again before it writes.
    public func confirmStatement(accountId: String, lines: [StatementConfirmLine], selectedLineIds: [String]) async throws -> StatementConfirmation {
        try await send("POST", "import/confirm", body: StatementConfirmBody(accountId: accountId, lines: lines, selectedMissingLineIds: selectedLineIds),
                       invalidating: ["transactions", "overview", "reports", "accounts", "budget"])
    }
    public func reparseCapture(_ id: String, parseHint: String) async throws -> IngestCapture {
        try await send("POST", "captures/\(id)/reparse", body: ReparseBody(parseHint: parseHint), invalidating: ["captures", "transactions", "overview", "reports", "accounts"])
    }
}
struct MultipartForm: Sendable {
    let boundary = "worthnook-\(UUID().uuidString)"
    private(set) var body = Data()
    var contentType: String { "multipart/form-data; boundary=\(boundary)" }

    mutating func append(name: String, value: String) {
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".utf8))
    }
    mutating func append(name: String, fileName: String, mimeType: String, data: Data) {
        let quoted = fileName.replacingOccurrences(of: "\"", with: "'").replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\n", with: "")
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"; filename=\"\(quoted)\"\r\nContent-Type: \(mimeType)\r\n\r\n".utf8))
        body.append(data)
        body.append(Data("\r\n".utf8))
    }
    func finished() -> MultipartForm {
        var form = self
        form.body.append(Data("--\(boundary)--\r\n".utf8))
        return form
    }
}
private struct AnyEncodable: Encodable { let value: any Encodable; init(_ value: any Encodable) { self.value = value }; func encode(to encoder: Encoder) throws { try value.encode(to: encoder) } }
private struct AccountsEnvelope: Decodable, Sendable { let accounts: [Account] }
private struct CategoriesEnvelope: Decodable, Sendable { let categories: [Category] }
private struct GroupsEnvelope: Decodable, Sendable { let groups: [CategoryGroup] }
private struct PayeesEnvelope: Decodable, Sendable { let payees: [Payee] }
private struct TagsEnvelope: Decodable, Sendable { let tags: [Tag] }
struct TagsBody: Encodable, Sendable { let tagIds: [String] }
struct TransferConversionBody: Encodable, Sendable { let counterpartAccountId: String; let counterpartTransactionId: String? }
public struct CardConversion: Codable, Sendable { public let transaction: Transaction; public let mirror: Transaction; public let linkedExisting: Bool }
struct SMSBody: Encodable, Sendable { let sender: String; let body: String; let receivedAt: Int; let capturedBy: String }
struct EmptyBody: Encodable, Sendable {}
struct ReparseBody: Encodable, Sendable { let parseHint: String }
