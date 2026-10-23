import SwiftUI
import WorthnookKit

struct SignInScreen: View {
    @Environment(AppModel.self) private var app
    @State private var address = ""
    @State private var username = ""
    @State private var password = ""
    @State private var error: String?
    @FocusState private var focus: Field?
    private enum Field { case address, username, password }

    private var busy: Bool { app.signingIn || app.signingOut }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 32) {
                    VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
                        Image("WorthnookMark")
                            .resizable().renderingMode(.template).scaledToFit()
                            .foregroundStyle(Tokens.foreground)
                            .frame(width: 40, height: 40)
                            .padding(.bottom, Theme.Spacing.cardInner)
                            .accessibilityHidden(true)
                        Text("Log in to Worthnook")
                            .font(.title2.weight(.semibold))
                            .foregroundStyle(Tokens.foreground)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityAddTraits(.isHeader)
                        Text("Use the username and password from the web app.")
                            .font(Theme.Typography.bodyCopy)
                            .foregroundStyle(Tokens.mutedForeground)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.top, Theme.Spacing.group)
                    if let notice {
                        Text(notice)
                            .font(Theme.Typography.bodyCopy)
                            .foregroundStyle(Tokens.mutedForeground)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("signIn.notice")
                    }
                    VStack(alignment: .leading, spacing: 0) {
                        Rule()
                        field("Server") {
                            TextField("https://money.example.org", text: $address)
                                .textInputAutocapitalization(.never)
                                .keyboardType(.URL)
                                .autocorrectionDisabled()
                                .textContentType(.URL)
                                .focused($focus, equals: .address)
                                .submitLabel(.next)
                                .onSubmit { focus = .username }
                                .accessibilityIdentifier("serverURL")
                                .accessibilityLabel("Server address")
                        }
                        field("Username") {
                            TextField("Username", text: $username)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .textContentType(.username)
                                .focused($focus, equals: .username)
                                .submitLabel(.next)
                                .onSubmit { focus = .password }
                                .accessibilityIdentifier("username")
                        }
                        field("Password") {
                            SecureField("Password", text: $password)
                                .textContentType(.password)
                                .focused($focus, equals: .password)
                                .submitLabel(.go)
                                .onSubmit { Task { await signIn() } }
                                .accessibilityIdentifier("password")
                        }
                    }
                    VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                        Button { Task { await signIn() } } label: {
                            HStack(spacing: Theme.Spacing.cardInner) {
                                if busy { ProgressView() }
                                Text(app.signingOut ? "Logging out…" : busy ? "Logging in…" : "Log in")
                            }
                            .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(PrimaryButtonStyle())
                        .disabled(busy || address.isEmpty || username.isEmpty || password.isEmpty)
                        .accessibilityLabel(busy ? "Logging in" : "Log in")
                        if let error {
                            Text(error)
                                .font(Theme.Typography.bodyCopy)
                                .foregroundStyle(Tokens.destructive)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("signIn.error")
                        }
                    }
                }
                .padding(Theme.Spacing.gutter)
            }
            .background { DesignBackdrop() }
            .navigationBarTitleDisplayMode(.inline)
            .tint(Tokens.primary)
            .onAppear {
                if address.isEmpty, let server = app.lastServer { address = server.serialized }
            }
        }
    }

    private var notice: String? {
        guard case .signedOut(let reason) = app.phase, let reason else { return nil }
        switch reason {
        case .sessionEnded: return "Your session ended. Log in again."
        case .signedOut(.revoked): return nil
        case .signedOut(.endedOnThisPhoneOnly): return "Logged out on this phone. The server could not be reached to end the session."
        case .storageUnavailable: return AppModel.message(for: SessionStoreError.storageUnavailable)
        }
    }

    /// A field row: the name above, the input under it, a hairline below, the same rhythm as a summary row.
    private func field(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            Text(title).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
            content()
                .font(Theme.Typography.bodyCopy)
                .foregroundStyle(Tokens.foreground)
                .frame(minHeight: 32)
        }
        .padding(.vertical, Theme.Spacing.cardInner)
        .frame(minHeight: Theme.Spacing.rowMinHeight)
        .overlay(alignment: .bottom) { Rule() }
    }

    private func signIn() async {
        guard !busy, !username.isEmpty, !password.isEmpty else { return }
        error = nil
        guard let server = ServerOrigin(address) else {
            error = "Enter the server address, for example https://money.example.org. Local http works only in debug builds."
            return
        }
        let typed = password
        password = ""
        focus = nil
        do { try await app.signIn(server: server, username: username.trimmingCharacters(in: .whitespaces), password: typed) }
        catch { self.error = AppModel.message(for: error) }
    }
}
