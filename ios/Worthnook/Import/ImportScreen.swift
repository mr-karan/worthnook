import SwiftUI
import UniformTypeIdentifiers
import WorthnookKit

struct ImportRequest: Identifiable {
    let id = UUID()
    var file: StatementFile?
}

/// The file and any PDF password live only in this screen's memory.
struct ImportScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var phase: Phase
    @State private var accounts: [Account] = []
    @State private var categories: [WorthnookKit.Category] = []
    @State private var household: Users?
    @State private var accountID = ""
    @State private var loadError: String?
    @State private var showingPicker = false
    @State private var attempt = 0
    let openActivity: () -> Void

    init(file: StatementFile?, openActivity: @escaping () -> Void) {
        _phase = State(initialValue: .choose(file: file, error: nil))
        self.openActivity = openActivity
    }

    enum Phase {
        case choose(file: StatementFile?, error: String?)
        case password(file: StatementFile, error: String?)
        case reading(file: StatementFile)
        case review(StatementReview)
        case booked(StatementConfirmation, account: String)
    }

    private static let fileTypes: [UTType] = [.pdf, .commaSeparatedText, UTType("org.openxmlformats.spreadsheetml.sheet") ?? .spreadsheet]

    var body: some View {
        NavigationStack {
            Group {
                switch phase {
                case .choose(let file, let error): chooseView(file: file, error: error)
                case .password(let file, let error): PasswordStep(file: file, error: error, open: { read(file, password: $0) }, chooseAnother: startOver)
                case .reading(let file): ReadingSteps(fileName: file.name)
                case .review: reviewView
                case .booked(let result, let account): bookedView(result, account: account)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .background(Tokens.background)
            .navigationTitle("Upload statement")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }.accessibilityIdentifier("import.close")
                }
                if case .review(let review) = phase, review.rows.contains(where: \.bookable) {
                    ToolbarItem(placement: .primaryAction) {
                        let allOn = review.allBookableSelected
                        Button(allOn ? "Select none" : "Select all") { update { $0.selectAll(!allOn) } }
                            .accessibilityIdentifier("import.selectAll")
                    }
                }
            }
            .fileImporter(isPresented: $showingPicker, allowedContentTypes: Self.fileTypes) { result in
                switch result {
                case .success(let url): picked(url)
                case .failure: phase = .choose(file: nil, error: "The file could not be opened.")
                }
            }
            .task { await load() }
        }
        .tint(Tokens.primary)
        .interactiveDismissDisabled(isBusy)
    }

    private var isBusy: Bool {
        switch phase {
        case .reading: true
        case .review(let review): review.booking
        default: false
        }
    }

    private var takesStatements: [Account] {
        // Tracking accounts hold one balance, never statement rows.
        accounts.filter { !$0.archived && $0.kind != "asset" && $0.kind != "liability" }
    }

    private func chooseView(file: StatementFile?, error: String?) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 32) {
                ImportIntro()
                ImportStep(1, "File") {
                    if let file {
                        FileRow(file: file) {
                            Button("Change") { showingPicker = true }
                                .font(Theme.Typography.bodyCopy)
                        }
                    } else {
                        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                            Text("PDF, CSV or XLSX, up to 10 MB. You can also share a statement to Worthnook from Mail or Files.")
                                .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                                .fixedSize(horizontal: false, vertical: true)
                            Button { showingPicker = true } label: {
                                Text("Choose a file").frame(maxWidth: .infinity)
                            }
                            .buttonStyle(PrimaryButtonStyle())
                            .disabled(accountID.isEmpty)
                            .accessibilityIdentifier("import.choose")
                        }
                        .padding(.top, Theme.Spacing.cardInner)
                    }
                }
                ImportStep(2, "Account") { accountRow }
                VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
                    StepEyebrow(number: 3, title: "Check the rows")
                    Text("The server reads the file and lists the rows here. Nothing is added until you choose.")
                        .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let file {
                    Button { read(file) } label: { Text("Read the statement").frame(maxWidth: .infinity) }
                        .buttonStyle(PrimaryButtonStyle())
                        .disabled(accountID.isEmpty)
                        .accessibilityIdentifier("import.read")
                }
                if let error {
                    VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                        Text("The statement was not read.").font(Theme.Typography.bodyEmphasis)
                        Text(error).font(Theme.Typography.bodyCopy)
                    }
                    .foregroundStyle(Tokens.destructive)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("import.error")
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, Theme.Spacing.cardInner)
            .padding(.bottom, Theme.Spacing.group)
        }
    }

    @ViewBuilder private var accountRow: some View {
        if takesStatements.isEmpty {
            Text(loadError ?? (household == nil ? "Loading accounts…" : "Add an account on the web first."))
                .font(Theme.Typography.bodyCopy)
                .foregroundStyle(loadError == nil ? Tokens.mutedForeground : Tokens.destructive)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, Theme.Spacing.cardInner)
        } else {
            let name = takesStatements.first(where: { $0.id == accountID })?.name
            Menu {
                Picker("Account", selection: $accountID) {
                    ForEach(takesStatements) { Text($0.name).tag($0.id) }
                }
            } label: {
                SummaryRow(name ?? "Choose an account", subtitle: "The transactions go into this account.") {
                    if name == nil { StatusPill(text: "Choose", tone: .behind) }
                    Image(systemName: "chevron.up.chevron.down")
                        .font(Theme.Typography.helper)
                        .foregroundStyle(Tokens.mutedForeground)
                        .accessibilityHidden(true)
                }
            }
            .accessibilityLabel("Account: \(name ?? "Choose")")
            .accessibilityIdentifier("import.account")
        }
    }

    private func picked(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else {
            phase = .choose(file: nil, error: "The file could not be opened.")
            return
        }
        read(StatementFile(name: url.lastPathComponent, data: data))
    }

    private func read(_ file: StatementFile, password: String? = nil) {
        guard StatementFile.isSupported(name: file.name) else {
            phase = .choose(file: nil, error: "Upload a PDF, CSV or XLSX statement.")
            return
        }
        guard file.data.count <= StatementFile.maxBytes else {
            phase = .choose(file: nil, error: "The file is larger than 10 MB.")
            return
        }
        guard !accountID.isEmpty, let household else { return }
        attempt += 1
        let current = attempt
        let accountID = accountID
        let client = app.client
        phase = .reading(file: file)
        Task {
            let outcome: Phase
            do {
                let upload = try await client.uploadStatement(file, accountId: accountID, password: password)
                if let digits = household.minorDigits(for: upload.currency) {
                    outcome = .review(StatementReview(upload: upload, fileName: file.name,
                                                      money: MoneyFormatter(currencyCode: upload.currency, minorDigits: digits)))
                } else {
                    outcome = .choose(file: nil, error: "The server did not publish the decimal places of \(upload.currency). Update the server, then try again.")
                }
            } catch APIError.document(.passwordRequired) {
                outcome = .password(file: file, error: nil)
            } catch APIError.document(.passwordIncorrect(let message)) {
                outcome = .password(file: file, error: message)
            } catch APIError.document(.unreadable(let message)) {
                outcome = .choose(file: nil, error: message)
            } catch APIError.aiUnavailable {
                outcome = .choose(file: nil, error: "Reading a statement needs AI, and AI is not configured on this server.")
            } catch is CancellationError {
                return
            } catch {
                outcome = .choose(file: nil, error: AppModel.message(for: error))
            }
            guard current == attempt else { return }
            phase = outcome
        }
    }

    private func startOver() {
        attempt += 1
        phase = .choose(file: nil, error: nil)
    }

    private func load() async {
        let client = app.client
        do {
            async let users = client.users()
            async let accountList = client.accounts()
            async let categoryList = client.categories()
            household = try await users
            accounts = try await accountList
            categories = try await categoryList.filter { !$0.hidden }
            if !takesStatements.contains(where: { $0.id == accountID }) { accountID = takesStatements.first?.id ?? "" }
        } catch is CancellationError {
        } catch {
            loadError = "The accounts did not load. \(AppModel.message(for: error))"
        }
    }

    private func update(_ change: (inout StatementReview) -> Void) {
        guard case .review(var review) = phase else { return }
        change(&review)
        phase = .review(review)
    }

    @ViewBuilder private var reviewView: some View {
        if case .review(let review) = phase {
            StatementTable(review: review,
                           accountName: accounts.first(where: { $0.id == review.upload.accountId })?.name ?? "The chosen account",
                           categories: categories, timezone: household?.timezone ?? TimeZone.current.identifier,
                           toggle: { id in update { $0.toggle(id) } },
                           choose: { id, category in update { $0.categories[id] = category } },
                           startOver: startOver)
                .safeAreaInset(edge: .bottom) {
                    BookBar(review: review, book: book)
                }
        }
    }

    private func book() {
        guard case .review(var review) = phase, !review.booking else { return }
        review.booking = true
        review.error = nil
        phase = .review(review)
        let client = app.client
        let request = review
        let accountName = accounts.first(where: { $0.id == request.upload.accountId })?.name ?? "the account"
        Task {
            do {
                let result = try await client.confirmStatement(accountId: request.upload.accountId, lines: request.confirmLines,
                                                               selectedLineIds: request.selectedLineIds)
                phase = .booked(result, account: accountName)
            } catch {
                update { $0.booking = false; $0.error = "Nothing was added. \(AppModel.message(for: error))" }
            }
        }
    }

    private func bookedView(_ result: StatementConfirmation, account: String) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
                    Text(result.created == 1 ? "1 transaction added" : "\(result.created) transactions added")
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(Tokens.foreground)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier("import.booked")
                    Text("They are in \(account)."
                         + (result.enriched > 0 ? " \(result.enriched) \(result.enriched == 1 ? "transaction" : "transactions") already in Worthnook got the statement details." : "")
                         + " The file was not kept.")
                        .font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                }
                VStack(spacing: Theme.Spacing.cardInner) {
                    Button { dismiss(); openActivity() } label: { Text("Open Activity").frame(maxWidth: .infinity) }
                        .buttonStyle(PrimaryButtonStyle())
                        .accessibilityIdentifier("import.openActivity")
                    Button(action: startOver) { Text("Upload another file").frame(maxWidth: .infinity) }
                        .buttonStyle(SecondaryButtonStyle())
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, Theme.Spacing.group)
            .padding(.bottom, Theme.Spacing.group)
        }
    }
}

