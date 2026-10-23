import UIKit
import SwiftUI
import UniformTypeIdentifiers
import WorthnookKit

@MainActor
final class ShareViewController: UIViewController {
    private var model: SharedDraft?
    override func viewDidLoad() {
        super.viewDidLoad()
        let draft = SharedDraft()
        model = draft
        let host = UIHostingController(rootView: SharedDraftView(model: draft, finish: { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
        }))
        draft.openApp = { [weak self] url in self?.openContainingApp(url) ?? false }
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor), host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor), host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        host.didMove(toParent: self)
        Task { await draft.load(items: extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []) }
    }

    /// A share extension has no API to open its app, so this asks the responder chain; on false the app finds the file next launch.
    private func openContainingApp(_ url: URL) -> Bool {
        let selector = NSSelectorFromString("openURL:options:completionHandler:")
        var responder: UIResponder? = self
        while let current = responder {
            if current.responds(to: selector), let method = class_getInstanceMethod(type(of: current), selector) {
                typealias Open = @convention(c) (AnyObject, Selector, NSURL, NSDictionary, (@convention(block) (Bool) -> Void)?) -> Void
                unsafeBitCast(method_getImplementation(method), to: Open.self)(current, selector, url as NSURL, NSDictionary(), nil)
                return true
            }
            responder = current.next
        }
        return false
    }
}

@MainActor @Observable
private final class SharedDraft {
    var amount = ""
    var payee = ""
    var accountID = ""
    var categoryID = ""
    var date = ""
    var notes = ""
    var income = false
    var accounts: [Account] = []
    var categories: [WorthnookKit.Category] = []
    var error: String?
    var notice: String?
    var drafted = false
    var working = true
    var saved = false
    var statementName: String?
    var openApp: (URL) -> Bool = { _ in false }
    private(set) var calendar = HouseholdCalendar(timezone: TimeZone.current.identifier)
    private var client: APIClient?
    private var money: MoneyFormatter?

    var effect: String? {
        guard let amountCents, let account = accounts.first(where: { $0.id == accountID }) else { return nil }
        return "Records \(money?.formatSigned(income ? amountCents : -amountCents) ?? "") in \(account.name) on \(date)."
    }
    private var amountCents: Int? {
        guard let value = money?.minorUnits(fromMajor: amount), value > 0 else { return nil }
        return value
    }
    var canSave: Bool { !working && !saved && amountCents != nil && !accountID.isEmpty && LedgerDate(rawValue: date) != nil }

    func load(items: [NSExtensionItem]) async {
        defer { working = false }
        let providers = items.flatMap { $0.attachments ?? [] }
        if let file = await StatementShare.read(providers) {
            await handOver(file)
            return
        }
        let content = await SharedContent.read(providers,
                                               text: items.compactMap { $0.attributedContentText?.string })
        notes = content.text
        guard let group = try? AppGroup() else { error = "Worthnook cannot open its shared storage."; return }
        let session: Session
        do {
            guard let current = try group.sessions.current() else { error = "Log in to Worthnook in the app first."; return }
            session = current
        } catch { self.error = shareErrorMessage(APIError.storageUnavailable); return }
        let client = APIClient(session: session, group: group)
        self.client = client
        let household: Users
        let knownPayees: [Payee]
        do {
            async let users = client.users()
            async let accounts = client.accounts()
            async let categories = client.categories()
            async let payees = client.payees()
            async let overview = client.overview()
            household = try await users
            self.accounts = try await accounts.filter { !$0.archived }
            self.categories = try await categories.filter { !$0.hidden }
            knownPayees = try await payees
            calendar = HouseholdCalendar(timezone: household.timezone)
            date = try await overview.period.today?.rawValue ?? calendar.ledgerDate(Date()).rawValue
        } catch { self.error = "Could not load Worthnook. \(shareErrorMessage(error))"; return }
        money = MoneyFormatter(currencyCode: household.currencyCode, minorDigits: household.minorDigits)
        accountID = accounts.first?.id ?? ""
        guard !content.isEmpty else { error = "Share text, a link or an image to make a draft."; return }
        let keptText = content.text.isEmpty ? "" : " The shared text is in Notes."
        guard household.aiEnabled else { notice = "Reading is off on this server. Fill in the form.\(keptText)"; return }
        guard let today = LedgerDate(rawValue: date) else { error = "The household date is not valid."; return }
        var request = QuickEntryRequest(text: content.text, today: today, minorDigits: household.minorDigits)
        request.accounts = accounts.map { NamedRow(id: $0.id, name: $0.name) }
        request.categories = categories.map { NamedRow(id: $0.id, name: $0.name) }
        request.payees = knownPayees.map { QuickEntryPayee(name: $0.name) }
        if let imageData = content.imageData {
            guard let jpeg = ReceiptImage.jpeg(from: imageData) else { error = "Could not read the shared image."; return }
            request.imageBase64 = jpeg.base64EncodedString()
            request.imageMimeType = "image/jpeg"
        }
        do {
            let draft = try await client.parseQuickEntry(request)
            amount = money?.editableMajor(draft.amountCents) ?? ""
            income = draft.isIncome
            payee = draft.payeeName ?? ""
            accountID = accounts.first(where: { $0.id == draft.accountId })?.id ?? accountID
            categoryID = categories.first(where: { $0.id == draft.categoryId })?.id ?? ""
            date = draft.date?.rawValue ?? date
            notes = draft.notes ?? content.text
            drafted = true
        } catch { self.error = "Could not make a draft. \(shareErrorMessage(error)) Fill in the form.\(keptText)" }
    }

