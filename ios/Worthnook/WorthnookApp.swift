import SwiftUI
import LocalAuthentication
import WorthnookKit

/// A Quick Log sheet; `text` is a sentence handed over by a Shortcut or the share sheet.
struct LogRequest: Identifiable {
    let id = UUID()
    var text = ""
    var capture: CaptureMode?
    var receipt: ExpenseSuggestion?
}

enum AppTab: Hashable {
    case plan, activity, bills, ask
}

@main
struct WorthnookApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var app = AppModel()
    @Environment(\.scenePhase) private var scenePhase
    @State private var lock = AppLockGate()
    @State private var unlockError: String?
    @State private var logRequest: LogRequest?
    @State private var selectedTab: AppTab = .plan
    @State private var planCategory: String?
    @AppStorage(Appearance.storageKey) private var appearance: Appearance = .system

    var body: some Scene {
        WindowGroup {
            Group {
                if let app {
                    Group {
                        if app.session == nil {
                            SignInScreen()
                        } else if app.appLockEnabled && !lock.unlocked {
                            locked
                        } else {
                            tabs(app)
                        }
                    }
                    .environment(app)
                    .task { await app.activate() }
                    .onChange(of: app.session) { _, session in
                        guard session == nil else { return }
                        logRequest = nil
                        planCategory = nil
                        selectedTab = .plan
                    }
                    // Turning the lock on from Settings never locks the person out of the session they are in.
                    .onChange(of: app.appLockEnabled) { _, on in if on { lock.lockTurnedOn() } }
                    .onChange(of: appDelegate.openBills) { selectedTab = .bills }
                    .onReceive(NotificationCenter.default.publisher(for: QuickLogHandoff.notification)) { _ in presentHandoff() }
                    .onReceive(NotificationCenter.default.publisher(for: Notification.Name("worthnook.intent.plan"))) { _ in presentPlanIntent() }
                    .onChange(of: scenePhase) { _, phase in
                        if phase == .active {
                            Task { await app.activate() }
                            presentHandoff()
                            presentPlanIntent()
                            Task { await unlock(byPerson: false) }
                        } else if phase == .background {
                            lock.appLeft()
                            AppDelegate.scheduleRefresh()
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
                switch url.host {
                case "log": presentHandoff(openEmpty: true)
                case "bills": selectedTab = .bills
                case "ask": selectedTab = .ask
                case "plan":
                    selectedTab = .plan
                    planCategory = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "category" }?.value
                default: break
                }
            }
        }
    }

    private func tabs(_ app: AppModel) -> some View {
        TabView(selection: $selectedTab) {
            Tab("Plan", systemImage: "square.grid.2x2", value: AppTab.plan) {
                PlanScreen(openCategory: $planCategory)
            }
            Tab("Activity", systemImage: "list.bullet", value: AppTab.activity) {
                ActivityScreen()
            }
            Tab("Bills", systemImage: "calendar.badge.clock", value: AppTab.bills) {
                BillsScreen()
            }
            .badge(app.bootstrap?.bills.dueSoon.count ?? 0)
            Tab("Ask", systemImage: "sparkles", value: AppTab.ask) {
                AskScreen()
            }
        }
        .tabBarMinimizeBehavior(.onScrollDown)
        .tabViewBottomAccessory {
            LogAccessory { logRequest = LogRequest(capture: $0) }
        }
        .sheet(item: $logRequest, onDismiss: { presentHandoff() }) { request in
            LogSheet(initialText: request.text, capture: request.capture, receipt: request.receipt)
        }
        .id(app.session?.generation)
    }

    private var locked: some View {
        VStack(spacing: Theme.Spacing.cardInner) {
            EmptyStateView(symbol: "lock", title: "Worthnook is locked")
            Button("Unlock") { Task { await unlock(byPerson: true) } }
                .buttonStyle(PrimaryButtonStyle()).disabled(lock.prompting)
            if let unlockError {
                Text(unlockError).foregroundStyle(Tokens.destructive).multilineTextAlignment(.center)
            }
        }
        .padding(Theme.Spacing.gutter)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { DesignBackdrop() }
    }

    private func presentHandoff(openEmpty: Bool = false) {
        guard logRequest == nil, let session = app?.session else { return }
        switch QuickLogHandoff.take(for: session.generation) {
        case .voice: logRequest = LogRequest(capture: .voice)
        case .receipt(let suggestion): logRequest = LogRequest(receipt: suggestion)
        case .sentence(let text): logRequest = LogRequest(text: text)
        case nil: if openEmpty { logRequest = LogRequest() }
        }
    }

    private func presentPlanIntent() {
        let defaults = UserDefaults(suiteName: AppGroup.identifier)
        guard let category = defaults?.string(forKey: "intentPlanCategory") else { return }
        defaults?.removeObject(forKey: "intentPlanCategory")
        selectedTab = .plan
        planCategory = category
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