/// Only selection and categories are the phone's; every row's meaning is the server's.
struct StatementReview {
    let upload: StatementUpload
    let fileName: String
    let rows: [StatementReviewRow]
    let money: MoneyFormatter
    var selected: Set<String>
    var categories: [String: String?]
    var booking = false
    var error: String?

    init(upload: StatementUpload, fileName: String, money: MoneyFormatter) {
        self.upload = upload
        self.fileName = fileName
        self.money = money
        rows = upload.readRows
        selected = Set(rows.filter(\.selectedByDefault).map(\.lineId))
        categories = Dictionary(uniqueKeysWithValues: rows.map { ($0.lineId, $0.categoryId) })
    }

    var bookable: [StatementReviewRow] { rows.filter(\.bookable) }
    var allBookableSelected: Bool { !bookable.isEmpty && bookable.allSatisfy { selected.contains($0.lineId) } }
    var chosen: [StatementReviewRow] { rows.filter { selected.contains($0.lineId) } }
    var selectedLineIds: [String] { chosen.map(\.lineId) }
    var recordedCount: Int { rows.filter { $0.status == .recorded }.count }
    var unverifiedCount: Int { bookable.filter { !$0.verified }.count }
    /// Rows a person has to judge: the server could not check them, or they may already be booked.
    var needsDecisionCount: Int { bookable.filter { !$0.verified || $0.status == .possibleDuplicate }.count }

