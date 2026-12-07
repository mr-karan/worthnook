import SwiftUI
import WorthnookKit

/// The floating Liquid Glass capsule above the tab bar: one tap opens Quick Log.
struct LogAccessory: View {
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement
    let log: () -> Void

    var body: some View {
        Button(action: log) {
            HStack(spacing: Theme.Spacing.grid * 2) {
                Image(systemName: "plus").accessibilityHidden(true)
                Text(placement == .inline ? "Log" : "Log a transaction")
                    .foregroundStyle(Tokens.mutedForeground)
                Spacer(minLength: 0)
                if placement != .inline {
                    Text("450 swiggy dinner")
                        .font(Theme.Typography.helper)
                        .foregroundStyle(Tokens.mutedForeground.opacity(0.7))
                        .lineLimit(1)
                        .accessibilityHidden(true)
                }
            }
            .font(Theme.Typography.bodyCopy)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, Theme.Spacing.cardInner)
        .accessibilityLabel("Log a transaction")
        .accessibilityIdentifier("log.accessory")
    }
}
