import SwiftUI
import WorthnookKit

struct LogAccessory: View {
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement
    let log: () -> Void
    let speak: () -> Void

    var body: some View {
        HStack(spacing: Theme.Spacing.cardInner) {
            Button(action: log) {
                HStack(spacing: Theme.Spacing.grid * 2) {
                    Image(systemName: "plus").accessibilityHidden(true)
                    Text(placement == .inline ? "Log" : "Log an expense")
                        .foregroundStyle(Tokens.mutedForeground)
                    Spacer(minLength: 0)
                }
                .font(Theme.Typography.bodyCopy)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Log an expense")
            .accessibilityIdentifier("log.accessory")
            Button(action: speak) {
                Image(systemName: "mic").frame(minWidth: 44, minHeight: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Log by voice")
            .accessibilityIdentifier("log.accessory.voice")
        }
        .padding(.horizontal, Theme.Spacing.cardInner)
    }
}