    mutating func toggle(_ lineId: String) {
        guard rows.first(where: { $0.lineId == lineId })?.bookable == true else { return }
        if selected.contains(lineId) { selected.remove(lineId) } else { selected.insert(lineId) }
    }

    mutating func selectAll(_ on: Bool) {
        selected = on ? Set(bookable.map(\.lineId)) : []
    }

    /// What the person saw is what is booked: each selected new row carries its shown category.
    var confirmLines: [StatementConfirmLine] {
        rows.map { row in
            guard selected.contains(row.lineId), row.status == .new else { return StatementConfirmLine(line: row.line) }
            return StatementConfirmLine(line: row.line, category: (categories[row.lineId] ?? nil).map(StatementConfirmLine.Category.id) ?? .uncategorised)
        }
    }
}

private struct PasswordStep: View {
    let file: StatementFile
    let error: String?
    let open: (String) -> Void
    let chooseAnother: () -> Void
    @State private var password = ""
    @FocusState private var focused: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 32) {
                ImportIntro()
                ImportStep(1, "File") {
                    FileRow(file: file, locked: true) {
                        Button("Change", action: chooseAnother).font(Theme.Typography.bodyCopy)
                    }
                }
                VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
                    Eyebrow("PDF password").accessibilityAddTraits(.isHeader)
                    SecureField("Password", text: $password)
                        .textContentType(.none)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .focused($focused)
                        .submitLabel(.go)
                        .onSubmit(submit)
                        .font(Theme.Typography.bodyCopy)
                        .frame(minHeight: 44)
                        .overlay(alignment: .bottom) { Rule() }
                        .accessibilityIdentifier("import.password")
                    Text(error ?? "This PDF is protected. The server uses the password for this file only and does not keep it.")
                        .font(Theme.Typography.rowSubtitle)
                        .foregroundStyle(error == nil ? Tokens.mutedForeground : Tokens.destructive)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Button(action: submit) { Text("Open the PDF").frame(maxWidth: .infinity) }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(password.isEmpty)
                    .accessibilityIdentifier("import.openPDF")
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, Theme.Spacing.cardInner)
            .padding(.bottom, Theme.Spacing.group)
        }
        .onAppear { focused = true }
    }

    private func submit() {
        guard !password.isEmpty else { return }
        let value = password
        password = ""
        open(value)
    }
}

