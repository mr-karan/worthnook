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
                VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                    VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                        Image("WorthnookMark")
                            .resizable().renderingMode(.template).scaledToFit()
                            .foregroundStyle(Tokens.primary)
                            .frame(width: 76, height: 76)
                            .accessibilityHidden(true)
                        Text("Welcome to Worthnook")
                            .font(.system(.largeTitle, design: .rounded, weight: .semibold))
                            .fixedSize(horizontal: false, vertical: true)
                            .foregroundStyle(Tokens.foreground)
                        Text("Your household money, together and in focus.")
                            .font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.mutedForeground)
                    }
                    .padding(.top, Theme.Spacing.group)
                    if let notice {
                        Text(notice)
                            .font(Theme.Typography.bodyCopy)
                            .foregroundStyle(Tokens.mutedForeground)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("signIn.notice")
                    }
                    CardSurface {
                        VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                            Label("Sign in", systemImage: "person.crop.circle")
                                .font(Theme.Typography.sectionHeader)
                            field("Server address") {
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
                            Text("Use the address you open Worthnook at in your browser, and your web username and password.")
                                .font(Theme.Typography.helper)
                                .foregroundStyle(Tokens.mutedForeground)
                        }
                    }
                    Button { Task { await signIn() } } label: {
                        HStack {
                            Spacer()
                            if busy { ProgressView() }
                            Text(app.signingOut ? "Signing out…" : busy ? "Signing in…" : "Sign in")
                            Spacer()
                        }
                        .font(Theme.Typography.bodyEmphasis).frame(minHeight: 52)
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(busy || address.isEmpty || username.isEmpty || password.isEmpty)
                    .accessibilityLabel(busy ? "Signing in" : "Sign in")
                    if let error {
                        Text(error).foregroundStyle(Tokens.destructive).accessibilityIdentifier("signIn.error")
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
        case .sessionEnded: return "Your session ended. Sign in again."
        case .signedOut(.revoked): return nil
        case .signedOut(.endedOnThisPhoneOnly): return "Signed out on this phone. The server could not be reached to end the session."
        case .storageUnavailable: return AppModel.message(for: SessionStoreError.storageUnavailable)
        }
    }

    private func field(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            Text(title).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
            content()
                .padding(Theme.Spacing.cardInner)
                .background(Tokens.muted, in: RoundedRectangle(cornerRadius: Theme.Spacing.cardInner, style: .continuous))
        }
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
