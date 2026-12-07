import SwiftUI
import WorthnookKit

struct SignInScreen: View {
    @Environment(AppModel.self) private var app
    @State private var address = ""
    @State private var username = ""
    @State private var name = ""
    @State private var password = ""
    @State private var error: String?
    /// Set from the server's own answer: an unclaimed server offers setup, a claimed one login.
    @State private var mode: Mode = .login
    @FocusState private var focus: Field?
    private enum Field { case address, username, name, password }
    private enum Mode { case login, setup }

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
                        Text(mode == .setup ? "Set up your Worthnook server" : "Log in to Worthnook")
                            .font(.title2.weight(.semibold))
                            .foregroundStyle(Tokens.foreground)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityAddTraits(.isHeader)
                        Text(mode == .setup ? "This server has no owner yet. The account you create here owns it."
                             : "Use the username and password you set on your server.")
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
                                .onSubmit { focus = mode == .setup ? .name : .password }
                                .accessibilityIdentifier("username")
                        }
                        if mode == .setup {
                            field("Your name") {
                                TextField("Shown in the app", text: $name)
                                    .textContentType(.name)
                                    .focused($focus, equals: .name)
                                    .submitLabel(.next)
                                    .onSubmit { focus = .password }
                                    .accessibilityIdentifier("name")
                            }
                        }
                        field("Password") {
                            SecureField(mode == .setup ? "At least 8 characters" : "Password", text: $password)
                                .textContentType(mode == .setup ? .newPassword : .password)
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
                                Text(app.signingOut ? "Logging out…" : busy ? (mode == .setup ? "Setting up…" : "Logging in…")
                                     : mode == .setup ? "Create owner account" : "Log in")
                            }
                            .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(PrimaryButtonStyle())
                        .disabled(busy || address.isEmpty || username.isEmpty || password.isEmpty)
                        .accessibilityIdentifier("signIn.submit")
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
            .onChange(of: focus) { old, _ in if old == .address { Task { await checkServer() } } }
            .task { await checkServer() }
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
        let user = username.trimmingCharacters(in: .whitespaces)
        do {
            switch mode {
            case .login: try await app.signIn(server: server, username: user, password: typed)
            case .setup:
                let display = name.trimmingCharacters(in: .whitespaces)
                try await app.setUp(server: server, username: user, name: display.isEmpty ? nil : display, password: typed)
            }
        } catch SignInError.setupRequired {
            mode = .setup
            self.error = AppModel.message(for: SignInError.setupRequired)
        } catch SignInError.alreadySetUp {
            mode = .login
            self.error = AppModel.message(for: SignInError.alreadySetUp)
        } catch {
            self.error = AppModel.message(for: error)
        }
    }

    /// Asks the typed server whether it has an owner yet; a failure here says nothing, the submit reports it.
    private func checkServer() async {
        guard let server = ServerOrigin(address), let status = try? await app.status(of: server) else { return }
        mode = status.setupRequired ? .setup : .login
    }
}
