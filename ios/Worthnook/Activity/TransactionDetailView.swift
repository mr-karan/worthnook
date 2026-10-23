import SwiftUI
import WorthnookKit

/// What a person cares about first: who, how much, when, which account and category. Where the row came from sits last, folded.
struct TransactionDetailView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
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
    @State private var showingSource = false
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
            VStack(alignment: .leading, spacing: 32) {
                if let error {
                    Text(error).font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.destructive)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let transaction {
                    header(transaction)
                    fields(transaction)
                    if let cardPayment { cardPaymentNotice(cardPayment) }
                    notes(transaction)
                    tags
                    moreDetails(transaction)
                    source(transaction)
                    if transaction.reconciled != true {
                        Button("Delete transaction", role: .destructive) { askDelete() }
                            .font(Theme.Typography.bodyCopy)
                            .frame(minHeight: 44)
                            .disabled(saving)
                            .accessibilityIdentifier("transaction.delete")
                    }
                } else if error == nil {
                    VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
                        Text("Payee placeholder").font(.title3.weight(.semibold))
                        MoneyFigure(minor: 0, size: .header)
                        Text("Date placeholder").font(Theme.Typography.heroCaption)
                    }
                    .redacted(reason: .placeholder)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, Theme.Spacing.cardInner)
            .padding(.bottom, Theme.Spacing.group)
        }
        .background { DesignBackdrop() }
        .navigationTitle("Transaction")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if transaction != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Edit") { editing = true }.disabled(saving)
                }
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
                Button("\(row.payeeName ?? "Unknown payee") · \(dateLabel(row.date)) · \(app.money.formatSigned(row.amountCents))") {
                    guard let cardAccountID else { return }
                    Task { await convert(to: cardAccountID, counterpart: row.id) }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { Text("More than one transaction on that account could be this payment.") }
    }

    // MARK: Header

    private func header(_ transaction: WorthnookKit.Transaction) -> some View {
        let kind = AmountKind(row: transaction, categories: categories, groups: groups)
        return VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
            CategoryIcon(name: categoryName(for: transaction)).accessibilityHidden(true)
            Text(transaction.payeeName ?? "Unknown payee")
                .font(.title3.weight(.semibold))
                .foregroundStyle(Tokens.foreground)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            let moneyIn = (kind == .income || kind == .refund) && transaction.amountCents > 0
            MoneyFigure(minor: transaction.amountCents, size: .header, signed: true, moneyIn: moneyIn,
                        tint: moneyIn ? Tokens.positive : Tokens.foreground)
            Text("\(dateLabel(transaction.date)) · \(clearedWords(transaction))")
                .font(Theme.Typography.heroCaption)
                .foregroundStyle(Tokens.mutedForeground)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("transaction.header")
    }

    private func clearedWords(_ transaction: WorthnookKit.Transaction) -> String {
        if transaction.reconciled == true { return "Reconciled" }
        return transaction.cleared ? "Cleared by the bank" : "Not cleared yet"
    }

    // MARK: Fields

    private func fields(_ transaction: WorthnookKit.Transaction) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Rule()
            accountField(transaction)
            categoryField(transaction)
            editField("Date", value: dateLabel(transaction.date), field: "date", transaction)
            editField("Payee", value: transaction.payeeName ?? "Unknown payee", field: "payeeName", transaction)
            if transaction.reconciled == true {
                Label("Reconciled with a statement. Amount, date and account are locked.", systemImage: "lock")
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Theme.Spacing.cardInner)
            }
        }
        .disabled(saving)
    }

    @ViewBuilder private func accountField(_ transaction: WorthnookKit.Transaction) -> some View {
        let name = accounts.first(where: { $0.id == transaction.accountId })?.name ?? "Unknown account"
        if transaction.canEdit("accountId") {
            Menu {
                Picker("Account", selection: Binding(get: { transaction.accountId }, set: { id in
                    var patch = TransactionPatch(); patch.accountId = id
                    Task { await apply(patch) }
                })) {
                    ForEach(accounts.filter { !$0.archived || $0.id == transaction.accountId }) { Text($0.name).tag($0.id) }
                }
            } label: { FieldRow(label: "Account", value: name, editable: true) }
                .accessibilityIdentifier("transaction.account")
        } else {
            FieldRow(label: "Account", value: name, editable: false)
        }
    }

    @ViewBuilder private func categoryField(_ transaction: WorthnookKit.Transaction) -> some View {
        let name = categoryName(for: transaction)
        if transaction.canEdit("categoryId") {
            Menu {
                Picker("Category", selection: Binding(get: { transaction.categoryId ?? "" }, set: { id in
                    var patch = TransactionPatch()
                    if id.isEmpty { patch.clearCategory = true } else { patch.categoryId = id }
                    Task { await apply(patch) }
                })) {
                    Text("No category").tag("")
                    ForEach(groups.sorted { $0.sortOrder < $1.sortOrder }) { group in
                        let members = categories.filter { $0.groupId == group.id && (!$0.hidden || $0.id == transaction.categoryId) }
                        if !members.isEmpty {
                            Section(group.name) {
                                ForEach(members) { category in
                                    Label(category.name, systemImage: CategoryIcon.symbol(for: category.name)).tag(category.id)
                                }
                            }
                        }
                    }
                }
            } label: { FieldRow(label: "Category", value: name, editable: true) }
                .accessibilityIdentifier("transaction.category")
        } else {
            FieldRow(label: "Category", value: name, editable: false)
        }
    }

    @ViewBuilder private func editField(_ label: String, value: String, field: String, _ transaction: WorthnookKit.Transaction) -> some View {
        if transaction.canEdit(field) {
            Button { editing = true } label: { FieldRow(label: label, value: value, editable: true, opensSheet: true) }
                .buttonStyle(.plain)
        } else {
            FieldRow(label: label, value: value, editable: false)
        }
    }

    // MARK: Notes, tags and annotations

    private func notes(_ transaction: WorthnookKit.Transaction) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
            Eyebrow("Notes").accessibilityAddTraits(.isHeader)
            if let notes = transaction.notes, !notes.isEmpty {
                Text(notes)
                    .font(Theme.Typography.bodyCopy)
                    .foregroundStyle(Tokens.foreground)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
            if transaction.canEdit("notes") {
                Button(transaction.notes?.isEmpty == false ? "Edit note" : "Add a note") { editing = true }
                    .font(Theme.Typography.bodyCopy)
                    .frame(minHeight: 44)
            } else if transaction.notes?.isEmpty != false {
                Text("No note.").font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.mutedForeground)
            }
        }
    }

    private var tags: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
            Eyebrow("Tags").accessibilityAddTraits(.isHeader)
            ScrollView(.horizontal) {
                HStack(spacing: Theme.Spacing.grid * 2) {
                    ForEach(availableTags.filter { selectedTags.contains($0.id) }) { tag in
                        Chip(title: tag.name, selected: true) { Task { await toggleTag(tag.id) } }
                            .accessibilityLabel("Remove tag \(tag.name)")
                    }
                    let unused = availableTags.filter { !selectedTags.contains($0.id) }
                    if !unused.isEmpty {
                        Menu {
                            ForEach(unused) { tag in Button(tag.name) { Task { await toggleTag(tag.id) } } }
                        } label: {
                            Label("Add tag", systemImage: "plus")
                                .font(Theme.Typography.chip.weight(.medium))
                                .foregroundStyle(Tokens.mutedForeground)
                                .padding(.horizontal, Theme.Spacing.cardInner)
                                .frame(minHeight: 32)
                                .overlay(Capsule().strokeBorder(Tokens.border, style: StrokeStyle(lineWidth: 1, dash: [3, 3])))
                                .frame(minHeight: 44)
                        }
                        .accessibilityIdentifier("transaction.addTag")
                    } else if selectedTags.isEmpty {
                        Text("No tags yet. Add them in the web app.")
                            .font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.mutedForeground)
                    }
                }
            }
            .scrollIndicators(.hidden)
            .disabled(saving)
        }
    }

    @ViewBuilder private func moreDetails(_ transaction: WorthnookKit.Transaction) -> some View {
        let rows: [(String, String)] = [
            transaction.bookingReference.map { ("Booking reference", $0) },
            transaction.documentReference.map { ("Document reference", $0) },
            transaction.rewardPointsUsed.map { ("Reward points used", String($0)) },
        ].compactMap { $0 }
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                Eyebrow("More details").accessibilityAddTraits(.isHeader).padding(.bottom, Theme.Spacing.grid * 2)
                Rule()
                ForEach(rows, id: \.0) { row in FieldRow(label: row.0, value: row.1, editable: false) }
            }
        }
    }

    private func cardPaymentNotice(_ hint: CardPaymentHint) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
            Label {
                Text("This reads like a card payment").foregroundStyle(Tokens.foreground)
            } icon: {
                Image(systemName: "exclamationmark.triangle").foregroundStyle(Tokens.warning)
            }
            .font(Theme.Typography.rowTitle)
            Text("A card payment moves money between your accounts. Left as it is, it may count as spending twice.")
                .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                .fixedSize(horizontal: false, vertical: true)
            Button("Mark as a card payment") { startCardPayment(hint) }
                .buttonStyle(SecondaryButtonStyle())
                .disabled(saving)
                .accessibilityIdentifier("transaction.cardPayment")
        }
        .padding(.vertical, Theme.Spacing.cardInner)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .top) { Rule() }
        .overlay(alignment: .bottom) { Rule() }
    }

    // MARK: Source

    private func source(_ transaction: WorthnookKit.Transaction) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Eyebrow("Source").accessibilityAddTraits(.isHeader).padding(.bottom, Theme.Spacing.grid * 2)
            Rule()
            Button { showingSource.toggle() } label: {
                HStack(spacing: Theme.Spacing.cardInner) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(sourceSentence(transaction)).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
                        Text("Added \(dateLabel(addedDate(transaction)))")
                            .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: Theme.Spacing.grid)
                    if hasSourceDetail(transaction) {
                        Image(systemName: "chevron.down")
                            .font(Theme.Typography.helper)
                            .foregroundStyle(Tokens.mutedForeground)
                            .rotationEffect(.degrees(showingSource ? 180 : 0))
                            .accessibilityHidden(true)
                    }
                }
                .frame(minHeight: Theme.Spacing.rowMinHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!hasSourceDetail(transaction))
            .accessibilityValue(hasSourceDetail(transaction) ? (showingSource ? "Shown" : "Hidden") : "")
            .accessibilityHint(hasSourceDetail(transaction) ? "Shows what the bank sent" : "")
            .accessibilityIdentifier("transaction.source")
            if showingSource {
                VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                    if let capture {
                        Text(capture.body)
                            .font(Theme.Typography.bodyCopy)
                            .foregroundStyle(Tokens.foreground)
                            .fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                        FieldRow(label: "Sender", value: capture.sender, editable: false)
                        FieldRow(label: "Received",
                                 value: Date(timeIntervalSince1970: Double(capture.receivedAt) / 1_000).formatted(date: .abbreviated, time: .shortened),
                                 editable: false)
                    }
                    if let reference = transaction.originRef {
                        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                            Text("Reference").font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                            Text(reference)
                                .font(.footnote.monospaced())
                                .foregroundStyle(Tokens.foreground)
                                .fixedSize(horizontal: false, vertical: true)
                                .textSelection(.enabled)
                        }
                    }
                }
                .padding(.vertical, Theme.Spacing.cardInner)
            }
            Rule()
        }
        .accessibilityIdentifier("transactionEvidence")
    }

    private func sourceSentence(_ transaction: WorthnookKit.Transaction) -> String {
        let account = accounts.first(where: { $0.id == transaction.accountId })?.name
        return switch transaction.origin {
        case .statement: account.map { "From your \($0) statement" } ?? "From a statement"
        case .sms: "From a bank message"
        case .manual: "Entered by hand"
        case .mcp: "Added by your assistant"
        case .transfer: "Added as one side of a transfer"
        case .reconcile: "A balance adjustment"
        case .recurrence: "From a repeating transaction"
        }
    }

    private func hasSourceDetail(_ transaction: WorthnookKit.Transaction) -> Bool {
        capture != nil || transaction.originRef != nil
    }

    /// The day the row reached the ledger, in the household's timezone.
    private func addedDate(_ transaction: WorthnookKit.Transaction) -> LedgerDate {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: app.household?.timezone ?? "UTC")
        formatter.dateFormat = "yyyy-MM-dd"
        let text = formatter.string(from: Date(timeIntervalSince1970: Double(transaction.createdAt) / 1_000))
        return LedgerDate(rawValue: text) ?? transaction.date
    }

    private func dateLabel(_ date: LedgerDate) -> String {
        HumanDate.label(date, today: householdToday, timezone: app.household?.timezone ?? "UTC")
    }

    private func categoryName(for transaction: WorthnookKit.Transaction) -> String {
        categories.first(where: { $0.id == transaction.categoryId })?.name ?? "Uncategorised"
    }

    // MARK: Writes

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
    private func apply(_ patch: TransactionPatch) async {
        saving = true; defer { saving = false }
        do {
            let updated = try await app.client.patchTransaction(transactionID, changes: patch)
            transaction = updated.transaction; error = nil; successFeedback += 1
        } catch { self.error = AppModel.message(for: error); errorFeedback += 1 }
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

/// A label and its value on one line; the value wraps under the label at accessibility sizes.
private struct FieldRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let label: String
    let value: String
    let editable: Bool
    /// A picker opens in place; any other field opens the edit sheet.
    var opensSheet = false

    var body: some View {
        VStack(spacing: 0) {
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.grid))
                : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Theme.Spacing.cardInner))
            layout {
                Text(label).font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.mutedForeground)
                if !typeSize.isAccessibilitySize { Spacer(minLength: Theme.Spacing.grid) }
                HStack(spacing: Theme.Spacing.grid * 2) {
                    Text(value)
                        .font(Theme.Typography.bodyCopy)
                        .foregroundStyle(Tokens.foreground)
                        .multilineTextAlignment(typeSize.isAccessibilitySize ? .leading : .trailing)
                        .fixedSize(horizontal: false, vertical: true)
                    if editable {
                        Image(systemName: opensSheet ? "chevron.right" : "chevron.up.chevron.down")
                            .font(Theme.Typography.helper)
                            .foregroundStyle(Tokens.mutedForeground)
                            .accessibilityHidden(true)
                    }
                }
            }
            .padding(.vertical, Theme.Spacing.cardInner)
            .frame(maxWidth: .infinity, minHeight: Theme.Spacing.rowMinHeight, alignment: .leading)
            Rule()
        }
        // A Menu or Button label centres its content; a field reads from the leading edge.
        .multilineTextAlignment(.leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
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
                            EffectLine(text: "Changes this transaction to \(app.money.formatSigned(signedAmount)) in \(account.name) on \(HumanDate.range(parsedDate, parsedDate, timezone: app.household?.timezone ?? "UTC")).")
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
