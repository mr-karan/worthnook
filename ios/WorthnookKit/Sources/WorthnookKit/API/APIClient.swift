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

/// The server writes its refusals as sentences, so each case keeps the server's words for the person to read.
public enum APIError: Error, Sendable, Equatable {
    case validation(String, [ValidationIssue])
    case notFound(String)
    case conflict(String)
    case rateLimited(retryAfter: Int?)
    /// The server has no AI model configured (503 `unavailable` on `/ai/*`).
    case aiUnavailable
    case unreachable
    /// A 401: the token was revoked, expired, or never valid. The session ends.
    case signedOut
    /// The Keychain is unreadable, for example before first unlock; not a sign-out, so nothing ends.
    case storageUnavailable
    /// A 2xx body this app cannot read: almost always a server older than the app, never a network fault.
    case incompatibleResponse
    case server(String, status: Int)

    public static func map(status: Int, data: Data, retryAfter: String? = nil) -> APIError {
        let envelope = try? JSONDecoder().decode(ErrorEnvelope.self, from: data)
        let message = envelope?.error ?? "The server answered HTTP \(status)."
        switch (envelope?.code, status) {
        case ("rate_limited", _), (_, 429): return .rateLimited(retryAfter: retryAfter.flatMap(Int.init))
        case ("unavailable", 503): return .aiUnavailable
        case ("unauthorized", _), (_, 401): return .signedOut
        case (_, 400), (_, 422): return .validation(message, envelope?.issues ?? [])
        case (_, 404): return .notFound(message)
        case (_, 409): return .conflict(message)
        default: return .server(message, status: status)
        }
    }

    /// What a person reads; the server's sentence when it sent one.
    public var message: String {
        switch self {
        case .validation(let message, _), .notFound(let message), .conflict(let message), .server(let message, _): message
        case .rateLimited(let seconds): "Too many requests. Wait \(seconds.map { "\($0) seconds" } ?? "a minute") and try again."
        case .aiUnavailable: "AI is not configured on this server."
        case .unreachable: "The server cannot be reached. Check its address and your connection."
        case .signedOut: "Your session ended. Log in again."
        case .storageUnavailable: "Worthnook cannot read its sign-in on this phone. Unlock the phone and try again."
        case .incompatibleResponse: "This server is older than the app. Update the server, then try again."
        }
    }
}
private struct ErrorEnvelope: Decodable { let error: String; let code: String?; let issues: [ValidationIssue]? }