    /// The import table needs the full app: the file waits in the App Group, which the app empties as it reads it.
    private func handOver(_ file: StatementFile) async {
        statementName = file.name
        guard let group = try? AppGroup() else { error = "Worthnook cannot open its shared storage."; return }
        guard file.data.count <= StatementFile.maxBytes else { error = "The statement is larger than 10 MB."; return }
        let token: String
        do { token = try group.statements.deposit(file) }
        catch { self.error = "Worthnook could not take the statement."; return }
        var link = URLComponents()
        link.scheme = "worthnook"
        link.host = "import"
        link.queryItems = [URLQueryItem(name: "file", value: token)]
        guard let url = link.url, openApp(url) else {
            notice = "Open Worthnook to read \(file.name)."
            return
        }
        saved = true
    }

    func save(finish: @escaping () -> Void) async {
        guard let client, let amountCents, let date = LedgerDate(rawValue: date) else { return }
        working = true; error = nil
        defer { working = false }
        var input = TransactionInput(accountId: accountID, amountCents: income ? amountCents : -amountCents, date: date)
        if !categoryID.isEmpty { input.categoryId = categoryID }
        let payeeName = payee.trimmingCharacters(in: .whitespacesAndNewlines)
        if !payeeName.isEmpty { input.payeeName = payeeName }
        if !notes.isEmpty { input.notes = notes }
        do {
            _ = try await client.createTransaction(input)
            saved = true
            try? await Task.sleep(for: .milliseconds(500))
            finish()
        } catch { self.error = "Not saved. \(shareErrorMessage(error))" }
    }
}

private func shareErrorMessage(_ error: Error) -> String {
    guard let failure = error as? APIError else { return "Check the shared item and try again." }
    switch failure {
    case .aiUnavailable: return "Reading is unavailable."
    case .unreachable: return "The server cannot be reached. Check the connection and try again."
    case .incompatibleResponse: return "This server is older than the app. Update the server, then try again."
    case .signedOut: return "Your session ended. Log in to Worthnook in the app, then check Activity before you share again."
    case .storageUnavailable: return "Worthnook cannot read its sign-in until the phone is unlocked."
    case .validation(let issues): return issues.first?.message ?? "The server rejected the details. Check the fields and try again."
    case .notFound: return "A selected account or category is no longer available."
    case .conflict, .conflictCandidates: return "This transaction already exists. Open it in Worthnook."
    case .projectionInvalid: return "The ledger cannot accept these details."
    case .rateLimited: return "Too many requests. Wait and try again."
    case .server: return "The server could not complete the request."
    case .document(.unreadable(let message)), .document(.passwordIncorrect(let message)): return message
    case .document(.passwordRequired): return "The file is protected."
    }
}

private struct SharedDraftView: View {
    @Bindable var model: SharedDraft
    @State private var showNotes = false
    let finish: () -> Void

    private var dateSelection: Binding<Date> {
        Binding(
            get: { LedgerDate(rawValue: model.date).map(model.calendar.date) ?? Date() },
            set: { model.date = model.calendar.ledgerDate($0).rawValue }
        )
    }

    var body: some View {
        NavigationStack {
            if let name = model.statementName {
                statementView(name)
            } else {
                form
            }
        }
        .tint(Tokens.primary)
        .task(id: model.saved) { if model.statementName != nil && model.saved { finish() } }
    }

