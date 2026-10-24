import SwiftUI
import WorthnookKit

/// A summary-screen block: an eyebrow, one plain line that says why the block matters, then its rows.
struct SummarySection<Content: View>: View {
    let title: String
    let explanation: String
    @ViewBuilder let content: Content

    init(_ title: String, explanation: String, @ViewBuilder content: () -> Content) {
        self.title = title
        self.explanation = explanation
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                Eyebrow(title).accessibilityAddTraits(.isHeader)
                Text(explanation)
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.bottom, Theme.Spacing.grid * 2)
            Rule()
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One row on a summary screen: a title and an optional muted subtitle, the figure or pill trailing.
/// At accessibility sizes the figure moves under the words so neither truncates.
struct SummaryRow<Trailing: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    var subtitle: String?
    var chevron = false
    /// A spending bar under the words, for a category row.
    var spend: SpendProgress?
    @ViewBuilder let trailing: Trailing

    init(_ title: String, subtitle: String? = nil, chevron: Bool = false, spend: SpendProgress? = nil,
         @ViewBuilder trailing: () -> Trailing) {
        self.title = title
        self.subtitle = subtitle
        self.chevron = chevron
        self.spend = spend
        self.trailing = trailing()
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: Theme.Spacing.cardInner) {
                if typeSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                        words
                        trailing
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    words
                    Spacer(minLength: Theme.Spacing.grid)
                    trailing
                }
                if chevron {
                    Image(systemName: "chevron.right")
                        .font(Theme.Typography.helper)
                        .foregroundStyle(Tokens.mutedForeground)
                        .accessibilityHidden(true)
                }
            }
            .padding(.vertical, Theme.Spacing.grid * 2)
            .frame(maxWidth: .infinity, minHeight: Theme.Spacing.rowMinHeight, alignment: .leading)
            if let spend, spend.state != .none {
                SpendBar(spend: spend).padding(.bottom, Theme.Spacing.cardInner)
            }
            Rule()
        }
        // A Menu label centres wrapped text; a row always reads from the leading edge.
        .multilineTextAlignment(.leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
            if let subtitle {
                Text(subtitle).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// A plain figure for a `SummaryRow`: foreground, tabular, never coloured.
struct RowFigure: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text).font(Theme.Typography.rowAmount).monospacedDigit().foregroundStyle(Tokens.foreground)
    }
}
