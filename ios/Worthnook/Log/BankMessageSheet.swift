import SwiftUI
import WorthnookKit

/// Adds the bank messages the server could not book, one at a time. Each opens
/// the Log form prefilled from what the server read; Save books it and
/// "Not spending" removes it.
struct BankMessageSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    /// The message to show first, for example the one a notification named.
    var firstCaptureID: String?
    @State private var queue: [Capture] = []
    @State private var position = 0
    @State private var loaded = false
    @State private var accounts: [Account] = []
    @State private var categories: [WorthnookKit.Category] = []
    @State private var payees: [Payee] = []
    @State private var amount = ""
    @State private var flow: TransactionFlow = .expense
    @State private var payee = ""
    @State private var accountID = ""
    @State private var categoryID = ""
    @State private var dateText = ""
    @State private var busy = false
    @State private var error: String?
    @State private var done = 0

    private var capture: Capture? { queue.indices.contains(position) ? queue[position] : nil }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                        if let capture {
                            message(capture)
                            CardSurface {
                                TransactionForm(mode: .capture, amount: $amount, flow: $flow, payee: $payee,
                                                accountID: $accountID, destinationID: .constant(""),
                                                categoryID: $categoryID, date: $dateText, notes: .constant(""),
                                                accounts: accounts, categories: categories, payees: payees)
                            }
                        } else if loaded {
                            EmptyStateView(symbol: "checkmark", title: "Every bank message is in Activity.")
                        } else {
                            ProgressView().frame(maxWidth: .infinity)
                        }
                        if let error {
                            Text(error).foregroundStyle(Tokens.destructive).accessibilityIdentifier("bankMessage.error")
                        }
                    }
                    .padding(Theme.Spacing.gutter)
                }
                if capture != nil { actions }
            }
            .background { DesignBackdrop() }
            .navigationTitle("Log")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Close") { dismiss() }.accessibilityLabel("Close Log")
                }
                ToolbarItem(placement: .confirmationAction) {
                    if capture != nil {
                        Button("Save") { Task { await save() } }.disabled(!canSave)
                    }
                }
            }
            .task { await load() }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .sensoryFeedback(.success, trigger: done)
        .tint(Tokens.primary)
    }

    private func message(_ capture: Capture) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
            Eyebrow(queue.count == 1 ? "Bank message" : "Bank message \(position + 1) of \(queue.count)")
                .accessibilityIdentifier("bankMessage.progress")
            Text(capture.sender).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
            Text(capture.body)
                .font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.foreground)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("bankMessage.body")
            Text(Self.reason(capture))
                .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.warning)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("bankMessage.reason")
        }
        .accessibilityElement(children: .contain)
    }

    private var actions: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            EffectLine(text: effectText).fixedSize(horizontal: false, vertical: true)
            Button { Task { await save() } } label: {
                HStack(spacing: Theme.Spacing.cardInner) {
                    if busy { ProgressView() }
                    Text(busy ? "Saving…" : "Save")
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(!canSave)
            .accessibilityIdentifier("bankMessage.save")
            Button { Task { await notSpending() } } label: { Text("Not spending").frame(maxWidth: .infinity) }
                .buttonStyle(SecondaryButtonStyle())
                .disabled(busy)
                .accessibilityIdentifier("bankMessage.notSpending")
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.vertical, Theme.Spacing.cardInner)
        .fixedSize(horizontal: false, vertical: true)
        .background(Tokens.card)
    }

    /// The server's reason when it wrote a sentence; a model error is not one.
    static func reason(_ capture: Capture) -> String {
        if capture.status == .pending { return "The server has not read this message yet." }
        if let text = capture.parseError, let first = text.first, first.isUppercase, !text.contains("{") {
            return text.hasSuffix(".") ? text : text + "."
        }
        return "The server could not read this message."
    }

    private var signedAmount: Int? {
        guard let value = app.money.minorUnits(fromMajor: amount), value > 0 else { return nil }
        return flow == .income ? value : -value
    }

    private var canSave: Bool {
        !busy && signedAmount != nil && !accountID.isEmpty && LedgerDate(rawValue: dateText) != nil
    }

    private var effectText: String {
        guard let signedAmount, let account = accounts.first(where: { $0.id == accountID }),
              let date = LedgerDate(rawValue: dateText) else {
            return "Complete the amount, account and date before saving."
        }
        let category = categories.first(where: { $0.id == categoryID })?.name
        return "Records \(app.money.formatSigned(signedAmount)) in \(account.name) on \(date.rawValue)\(category.map { " as \($0)" } ?? "")."
    }

    private func load() async {
        let client = app.client
        do {
            async let page = client.captures()
            async let a = client.accounts()
            async let c = client.categories()
            async let p = client.payees()
            var captures = try await page.captures
            if let firstCaptureID, let index = captures.firstIndex(where: { $0.id == firstCaptureID }) {
                captures.insert(captures.remove(at: index), at: 0)
            }
            accounts = try await a.filter { !$0.archived }
            categories = try await c
            payees = try await p
            queue = captures
            position = 0
            loaded = true
            prefill()
            if queue.isEmpty { dismiss() }
        } catch {
            loaded = true
            self.error = AppModel.message(for: error)
        }
    }

    private func prefill() {
        error = nil
        guard let capture else { return }
        let draft = capture.draft
        amount = draft?.amountCents.map(app.money.editableMajor) ?? ""
        flow = draft?.isIncome == true ? .income : .expense
        payee = draft?.payeeName ?? draft?.payee ?? ""
        // An unmatched account stays empty, so the person chooses it.
        accountID = accounts.first(where: { $0.id == draft?.accountId })?.id ?? ""
        categoryID = categories.first(where: { $0.id == draft?.categoryId })?.id ?? ""
        let timezone = app.household?.timezone ?? "UTC"
        dateText = draft?.date?.rawValue
            ?? HouseholdCalendar(timezone: timezone).ledgerDate(Date(timeIntervalSince1970: Double(capture.receivedAt) / 1000)).rawValue
    }

    private func save() async {
        guard let capture, let signedAmount, let date = LedgerDate(rawValue: dateText), !accountID.isEmpty else { return }
        busy = true; error = nil
        defer { busy = false }
        var input = CaptureConfirmInput(accountId: accountID, amountCents: signedAmount, date: date)
        let name = payee.trimmingCharacters(in: .whitespaces)
        if !name.isEmpty { input.payeeName = name }
        if !categoryID.isEmpty { input.categoryId = categoryID }
        do {
            _ = try await app.client.confirmCapture(capture.id, input: input)
            advance()
        } catch APIError.conflict {
            // Another phone or a stored row already holds this message.
            advance()
        } catch {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            self.error = AppModel.message(for: error)
        }
    }

    private func notSpending() async {
        guard let capture else { return }
        busy = true; error = nil
        defer { busy = false }
        do {
            _ = try await app.client.dismissCapture(capture.id)
            advance()
        } catch APIError.notFound, APIError.conflict {
            // Someone already removed or booked it.
            advance()
        } catch {
            self.error = AppModel.message(for: error)
        }
    }

    private func advance() {
        done += 1
        queue.remove(at: position)
        if position >= queue.count { position = 0 }
        if queue.isEmpty { dismiss() } else { prefill() }
    }
}
