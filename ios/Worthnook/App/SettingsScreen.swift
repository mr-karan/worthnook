import SwiftUI
import LocalAuthentication
import UIKit
import WorthnookKit

struct SettingsScreen: View {
    @Environment(AppModel.self) private var app
    @AppStorage(Appearance.storageKey) private var appearance: Appearance = .system
    @Environment(\.dismiss) private var dismiss
    @State private var salaryDay = 1
    @State private var timezone = ""
    @State private var savingHousehold = false
    @State private var householdError: String?
    @State private var lockError: String?
    @State private var reminderError: String?
    @State private var signOutError: String?
    @State private var health: Health?

    var body: some View {
        @Bindable var app = app
        NavigationStack {
            Form {
                Section("You") {
                    SettingRow(app.session?.owner.name ?? "Signed in",
                               subtitle: app.session.map { "@\($0.owner.username) on \($0.server.host)" } ?? "No server")
                    NavigationLink { PasswordScreen() } label: { SettingRow("Change password", subtitle: "Other devices are logged out.") }
                        .accessibilityIdentifier("settings.password")
                }
                .listRowBackground(Tokens.card)

                Section {
                    Picker("Month starts on", selection: $salaryDay) {
                        ForEach(1...28, id: \.self) { Text(PlanWording.ordinal($0)).tag($0) }
                    }
                    .accessibilityIdentifier("settings.salaryDay")
                    Picker("Timezone", selection: $timezone) {
                        ForEach(Self.timezones(including: timezone), id: \.self) { Text($0.replacingOccurrences(of: "_", with: " ")).tag($0) }
                    }
                    .pickerStyle(.navigationLink)
                    if let householdError { ErrorLine(text: householdError) }
                } header: {
                    Text("Household")
                } footer: {
                    Text("A month starting on your salary day keeps one paycheck in one plan month. Currency (\(app.money.currencyCode)) is fixed at setup.")
                }
                .listRowBackground(Tokens.card)
                .disabled(savingHousehold || app.bootstrap == nil)

                Section {
                    Toggle(isOn: Binding(get: { app.billRemindersEnabled }, set: { enabled in Task { await setReminders(enabled) } })) {
                        SettingRow("Bill reminders", subtitle: "A notification at 9:00 before each bill and card payment is due.")
                    }
                    .accessibilityIdentifier("settings.billReminders")
                    if let reminderError {
                        ErrorLine(text: reminderError)
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                            Link("Open notification settings", destination: url)
                        }
                    }
                } header: { Text("Reminders") }
                .listRowBackground(Tokens.card)

                Section("Appearance") {
                    Picker("Appearance", selection: $appearance) {
                        ForEach(Appearance.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("settings.appearance")
                }
                .listRowBackground(Tokens.card)

                Section("Privacy") {
                    Toggle(isOn: $app.appLockEnabled) {
                        SettingRow("App lock", subtitle: app.appLockEnabled ? "\(Self.unlockMethod) when you open the app." : "Off. The app opens without \(Self.unlockMethod).")
                    }
                    .onChange(of: app.appLockEnabled) { _, enabled in
                        guard enabled else { return }
                        var error: NSError?
                        if !LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) {
                            app.appLockEnabled = false
                            lockError = "Set a device passcode to turn on app lock."
                        }
                    }
                    if let lockError { ErrorLine(text: lockError) }
                }
                .listRowBackground(Tokens.card)

                Section("About") {
                    SettingRow("Server", subtitle: health.map { "Revision \($0.revision)" } ?? app.serverHost) {
                        Text(health?.version ?? "–").font(Theme.Typography.rowAmount).monospacedDigit().foregroundStyle(Tokens.foreground)
                    }
                    SettingRow("App", subtitle: "This iPhone") {
                        Text(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "–")
                            .font(Theme.Typography.rowAmount).monospacedDigit().foregroundStyle(Tokens.foreground)
                    }
                }
                .listRowBackground(Tokens.card)

                // The one destructive action sits last, apart from the settings above it.
                Section {
                    Button(role: .destructive) { Task { await signOut() } } label: {
                        Text(app.signingOut ? "Logging out…" : "Log out").font(Theme.Typography.rowTitle).foregroundStyle(Tokens.destructive)
                    }
                    .disabled(app.signingOut)
                    .accessibilityIdentifier("settings.logout")
                    if let signOutError { ErrorLine(text: signOutError) }
                }
                .listRowBackground(Tokens.card)
            }
            .scrollContentBackground(.hidden)
            .background { DesignBackdrop() }
            .listSectionSpacing(Theme.Spacing.group)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                }
            }
            .task {
                fillHousehold()
                health = try? await app.client.health()
            }
            .onChange(of: salaryDay) { _, day in
                guard let current = app.bootstrap?.settings, day != current.salaryDay else { return }
                Task { await saveHousehold(SettingsPatch(salaryDay: day)) }
            }
            .onChange(of: timezone) { _, zone in
                guard let current = app.bootstrap?.settings, !zone.isEmpty, zone != current.timezone else { return }
                Task { await saveHousehold(SettingsPatch(timezone: zone)) }
            }
        }
    }

    private func fillHousehold() {
        guard let settings = app.bootstrap?.settings else { return }
        salaryDay = settings.salaryDay
        timezone = settings.timezone
    }

    private func saveHousehold(_ patch: SettingsPatch) async {
        savingHousehold = true
        householdError = nil
        defer { savingHousehold = false }
        do {
            _ = try await app.client.updateSettings(patch)
            await app.changed()
        } catch {
            householdError = AppModel.message(for: error)
            fillHousehold()
        }
    }

    private func setReminders(_ enabled: Bool) async {
        reminderError = nil
        if !(await app.setBillReminders(enabled)) {
            reminderError = "Notifications are off for Worthnook. Turn them on in Settings to get bill reminders."
        }
    }

    private func signOut() async {
        signOutError = nil
        do {
            try await app.signOut()
            dismiss()
        } catch {
            signOutError = AppModel.message(for: error)
        }
    }

    /// Every IANA zone the phone knows, with the current one kept even when the phone does not list it.
    private static func timezones(including current: String) -> [String] {
        let known = TimeZone.knownTimeZoneIdentifiers
        return current.isEmpty || known.contains(current) ? known : [current] + known
    }

    private static var unlockMethod: String {
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        switch context.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        case .opticID: return "Optic ID"
        default: return "Your passcode"
        }
    }
}