/// Reads the token from the Keychain before every request, so a sign-out in any process stops the next one.
public actor APIClient {
    struct Binding: Sendable {
        let session: Session
        let store: SessionStore
        let cache: ResponseCache
    }
    let binding: Binding?
    let transport: URLSession
    private var ledgerRevision = 0
    private let onEnded: @Sendable (Session) -> Void
    public nonisolated let session: Session?

    public init(session: Session?, group: AppGroup, onEnded: @escaping @Sendable (Session) -> Void = { _ in }) {
        self.init(session: session, store: group.sessions, transport: group.sessions.transport, onEnded: onEnded)
    }

    init(session: Session?, store: SessionStore, transport: URLSession, onEnded: @escaping @Sendable (Session) -> Void = { _ in }) {
        self.session = session
        binding = session.map { Binding(session: $0, store: store, cache: ResponseCache(directory: store.partition(for: $0.generation))) }
        self.transport = transport
        self.onEnded = onEnded
    }

    /// A request for `path` with this session's Bearer token; throws `signedOut` when the Keychain no longer holds it.
    func authorizedRequest(_ method: String, _ path: String, query: [URLQueryItem] = [], body: (any Encodable & Sendable)? = nil) throws -> URLRequest {
        guard let binding else { throw APIError.signedOut }
        let token: String?
        do { token = try binding.store.token(for: binding.session.generation) }
        catch { throw APIError.storageUnavailable }
        guard let token else {
            onEnded(binding.session)
            throw APIError.signedOut
        }
        var components = URLComponents(url: binding.session.server.baseURL.appending(path: "api/v1/\(path)"), resolvingAgainstBaseURL: false)!
        if !query.isEmpty {
            components.queryItems = query
            components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        var request = URLRequest(url: components.url!)
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            request.httpBody = try JSONEncoder().encode(AnyEncodable(body))
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    /// A 401 ends this sign-in on the phone; the caller sees `signedOut`.
    func endSession() -> APIError {
        guard let binding else { return .signedOut }
        do { try binding.store.end(binding.session.generation) }
        catch { return .storageUnavailable }
        onEnded(binding.session)
        return .signedOut
    }

    public func cached<T: Decodable & Sendable>(_ type: T.Type, path: String, query: [URLQueryItem] = []) async -> (value: T, fetchedAt: Date)? {
        guard let binding, (try? binding.store.token(for: binding.session.generation)) != nil,
              let entry = try? await binding.cache.load(path: path, query: query),
              let value = try? JSONDecoder().decode(T.self, from: entry.body) else { return nil }
        return (value, entry.fetchedAt)
    }

    private func send<T: Decodable & Sendable>(_ method: String = "GET", _ path: String, query: [URLQueryItem] = [],
                                               body: (any Encodable & Sendable)? = nil) async throws -> T {
        guard let binding else { throw APIError.signedOut }
        let revision = ledgerRevision
        let request = try authorizedRequest(method, path, query: query, body: body)
        let (data, http) = try await transport.exchange(request)
        if http.statusCode == 401 { throw endSession() }
        if method == "GET" { try Task.checkCancellation() }
        guard (200..<300).contains(http.statusCode) else {
            throw APIError.map(status: http.statusCode, data: data, retryAfter: http.value(forHTTPHeaderField: "Retry-After"))
        }
        if method != "GET" && path != "ai/parse" && path != "budget/preview" {
            // A successful write commits even when this app cannot decode the new response.
            ledgerRevision += 1
            try? await binding.cache.invalidateAll()
            #if canImport(WidgetKit)
            WidgetCenter.shared.reloadAllTimelines()
            #endif
        }
        let decoded = try Self.decode(T.self, from: data)
        // Only these views read from disk. An older response must not undo a write's invalidation.
        if method == "GET", ledgerRevision == revision, ["bootstrap", "budget/plan", "accounts"].contains(path) {
            try? await binding.cache.store(data, path: path, query: query)
        }
        return decoded
    }

    private static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do { return try JSONDecoder().decode(type, from: data) }
        catch is DecodingError { throw APIError.incompatibleResponse }
    }

    // MARK: Launch and settings

    public func health() async throws -> Health { try await send("GET", "health") }
    /// `month` nil is the household's current month; only that one is the cold-launch cache.
    public func bootstrap(month: String? = nil) async throws -> Bootstrap {
        try await send("GET", "bootstrap", query: month.map { [URLQueryItem(name: "month", value: $0)] } ?? [])
    }
    public func settings() async throws -> LedgerSettings { try await send("GET", "settings") }
    public func updateSettings(_ patch: SettingsPatch) async throws -> LedgerSettings { try await send("PATCH", "settings", body: patch) }
    /// Ends every other session; this one stays signed in.
    public func changePassword(current: String, new: String) async throws {
        let _: OK = try await send("POST", "auth/password", body: PasswordBody(currentPassword: current, newPassword: new))
    }

    // MARK: Accounts

    public func accounts() async throws -> [Account] { let value: AccountsEnvelope = try await send("GET", "accounts"); return value.accounts }
    public func createAccount(_ draft: AccountDraft) async throws -> Account {
        let value: AccountEnvelope = try await send("POST", "accounts", body: draft); return value.account
    }
    public func updateAccount(_ id: String, _ draft: AccountDraft) async throws -> Account {
        let value: AccountEnvelope = try await send("PATCH", "accounts/\(id)", body: draft); return value.account
    }
    public func setAccountArchived(_ id: String, archived: Bool) async throws -> Account {
        let value: AccountEnvelope = try await send("PATCH", "accounts/\(id)", body: ArchiveBody(archived: archived)); return value.account
    }

    // MARK: Categories

    public func categoryGroups() async throws -> [CategoryGroup] { let value: GroupsEnvelope = try await send("GET", "category-groups"); return value.groups }
    public func categories() async throws -> [Category] { let value: CategoriesEnvelope = try await send("GET", "categories"); return value.categories }
    public func createGroup(_ input: CategoryGroupInput) async throws -> CategoryGroup {
        let value: GroupEnvelope = try await send("POST", "category-groups", body: input); return value.group
    }
    public func renameGroup(_ id: String, name: String) async throws -> CategoryGroup {
        let value: GroupEnvelope = try await send("PATCH", "category-groups/\(id)", body: NameBody(name: name)); return value.group
    }
    /// A group that still holds categories answers `conflict`.
    public func deleteGroup(_ id: String) async throws { let _: Deleted = try await send("DELETE", "category-groups/\(id)") }
    public func createCategory(_ input: CategoryInput) async throws -> Category {
        let value: CategoryEnvelope = try await send("POST", "categories", body: input); return value.category
    }
    public func updateCategory(_ id: String, _ patch: CategoryPatch) async throws -> Category {
        let value: CategoryEnvelope = try await send("PATCH", "categories/\(id)", body: patch); return value.category
    }
    /// Its rows and bills become uncategorised; its budgets, target and payee memory go with it.
    public func deleteCategory(_ id: String) async throws { let _: Deleted = try await send("DELETE", "categories/\(id)") }

    // MARK: Budget

    public func budgetPlan(month: String? = nil) async throws -> BudgetPlan {
        try await send("GET", "budget/plan", query: month.map { [URLQueryItem(name: "month", value: $0)] } ?? [])
    }
    public func assignBudget(categoryId: String, month: String, assignedCents: Int) async throws -> BudgetPlan {
        try await send("POST", "budget/assign", body: AssignBody(categoryId: categoryId, month: month, assignedCents: assignedCents))
    }
    public func moveBudget(month: String, fromCategoryId: String?, toCategoryId: String, amountCents: Int) async throws -> BudgetPlan {
        try await send("POST", "budget/move", body: MoveBody(month: month, fromCategoryId: fromCategoryId, toCategoryId: toCategoryId, amountCents: amountCents))
    }
    public func setTarget(_ target: CategoryTarget, categoryId: String, month: String) async throws -> BudgetPlan {
        try await send("PUT", "budget/targets/\(categoryId)", body: TargetBody(month: month, target: target))
    }
    public func clearTarget(categoryId: String, month: String) async throws -> BudgetPlan {
        try await send("DELETE", "budget/targets/\(categoryId)", query: [URLQueryItem(name: "month", value: month)])
    }
    public func autoAssignPreview(month: String, categoryId: String? = nil) async throws -> AutoAssignPreview {
        var query = [URLQueryItem(name: "month", value: month)]
        if let categoryId { query.append(.init(name: "categoryId", value: categoryId)) }
        return try await send("GET", "budget/auto-assign", query: query)
    }
    public func autoAssign(month: String, strategy: AutoAssignStrategy, categoryIds: [String]? = nil) async throws -> BudgetPlan {
        try await send("POST", "budget/auto-assign", body: AutoAssignBody(month: month, strategy: strategy, categoryIds: categoryIds))
    }

    private struct PreviewRequest: Encodable {
        let month: String
        let scenario: PlanScenario
        let revision: String?
    }

    public func preview(month: String, scenario: PlanScenario) async throws -> PlanPreview {
        try await send("POST", "budget/preview", body: PreviewRequest(month: month, scenario: scenario, revision: nil))
    }

    public func apply(_ scenario: PlanScenario, reviewed: PlanPreview) async throws -> BudgetPlan {
        try await send("POST", "budget/apply", body: PreviewRequest(month: reviewed.month, scenario: scenario, revision: reviewed.revision))
    }

    public func cashFlow() async throws -> CashFlow { try await send("GET", "cash-flow") }

    public func accountReview(_ accountId: String) async throws -> AccountReview {
        try await send("GET", "accounts/\(accountId)/reconcile")
    }

    public func reconcile(_ review: AccountReview, statementBalanceCents: Int, transactionIds: [String]) async throws {
        struct Request: Encodable { let revision: String; let statementBalanceCents: Int; let transactionIds: [String] }
        struct Result: Decodable { let clearedBalanceCents: Int }
        let _: Result = try await send("POST", "accounts/\(review.accountId)/reconcile",
                                      body: Request(revision: review.revision, statementBalanceCents: statementBalanceCents, transactionIds: transactionIds))
    }

    // MARK: Transactions

    public func search(_ query: SearchQuery) async throws -> SearchPage { try await send("GET", "transactions/search", query: query.parameters) }
    public func transaction(_ id: String) async throws -> Transaction {
        let value: TransactionEnvelope = try await send("GET", "transactions/\(id)"); return value.transaction
    }
    public func createTransaction(_ input: TransactionInput) async throws -> Transaction {
        let value: TransactionEnvelope = try await send("POST", "transactions", body: input); return value.transaction
    }
    public func updateTransaction(_ id: String, _ patch: TransactionPatch) async throws -> Transaction {
        let value: TransactionEnvelope = try await send("PATCH", "transactions/\(id)", body: patch); return value.transaction
    }
    /// A transfer leg takes its mirrored leg with it.
    public func deleteTransaction(_ id: String) async throws { let _: Deleted = try await send("DELETE", "transactions/\(id)") }

    // MARK: Bills

    public func bills() async throws -> [Bill] { let value: BillsEnvelope = try await send("GET", "bills"); return value.bills }
    public func billsSummary(month: String? = nil) async throws -> BillsSummary {
        try await send("GET", "bills/summary", query: month.map { [URLQueryItem(name: "month", value: $0)] } ?? [])
    }
    public func createBill(_ draft: BillDraft) async throws -> Bill { let value: BillEnvelope = try await send("POST", "bills", body: draft); return value.bill }
    public func updateBill(_ id: String, _ draft: BillDraft) async throws -> Bill {
        let value: BillEnvelope = try await send("PATCH", "bills/\(id)", body: draft); return value.bill
    }
    /// Payments already booked keep their rows; they only lose the link.
    public func deleteBill(_ id: String) async throws { let _: Deleted = try await send("DELETE", "bills/\(id)") }
    /// Books the bill's payment and steps its due date. Resend the same `retryKey` after a lost answer: the server returns the first payment.
    public func markBillPaid(_ id: String, dueDate: LedgerDate, retryKey: UUID, date: LedgerDate? = nil) async throws -> MarkPaidResult {
        try await send("POST", "bills/\(id)/mark-paid", body: MarkPaidBody(id: retryKey.uuidString.lowercased(), dueDate: dueDate, date: date))
    }

    public func linkBillPayment(_ id: String, dueDate: LedgerDate, transactionId: String) async throws -> MarkPaidResult {
        struct Link: Encodable { let transactionId: String; let dueDate: LedgerDate }
        return try await send("POST", "bills/\(id)/mark-paid", body: Link(transactionId: transactionId, dueDate: dueDate))
    }

    // MARK: AI

    public func parse(_ text: String, today: LedgerDate? = nil) async throws -> QuickEntryDraft {
        try await send("POST", "ai/parse", body: QuickEntryBody(text: text, today: today))
    }
}

private struct AnyEncodable: Encodable { let value: any Encodable; init(_ value: any Encodable) { self.value = value }; func encode(to encoder: Encoder) throws { try value.encode(to: encoder) } }
private struct AccountsEnvelope: Decodable, Sendable { let accounts: [Account] }
private struct AccountEnvelope: Decodable, Sendable { let account: Account }
private struct CategoriesEnvelope: Decodable, Sendable { let categories: [Category] }
private struct CategoryEnvelope: Decodable, Sendable { let category: Category }
private struct GroupsEnvelope: Decodable, Sendable { let groups: [CategoryGroup] }
private struct GroupEnvelope: Decodable, Sendable { let group: CategoryGroup }
private struct OK: Decodable, Sendable { let ok: Bool }
struct PasswordBody: Encodable, Sendable { let currentPassword: String; let newPassword: String }
struct ArchiveBody: Encodable, Sendable { let archived: Bool }
struct NameBody: Encodable, Sendable { let name: String }
