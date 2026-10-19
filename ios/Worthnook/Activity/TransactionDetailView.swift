import SwiftUI
import WorthnookKit

struct TransactionDetailView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    let transactionID: String
    var startEditing = false
    @State private var householdToday: LedgerDate?
    @State private var groups: [CategoryGroup] = []
    @State private var transaction: WorthnookKit.Transaction?
    @State private var capture: Capture?
    @State private var accounts: [Account] = []
    @State private var categories: [WorthnookKit.Category] = []
    @State private var availableTags: [Tag] = []
    @State private var selectedTags: Set<String> = []
    @State private var editing = false
    @State private var showDelete = false
    @State private var cardPayment: CardPaymentHint?
    @State private var choosingCardAccount = false
    @State private var cardAccountID: String?
    @State private var counterpartCandidates: [WorthnookKit.Transaction] = []
    @State private var error: String?
    @State private var saving = false
    @State private var successFeedback = 0
    @State private var errorFeedback = 0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                if let error {
                    CardSurface { Text(error).foregroundStyle(Tokens.destructive).fixedSize(horizontal: false, vertical: true) }
                }
                if let transaction {
                    evidence(for: transaction)
                    CardSurface {
                        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                            CategoryIcon(name: categoryName(for: transaction))
                                .accessibilityHidden(true)
                            Text(transaction.payeeName ?? "Unknown payee")
                                .font(Theme.Typography.sectionHeader)
                                .fixedSize(horizontal: false, vertical: true)
                            HeroFigure(minor: transaction.amountCents, caption: HumanDate.label(transaction.date, today: householdToday, timezone: app.household?.timezone ?? "UTC"))
                        }
                    }
                    CardSurface {
                        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                            HStack {
                                SectionHeader(title: "Details")
                                Spacer()
                                InfoButton(explanation: provenance(for: transaction))
                            }
                            detailField("Account", value: accounts.first(where: { $0.id == transaction.accountId })?.name ?? "Unknown")
                            detailField("Category", value: categoryName(for: transaction))
                            if let notes = transaction.notes { detailField("Notes", value: notes) }
                            if let reference = transaction.bookingReference { detailField("Booking reference", value: reference) }
                            if let reference = transaction.documentReference { detailField("Document reference", value: reference) }
                            if let points = transaction.rewardPointsUsed { detailField("Reward points used", value: String(points)) }
                            if transaction.reconciled == true {
                                Label("Financial fields are locked after statement reconciliation. Annotations remain editable.", systemImage: "lock.fill")
                                if let url = app.serverURL { Link("Open web client", destination: url) }
                            }
                            Text("Tags").font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                            ScrollView(.horizontal) {
                                HStack(spacing: 8) {
                                    ForEach(availableTags.filter { selectedTags.contains($0.id) }) { tag in
                                        Chip(title: tag.name, selected: true) { Task { await toggleTag(tag.id) } }
                                            .disabled(saving)
                                            .accessibilityLabel("Remove tag \(tag.name)")
                                    }
                                    Menu {
                                        ForEach(availableTags.filter { !selectedTags.contains($0.id) }) { tag in
                                            Button(tag.name) { Task { await toggleTag(tag.id) } }
                                        }
                                    } label: { Label("Add tag", systemImage: "plus.circle") }
                                        .disabled(saving)
                                }
                            }.scrollIndicators(.hidden)
                        }
                    }
                } else if error == nil { HeroFigure(minor: nil, caption: "Loading transaction", loading: true) }
            }
            .padding(Theme.Spacing.gutter)
        }
        .background { DesignBackdrop() }
        .navigationTitle("Transaction")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if transaction != nil {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button("Edit", systemImage: "pencil") { editing = true }.disabled(saving)
                    Menu {
                        Button("Delete", systemImage: "trash", role: .destructive) { askDelete() }
                    } label: { Label("More actions", systemImage: "ellipsis") }
                        .disabled(saving)
                }
            }
        }
        .safeAreaInset(edge: .bottom) {
            if let cardPayment {
                VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                    EffectLine(text: "It reads like a card payment, so it may count as spending twice.")
                        .fixedSize(horizontal: false, vertical: true)
                    Button { startCardPayment(cardPayment) } label: {
                        Text("This is a card payment").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(SecondaryButtonStyle())
                    .disabled(saving)
                    .accessibilityIdentifier("transaction.cardPayment")
                }
                .frame(maxWidth: .infinity)
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.vertical, Theme.Spacing.cardInner)
                .background(Tokens.card)
            }
        }
        .sensoryFeedback(.success, trigger: successFeedback)
        .sensoryFeedback(.error, trigger: errorFeedback)
        .task(id: transactionID) { await reload(); if startEditing { editing = true } }
        .sheet(isPresented: $editing) {
            if let transaction { TransactionEditForm(transaction: transaction, accounts: accounts, categories: categories) { changes in
                let updated = try await app.client.patchTransaction(transactionID, changes: changes)
                self.transaction = updated.transaction
                successFeedback += 1
            } }
        }
        .confirmationDialog("Delete this transaction?", isPresented: $showDelete, titleVisibility: .visible) {
            Button("Delete transaction", role: .destructive) { Task { await delete() } }
            Button("Cancel", role: .cancel) {}
        } message: { Text("This cannot be undone.") }
        .confirmationDialog("Which account was paid?", isPresented: $choosingCardAccount, titleVisibility: .visible) {
            ForEach(cardAccounts) { account in
                Button(account.name) { Task { await convert(to: account.id) } }
            }
            Button("Cancel", role: .cancel) {}
        } message: { Text("The payment moves money between two of your accounts. It is not spending.") }
        .confirmationDialog("Which transaction is the other side?", isPresented: Binding(
            get: { !counterpartCandidates.isEmpty }, set: { if !$0 { counterpartCandidates = [] } }
        ), titleVisibility: .visible) {
            ForEach(counterpartCandidates) { row in
                Button("\(row.payeeName ?? "Unknown payee") · \(HumanDate.label(row.date, today: householdToday, timezone: app.household?.timezone ?? "UTC")) · \(app.money.formatSigned(row.amountCents))") {
                    guard let cardAccountID else { return }
                    Task { await convert(to: cardAccountID, counterpart: row.id) }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { Text("More than one transaction on that account could be this payment.") }
    }

    private func evidence(for transaction: WorthnookKit.Transaction) -> some View {
        CardSurface {
            VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                Text("Evidence").font(Theme.Typography.sectionHeader)
                detailField("Source", value: transaction.origin.label)
                if let capture {
                    Text(capture.body)
                        .font(Theme.Typography.bodyCopy)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                    detailField("Sender", value: capture.sender)
                    detailField("Captured", value: Date(timeIntervalSince1970: Double(capture.receivedAt) / 1_000).formatted())
                } else if transaction.origin == .sms {
                    Text("No source message is available.")
                        .font(Theme.Typography.bodyCopy)
                        .foregroundStyle(Tokens.mutedForeground)
                }
                if let reference = transaction.originRef {
                    detailField("Source reference", value: reference)
                }
                if transaction.origin == .statement {
                    detailField("Payee", value: transaction.payeeName ?? "Unknown payee")
                    detailField("Date", value: HumanDate.label(transaction.date, today: householdToday, timezone: app.household?.timezone ?? "UTC"))
                    AmountText(minor: transaction.amountCents, style: .signed, kind: .init(row: transaction, categories: categories, groups: groups))
                }
            }
            .accessibilityIdentifier("transactionEvidence")
        }
    }

    private func detailField(_ title: String, value: String) -> some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                    Text(title).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                    Text(value).font(Theme.Typography.bodyCopy)
                }
            } else {
                LabeledContent(title, value: value).font(Theme.Typography.bodyCopy)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)
    }

    private func provenance(for transaction: WorthnookKit.Transaction) -> String {
        let reference = transaction.originRef.map { " Reference: \($0)." } ?? ""
        return "Source: \(transaction.origin.label).\(reference)"
    }
    private func categoryName(for transaction: WorthnookKit.Transaction) -> String {
        categories.first(where: { $0.id == transaction.categoryId })?.name ?? "Uncategorised"
    }

    private func reload() async {
        do {
            let client = app.client
            async let row = client.transaction(transactionID)
            async let accountList = client.accounts()
            async let categoryList = client.categories()
            async let groupList = client.categoryGroups()
            async let tagList = client.tags()
            let envelope = try await row
            transaction = envelope.transaction
            cardPayment = envelope.cardPayment
            accounts = try await accountList; categories = try await categoryList; availableTags = try await tagList
            groups = try await groupList
            householdToday = try? await client.overview().period.today
            selectedTags = Set(transaction?.tags?.map(\.id) ?? [])
            if transaction?.origin == .sms { capture = try await client.captures(transactionId: transactionID).captures.first }
            error = nil
        } catch { self.error = AppModel.message(for: error) }
    }
    private func toggleTag(_ id: String) async {
        var next = selectedTags
        if !next.insert(id).inserted { next.remove(id) }
        saving = true; defer { saving = false }
        do { transaction = try await app.client.putTags(next.sorted(), on: transactionID).transaction; selectedTags = next; error = nil; successFeedback += 1 }
        catch { self.error = AppModel.message(for: error); errorFeedback += 1 }
    }
    private func askDelete() {
        if transaction?.reconciled == true {
            error = "Reconciled transactions are locked. Open the web client to resolve reconciliation."
            return
        }
        showDelete = true
    }
    private func delete() async {
        do { _ = try await app.client.deleteTransaction(transactionID); successFeedback += 1; dismiss() }
        catch { self.error = AppModel.message(for: error); errorFeedback += 1 }
    }

    /// The other side of a card payment: a card for a bank debit, a bank account for a card credit.
    private var cardAccounts: [Account] {
        guard let transaction, let cardPayment else { return [] }
        let tracking: Set<String> = ["asset", "liability"]
        return accounts.filter { account in
            guard !account.archived, account.id != transaction.accountId, !tracking.contains(account.kind) else { return false }
            return cardPayment.signal.side == "bank_debit" ? account.kind == "credit_card" : account.kind != "credit_card"
        }
    }
    private func startCardPayment(_ hint: CardPaymentHint) {
        if let suggested = hint.suggestedCounterpartAccountId {
            Task { await convert(to: suggested) }
        } else {
            choosingCardAccount = true
        }
    }
    private func convert(to accountID: String, counterpart: String? = nil) async {
        saving = true; defer { saving = false }
        cardAccountID = accountID
        do {
            let result = try await app.client.convertToTransfer(transactionID, counterpartAccountId: accountID, counterpartTransactionId: counterpart)
            transaction = result.transaction
            cardPayment = nil
            error = nil
            successFeedback += 1
        } catch APIError.conflictCandidates(let ids) {
            do {
                var rows: [WorthnookKit.Transaction] = []
                for id in ids.prefix(10) { rows.append(try await app.client.transaction(id).transaction) }
                counterpartCandidates = rows
            } catch { self.error = AppModel.message(for: error); errorFeedback += 1 }
        } catch {
            self.error = AppModel.message(for: error); errorFeedback += 1
        }
    }
}