/// Changing the password ends every other session; this phone stays signed in.
private struct PasswordScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var current = ""
    @State private var new = ""
    @State private var confirm = ""
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        Form {
            Section {
                SecureField("Current password", text: $current).textContentType(.password)
                SecureField("New password", text: $new).textContentType(.newPassword)
                SecureField("Repeat new password", text: $confirm).textContentType(.newPassword)
            } footer: {
                if !confirm.isEmpty && confirm != new { Text("The new passwords do not match.").foregroundStyle(Tokens.destructive) }
                else { Text("At least 8 characters.") }
            }
            .listRowBackground(Tokens.card)
            if let error { Section { ErrorLine(text: error) }.listRowBackground(Tokens.card) }
            Section {
                Button(saving ? "Changing…" : "Change password") { Task { await save() } }
                    .disabled(saving || current.isEmpty || new.count < 8 || new != confirm)
            }
            .listRowBackground(Tokens.card)
        }
        .scrollContentBackground(.hidden)
        .background { DesignBackdrop() }
        .navigationTitle("Change password")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func save() async {
        guard !saving else { return }
        saving = true
        error = nil
        defer { saving = false }
        do {
            try await app.client.changePassword(current: current, new: new)
            dismiss()
        } catch {
            self.error = AppModel.message(for: error)
        }
    }
}

private struct SettingRow<Trailing: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    var subtitle: String?
    @ViewBuilder let trailing: Trailing

    init(_ title: String, subtitle: String? = nil, @ViewBuilder trailing: () -> Trailing = { EmptyView() }) {
        self.title = title
        self.subtitle = subtitle
        self.trailing = trailing()
    }

    var body: some View {
        // At accessibility sizes the value moves under the words so neither truncates.
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.grid))
            : AnyLayout(HStackLayout(spacing: Theme.Spacing.cardInner))
        layout {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
                if let subtitle { Text(subtitle).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            trailing
        }
        .frame(minHeight: 44)
    }
}

private struct ErrorLine: View {
    let text: String
    var body: some View {
        Text(text).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.destructive).fixedSize(horizontal: false, vertical: true)
    }
}
