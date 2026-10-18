import SwiftUI
import WorthnookKit

// Liquid Glass stays on the system bars and floating controls, so
// content buttons read the same with or without transparency.

struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Theme.Typography.bodyEmphasis)
            .fixedSize(horizontal: false, vertical: true)
            .multilineTextAlignment(.center)
            .foregroundStyle(isEnabled ? Tokens.primaryForeground : Tokens.mutedForeground)
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.vertical, Theme.Spacing.cardInner)
            .frame(minHeight: 48)
            .background(isEnabled ? Tokens.primary : Tokens.muted, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .opacity(configuration.isPressed ? 0.85 : 1)
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

struct SecondaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Theme.Typography.bodyEmphasis)
            .fixedSize(horizontal: false, vertical: true)
            .multilineTextAlignment(.center)
            .foregroundStyle(isEnabled ? Tokens.foreground : Tokens.mutedForeground)
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.vertical, Theme.Spacing.cardInner)
            .frame(minHeight: 48)
            .background(configuration.isPressed ? Tokens.muted : Color.clear, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Tokens.border) }
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}
