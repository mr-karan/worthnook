import Foundation
import SwiftUI
import WorthnookKit

// Financial role is explicit: a positive net is not automatically income.
struct AmountText: View {
    enum Style { case plain, signed, compact }
    typealias Kind = AmountKind
    @Environment(AppModel.self) private var app
    let minor: Int
    var style: Style = .plain
    var kind: Kind = .expense
    var provisional = false

    var body: some View {
        Text(rendered)
            .monospacedDigit()
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel(rendered)
            .foregroundStyle(provisional ? Tokens.mutedForeground : kind == .income || kind == .refund ? Tokens.positive : Tokens.foreground)
    }

    private var rendered: String {
        let value: String
        switch style {
        case .compact: value = app.money.formatCompact(minor)
        case .signed: value = app.money.formatSigned(minor)
        case .plain: value = app.money.format(minor)
        }
        return style != .signed && (kind == .income || kind == .refund) && minor > 0 ? "+\(value)" : value
    }
}

// Explains missing data rather than rendering a fabricated zero.
struct UnavailableValue: View {
    let reason: String
    var body: some View { Text("– · \(reason)").foregroundStyle(Tokens.mutedForeground) }
}

struct StaleBanner: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let fetchedAt: Date

    var body: some View {
        label
            .chromeSurface(shape)
            .accessibilityLabel("Cached data from \(fetchedAt.formatted(date: .omitted, time: .shortened)); server unreachable")
    }

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: typeSize.isAccessibilitySize ? Theme.radius : 28, style: .continuous)
    }

    private var label: some View {
        Label("Figures from \(fetchedAt.formatted(date: .omitted, time: .shortened)). The server did not answer. Pull to try again.",
              systemImage: "wifi.exclamationmark")
            .font(Theme.Typography.helper)
            .foregroundStyle(Tokens.foreground)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.vertical, Theme.Spacing.cardInner)
    }
}

// Displays a server-described effect without deriving a client-side total.
struct EffectLine: View {
    let text: String
    var body: some View { Text(text).font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.mutedForeground) }
}