/// The server does all three steps in one request, so the list advances on a timer and holds the last step until it answers.
private struct ReadingSteps: View {
    static let steps = ["Reading the file", "Finding transactions", "Matching against Worthnook"]
    let fileName: String
    @State private var active = 0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 32) {
                ImportIntro()
                ImportStep(3, "Check the rows") {
                    ForEach(Array(Self.steps.enumerated()), id: \.offset) { index, step in
                        SummaryRow(step) {
                            Group {
                                if index < active {
                                    Image(systemName: "checkmark").foregroundStyle(Tokens.mutedForeground)
                                        .transition(.symbolEffect(.appear))
                                } else if index == active { ThinkingDots() }
                                else { Color.clear }
                            }
                            .frame(width: 28, height: 20)
                        }
                        .opacity(index > active ? 0.5 : 1)
                        .accessibilityValue(index < active ? "Done" : index == active ? "In progress" : "")
                    }
                }
                // Where the rows will land, breathing until the server answers.
                DraftPlaceholder(rows: ["Date", "Payee", "Amount"])
                Text("Large statements can take a minute.")
                    .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
                Text(fileName)
                    .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                    .accessibilityLabel("File \(fileName)")
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, Theme.Spacing.cardInner)
            .padding(.bottom, Theme.Spacing.group)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityIdentifier("import.reading")
        .task {
            while active < Self.steps.count - 1 {
                try? await Task.sleep(for: .milliseconds(900))
                if Task.isCancelled { return }
                withAnimation(.easeOut(duration: 0.2)) { active += 1 }
            }
        }
    }
}

/// The promise the upload screen makes before anything else.
struct ImportIntro: View {
    var body: some View {
        Text("One file, one account. Nothing is stored.")
            .font(Theme.Typography.bodyCopy)
            .foregroundStyle(Tokens.mutedForeground)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// The chosen file: its name, one muted detail, and an action to change it.
struct FileRow<Action: View>: View {
    let name: String
    let detail: String
    @ViewBuilder let action: Action

    init(name: String, detail: String, @ViewBuilder action: () -> Action) {
        self.name = name
        self.detail = detail
        self.action = action()
    }

    init(file: StatementFile, locked: Bool = false, @ViewBuilder action: () -> Action) {
        let size = ByteCountFormatter.string(fromByteCount: Int64(file.data.count), countStyle: .file)
        self.init(name: file.name, detail: locked ? "\(size) · Protected PDF" : size, action: action)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: Theme.Spacing.cardInner) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(name)
                        .font(Theme.Typography.rowTitle)
                        .foregroundStyle(Tokens.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("import.fileName")
                    Text(detail)
                        .font(Theme.Typography.rowSubtitle)
                        .foregroundStyle(Tokens.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                action
            }
            .padding(.vertical, Theme.Spacing.grid * 2)
            .frame(minHeight: Theme.Spacing.rowMinHeight)
            Rule()
        }
    }
}
