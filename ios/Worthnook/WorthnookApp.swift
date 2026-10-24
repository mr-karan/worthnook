import SwiftUI
import UserNotifications
import LocalAuthentication
import WorthnookKit

struct LogRequest: Identifiable {
    let id = UUID()
    var amount: String?
    var payee: String?
    var account: String?
    var listen = false
}

enum AppTab: Hashable {
    case home, plan, activity
}

@main
struct WorthnookApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var app = AppModel()
    @Environment(\.scenePhase) private var scenePhase
    @State private var lock = AppLockGate()
    @State private var unlockError: String?
    @State private var logRequest: LogRequest?
    @State private var selectedTab: AppTab = .home
    @State private var bankMessages: BankMessageRequest?
    @State private var importRequest: ImportRequest?
    @State private var planCategory: String?
    @AppStorage(Appearance.storageKey) private var appearance: Appearance = .system

    var body: some Scene {
        WindowGroup {
            Group {
                if let app {
                    if showDesignGallery {
                        gallery(app)
                    } else {
                    Group {
                        if app.session == nil { SignInScreen() }
                        else if app.appLockEnabled && !lock.unlocked {
                            VStack(spacing: Theme.Spacing.cardInner) {
                                EmptyStateView(symbol: "lock", title: "Worthnook is locked")
                                Button("Unlock") { Task { await unlock(byPerson: true) } }
                                    .buttonStyle(PrimaryButtonStyle()).disabled(lock.prompting)
                                if let unlockError {
                                    Text(unlockError).foregroundStyle(Tokens.destructive)
                                        .multilineTextAlignment(.center)
                                }
                            }
                            .padding(Theme.Spacing.gutter)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .background(Tokens.background)
                        } else {
                            TabView(selection: $selectedTab) {
                                Tab("Home", systemImage: "house", value: AppTab.home) {
                                    HomeScreen(openPlan: { selectedTab = .plan },
                                               openLog: { logRequest = LogRequest() },
                                               openImport: { importRequest = ImportRequest() },
                                               openActivity: { selectedTab = .activity },
                                               openBankMessages: { openBankMessages(captureID: nil) })
                                }
                                Tab("Plan", systemImage: "square.grid.2x2", value: AppTab.plan) {
                                    PlanScreen(openCategory: $planCategory)
                                }
                                Tab("Activity", systemImage: "list.bullet", value: AppTab.activity) {
                                    ActivityScreen(bankMessages: $bankMessages, openImport: { importRequest = ImportRequest() })
                                }
                                .badge(app.waitingBankMessages)
                            }
                            .tabBarMinimizeBehavior(.onScrollDown)
                            .tabViewBottomAccessory {
                                LogAccessory(log: { logRequest = LogRequest() },
                                             speak: app.household.map { $0.aiEnabled && $0.voiceEnabled == true } == true
                                                 ? { logRequest = LogRequest(listen: true) } : nil)
                            }
                            .sheet(item: $importRequest) { request in
                                ImportScreen(file: request.file, openActivity: { selectedTab = .activity })
                            }
                            .sheet(item: $logRequest) { request in
                                LogSheet(initialAmount: request.amount, initialPayee: request.payee, initialAccount: request.account, startListening: request.listen)
                            }
                            .id(app.session?.generation)
                        }
                    }
                    .environment(app)
                    .task(id: appDelegate.pendingBankMessages?.id) {
                        guard let request = appDelegate.pendingBankMessages else { return }
                        appDelegate.pendingBankMessages = nil
                        openBankMessages(captureID: request.captureID)
                    }
                    .onReceive(NotificationCenter.default.publisher(for: Notification.Name("worthnook.intent.log"))) { _ in
                        presentPendingIntent()
                    }
                    .onReceive(NotificationCenter.default.publisher(for: Notification.Name("worthnook.intent.plan"))) { _ in
                        presentPendingIntent()
                    }
                    .task {
                        #if DEBUG
                        depositTestStatement(app)
                        await scheduleTestCaptureNotification(app)
                        #endif
                        await app.activate()
                        presentSharedStatement(app, token: nil)
                    }
                    .onChange(of: app.session) { _, session in
                        guard session == nil else { return presentSharedStatement(app, token: nil) }
                        logRequest = nil
                        bankMessages = nil
                        importRequest = nil
                        planCategory = nil
                        selectedTab = .home
                    }
                    // Turning the lock on from Settings never locks the person out of the session they are in.
                    .onChange(of: app.appLockEnabled) { _, on in if on { lock.lockTurnedOn() } }
                    .onChange(of: scenePhase) { _, phase in
                        if phase == .active {
                            Task { await app.activate() }
                            presentPendingIntent()
                            presentSharedStatement(app, token: nil)
                            Task { await unlock(byPerson: false) }
                        } else if phase == .background {
                            lock.appLeft()
                            AppDelegate.scheduleEvidenceRefresh()
                        }
                    }
                    }
                } else {
                    ContentUnavailableView("Shared storage unavailable",
                                           systemImage: "externaldrive.badge.exclamationmark",
                                           description: Text("Worthnook cannot open its App Group storage. Check the app installation and try again."))
                }
            }
            .tint(Tokens.primary)
            .preferredColorScheme(appearance.colorScheme)
            .onOpenURL { url in
                guard url.scheme == "worthnook" else { return }
                if url.host == "import", let app {
                    presentSharedStatement(app, token: URLComponents(url: url, resolvingAgainstBaseURL: false)?
                        .queryItems?.first(where: { $0.name == "file" })?.value)
                } else if url.host == "log" {
                    logRequest = LogRequest()
                } else if url.host == "plan" {
                    openPlan(category: URLComponents(url: url, resolvingAgainstBaseURL: false)?
                        .queryItems?.first(where: { $0.name == "category" })?.value)
                }
            }
        }
    }

    private var showDesignGallery: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("-showDesignGallery")
        #else
        false
        #endif
    }

    @ViewBuilder private func gallery(_ app: AppModel) -> some View {
        #if DEBUG
        NavigationStack { DesignGallery() }.environment(app)
        #else
        EmptyView()
        #endif
    }
    private func presentSharedStatement(_ app: AppModel, token: String?) {
        guard app.session != nil, !app.group.statements.isEmpty, let file = app.group.statements.take(token) else { return }
        logRequest = nil
        bankMessages = nil
        importRequest = ImportRequest(file: file)
    }

    #if DEBUG
    /// UI tests tap a real capture notification; iOS delivers it after the test has closed the app.
    private func scheduleTestCaptureNotification(_ app: AppModel) async {
        guard let id = ProcessInfo.processInfo.environment["WORTHNOOK_TEST_NOTIFY_CAPTURE"], app.session != nil,
              (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) == true,
              let capture = try? await app.client.capture(id).capture else { return }
        let household = try? await app.client.users()
        let group = app.group
        await CaptureNotification.post(capture, household: household, after: 15, while: { (try? group.sessions.current()) != nil })
    }

    private func depositTestStatement(_ app: AppModel) {
        guard let path = ProcessInfo.processInfo.environment["WORTHNOOK_TEST_STATEMENT"],
              let data = FileManager.default.contents(atPath: path) else { return }
        _ = try? app.group.statements.deposit(StatementFile(name: (path as NSString).lastPathComponent, data: data))
    }
    #endif

    private func openPlan(category: String?) {
        logRequest = nil
        bankMessages = nil
        importRequest = nil
        selectedTab = .plan
        planCategory = category
    }

    private func openBankMessages(captureID: String?) {
        logRequest = nil
        importRequest = nil
        selectedTab = .activity
        bankMessages = BankMessageRequest(captureID: captureID)
    }

    private func presentPendingIntent() {
        let defaults = UserDefaults(suiteName: AppGroup.identifier)
        if let category = defaults?.string(forKey: "intentPlanCategory") {
            defaults?.removeObject(forKey: "intentPlanCategory")
            openPlan(category: category)
        }
        guard defaults?.bool(forKey: "intentLogPending") == true else { return }
        defaults?.removeObject(forKey: "intentLogPending")
        logRequest = LogRequest(amount: defaults?.string(forKey: "intentLogAmount"),
                                payee: defaults?.string(forKey: "intentLogPayee"),
                                account: defaults?.string(forKey: "intentLogAccount"),
                                listen: defaults?.bool(forKey: "intentLogVoice") == true)
        defaults?.removeObject(forKey: "intentLogVoice")
    }

    private func unlock(byPerson: Bool) async {
        guard lock.beginPrompt(enabled: app?.appLockEnabled == true, byPerson: byPerson) else { return }
        unlockError = nil
        do {
            let success = try await LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Unlock Worthnook")
            lock.promptEnded(success: success)
        } catch {
            lock.promptEnded(success: false)
            unlockError = error.localizedDescription
        }
    }
}
