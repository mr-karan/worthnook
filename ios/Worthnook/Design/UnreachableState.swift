import SwiftUI
import WorthnookKit

struct UnreachableState: View {
    let host: String
    let retry: () -> Void
    let changeServer: () -> Void

    var body: some View {
        VStack(spacing: Theme.Spacing.cardInner) {
            Image(systemName: "wifi.exclamationmark")
                .font(Theme.Typography.heroFigure)
                .foregroundStyle(Tokens.mutedForeground)
                .accessibilityHidden(true)
            Text("Can't reach \(host)")
                .font(Theme.Typography.sectionHeader)
                .foregroundStyle(Tokens.foreground)
                .multilineTextAlignment(.center)
            Text("Nothing was changed. Check your connection, then try again.")
                .font(Theme.Typography.bodyCopy)
                .foregroundStyle(Tokens.mutedForeground)
                .multilineTextAlignment(.center)
            VStack(spacing: Theme.Spacing.grid) {
                Button("Try again", action: retry)
                    .buttonStyle(PrimaryButtonStyle())
                Button("Change server", action: changeServer)
                    .buttonStyle(SecondaryButtonStyle())
            }
            .padding(.top, Theme.Spacing.cardInner)
        }
        .frame(maxWidth: .infinity)
        .padding(Theme.Spacing.gutter)
        .accessibilityElement(children: .contain)
    }
}