    private func statementView(_ name: String) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Label(name, systemImage: "doc.text").font(DesignTypography.rowTitle)
            Text("Worthnook opens Upload statement with this file. Nothing is stored.")
                .font(DesignTypography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                .fixedSize(horizontal: false, vertical: true)
            if model.working || model.saved {
                ProgressView("Opening Worthnook…").accessibilityIdentifier("share.statement.opening")
            }
            if let notice = model.notice {
                Text(notice).font(DesignTypography.bodyCopy).foregroundStyle(Tokens.mutedForeground)
                    .accessibilityIdentifier("share.notice")
            }
            if let error = model.error {
                Text(error).foregroundStyle(Tokens.destructive).accessibilityIdentifier("share.error")
            }
            Spacer()
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Tokens.background)
        .navigationTitle("Upload statement")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button(model.notice == nil ? "Cancel" : "Done", action: finish).accessibilityIdentifier("share.cancel") } }
    }

    private var form: some View {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Text(model.drafted ? "Check the draft, then save." : "Fill in the details, then save.")
                        .font(DesignTypography.heroCaption)
                        .foregroundStyle(Tokens.mutedForeground)
                    if model.working && !model.saved {
                        ProgressView("Reading…")
                            .frame(maxWidth: .infinity, minHeight: 90)
                            .accessibilityIdentifier("share.reading")
                    }
                    VStack(alignment: .leading, spacing: 16) {
                        Text("Amount").font(DesignTypography.helper).foregroundStyle(Tokens.mutedForeground)
                        TextField("0", text: $model.amount)
                            .font(DesignTypography.heroFigure)
                            .monospacedDigit()
                            .keyboardType(.decimalPad)
                            .accessibilityLabel("Amount")
                            .accessibilityIdentifier("share.amount")
                        Toggle("Money in", isOn: $model.income)
                        Divider()
                        LabeledContent("Payee") {
                            TextField("Who was it?", text: $model.payee)
                                .multilineTextAlignment(.trailing)
                                .accessibilityLabel("Payee")
                                .accessibilityIdentifier("share.payee")
                        }
                        LabeledContent("Account") {
                            Picker("Account", selection: $model.accountID) {
                                ForEach(model.accounts) { Text($0.name).tag($0.id) }
                            }
                            .labelsHidden()
                        }
                        LabeledContent("Category") {
                            Picker("Category", selection: $model.categoryID) {
                                Text("No category").tag("")
                                ForEach(model.categories) { Text($0.name).tag($0.id) }
                            }
                            .labelsHidden()
                        }
                        DatePicker("Date", selection: dateSelection, displayedComponents: .date)
                            .environment(\.timeZone, model.calendar.calendar.timeZone)
                            .environment(\.calendar, model.calendar.calendar)
                            .accessibilityIdentifier("share.date")
                        DisclosureGroup("Notes", isExpanded: $showNotes) {
                            TextField("Notes", text: $model.notes, axis: .vertical)
                                .accessibilityLabel("Notes")
                                .accessibilityIdentifier("share.notes")
                        }
                    }
                    // Hairlines, not a filled tile: the same field rows as Log in the app.
                    .padding(.vertical, 12)
                    .overlay(alignment: .top) { Rectangle().fill(Tokens.border).frame(height: 1 / 3) }
                    .overlay(alignment: .bottom) { Rectangle().fill(Tokens.border).frame(height: 1 / 3) }
                    if let effect = model.effect {
                        Text(effect)
                            .font(DesignTypography.bodyCopy)
                            .foregroundStyle(Tokens.mutedForeground)
                            .accessibilityIdentifier("share.effect")
                    }
                    if let notice = model.notice {
                        Text(notice)
                            .font(DesignTypography.bodyCopy)
                            .foregroundStyle(Tokens.mutedForeground)
                            .accessibilityIdentifier("share.notice")
                    }
                    if let error = model.error {
                        Text(error)
                            .foregroundStyle(Tokens.destructive)
                            .accessibilityIdentifier("share.error")
                    }
                    Button { Task { await model.save(finish: finish) } } label: {
                        Label(model.saved ? "Saved" : "Save", systemImage: model.saved ? "checkmark.circle.fill" : "tray.and.arrow.down")
                            .font(DesignTypography.bodyEmphasis)
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .buttonStyle(.glassProminent)
                    .disabled(!model.canSave)
                    .accessibilityIdentifier("share.save")
                    .sensoryFeedback(.success, trigger: model.saved)
                }
                .padding(20)
            }
            .background(Tokens.background)
            .navigationTitle("Log")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: finish).accessibilityIdentifier("share.cancel") } }
    }
}