private struct TransactionEditForm: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let transaction: WorthnookKit.Transaction
    let accounts: [Account]
    let categories: [WorthnookKit.Category]
    let save: (TransactionPatch) async throws -> Void
    @State private var payee = ""
    @State private var notes = ""
    @State private var bookingReference = ""
    @State private var documentReference = ""
    @State private var rewardPoints = ""
    @State private var accountID = ""
    @State private var categoryID = ""
    @State private var date = ""
    @State private var amount = ""
    @State private var flow: TransactionFlow = .expense
    private var signedAmount: Int? {
        guard let minor = app.money.minorUnits(fromMajor: amount) else { return nil }
        return flow == .expense ? -minor : minor
    }
    private var originalMajorAmount: String {
        let digits = String(transaction.amountCents.magnitude)
        let places = app.money.minorDigits
        guard places > 0 else { return digits }
        let padded = String(repeating: "0", count: max(0, places + 1 - digits.count)) + digits
        let boundary = padded.index(padded.endIndex, offsetBy: -places)
        return String(padded[..<boundary]) + "." + padded[boundary...]
    }
    @State private var error: String?
    @State private var saving = false
    private var editsFinancialFields: Bool {
        ["amountCents", "date", "payeeName", "accountId", "categoryId"].contains(where: transaction.canEdit)
    }

    var body: some View {
        NavigationStack {
            Form {
                if let error {
                    Text(error).foregroundStyle(Tokens.destructive).listRowBackground(Tokens.card)
                }
                Section {
                    if editsFinancialFields {
                        TransactionForm(mode: .edit, amount: $amount, flow: $flow, payee: $payee,
                                        accountID: $accountID, destinationID: .constant(""),
                                        categoryID: $categoryID, date: $date, notes: $notes,
                                        accounts: accounts, categories: categories,
                                        editable: Set(transaction.editableFields ?? []))
                    } else {
                        Label(transaction.canEdit("notes") ? "Financial fields are locked. Annotations can still be changed." : "This transaction is locked.", systemImage: "lock.fill")
                    }
                }
                .listRowBackground(Tokens.card)
                Section("Annotations") {
                    if !editsFinancialFields { TextField("Notes", text: $notes, axis: .vertical).disabled(!transaction.canEdit("notes")) }
                    TextField("Booking reference", text: $bookingReference).disabled(!transaction.canEdit("bookingReference"))
                    TextField("Document reference", text: $documentReference).disabled(!transaction.canEdit("documentReference"))
                    TextField("Reward points used", text: $rewardPoints).keyboardType(.numberPad).disabled(!transaction.canEdit("rewardPointsUsed"))
                }
                .listRowBackground(Tokens.card)
                if transaction.canEdit("amountCents") {
                    Section {
                        if let signedAmount, let account = accounts.first(where: { $0.id == accountID }),
                           let parsedDate = LedgerDate(rawValue: date) {
                            EffectLine(text: "Changes this transaction to \(app.money.formatSigned(signedAmount)) in \(account.name) on \(parsedDate.rawValue).")
                        } else {
                            UnavailableValue(reason: "Complete the amount, account and date")
                        }
                    }
                    .listRowBackground(Tokens.card)
                }
            }
            .scrollContentBackground(.hidden)
            .background { DesignBackdrop() }
            .navigationTitle("Edit transaction")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await submit() } }
                        .disabled(saving || (transaction.canEdit("amountCents") && signedAmount == nil))
                }
            }
        }.onAppear {
            payee = transaction.payeeName ?? ""; notes = transaction.notes ?? ""
            bookingReference = transaction.bookingReference ?? ""
            documentReference = transaction.documentReference ?? ""
            rewardPoints = transaction.rewardPointsUsed.map(String.init) ?? ""
            accountID = transaction.accountId; categoryID = transaction.categoryId ?? ""
            date = transaction.date.rawValue; amount = originalMajorAmount
            flow = transaction.amountCents < 0 ? .expense : .income
        }
    }
    private func submit() async {
        var patch = TransactionPatch()
        if transaction.canEdit("payeeName"), payee != (transaction.payeeName ?? "") { patch.payeeName = payee }
        if transaction.canEdit("amountCents") {
            guard let signedAmount else { error = "Enter a valid amount in major units."; return }
            if signedAmount != transaction.amountCents { patch.amountCents = signedAmount }
        }
        if transaction.canEdit("date"), date != transaction.date.rawValue {
            guard let parsed = LedgerDate(rawValue: date) else { error = "Enter a valid date (YYYY-MM-DD)."; return }
            patch.date = parsed
        }
        if transaction.canEdit("accountId"), accountID != transaction.accountId { patch.accountId = accountID }
        if transaction.canEdit("categoryId"), categoryID != (transaction.categoryId ?? "") {
            if categoryID.isEmpty { patch.clearCategory = true }
            else { patch.categoryId = categoryID }
        }
        if transaction.canEdit("notes"), notes != (transaction.notes ?? "") {
            if notes.isEmpty { patch.clearNotes = true }
            else { patch.notes = notes }
        }
        if transaction.canEdit("bookingReference"), bookingReference != (transaction.bookingReference ?? "") {
            if bookingReference.isEmpty { patch.clearBookingReference = true }
            else { patch.bookingReference = bookingReference }
        }
        if transaction.canEdit("documentReference"), documentReference != (transaction.documentReference ?? "") {
            if documentReference.isEmpty { patch.clearDocumentReference = true }
            else { patch.documentReference = documentReference }
        }
        if transaction.canEdit("rewardPointsUsed"), rewardPoints != (transaction.rewardPointsUsed.map(String.init) ?? "") {
            if rewardPoints.isEmpty { patch.clearRewardPointsUsed = true }
            else {
                guard let points = Int(rewardPoints), points >= 0 else { error = "Enter nonnegative reward points."; return }
                patch.rewardPointsUsed = points
            }
        }
        saving = true; defer { saving = false }
        do { try await save(patch); dismiss() }
        catch { self.error = AppModel.message(for: error) }
    }
}
