import SwiftUI
import WorthnookKit

struct StatementTable: View {
    let review: StatementReview
    let categories: [WorthnookKit.Category]
    let timezone: String
    let toggle: (String) -> Void
    let choose: (String, String?) -> Void

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                summary
                    .padding(.bottom, Theme.Spacing.gutter)
                header
                ForEach(review.rows) { row in
                    StatementRowView(row: row, review: review, categories: categories, timezone: timezone,
                                     toggle: { toggle(row.lineId) }, choose: { choose(row.lineId, $0) })
                    Rule()
                }
                if !review.upload.refusedRows.isEmpty { refused.padding(.top, Theme.Spacing.group) }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.vertical, Theme.Spacing.cardInner)
        }
        .accessibilityIdentifier("import.table")
    }

    private var summary: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                Text(review.rows.count == 1 ? "1 transaction read" : "\(review.rows.count) transactions read")
                    .font(Theme.Typography.bodyEmphasis)
                    .foregroundStyle(Tokens.foreground)
                Text("\(review.recordedCount) already in Worthnook, skipped")
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.mutedForeground)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("import.summary")
            BalanceCheckLine(check: review.upload.balanceCheck, money: review.money)
            if review.unverifiedCount > 0 {
                Label {
                    Text("\(review.unverifiedCount == 1 ? "1 transaction is" : "\(review.unverifiedCount) transactions are") unverified. This PDF has no text layer, so the transactions come from page images and the server cannot check them against the file. They are not selected. Compare each one with the statement, then select it.")
                } icon: { Image(systemName: "exclamationmark.triangle") }
                    .font(Theme.Typography.helper)
                    .foregroundStyle(Tokens.warning)
                    .accessibilityIdentifier("import.unverified")
            }
        }
    }

    private var header: some View {
        HStack(spacing: Theme.Spacing.cardInner) {
            Color.clear.frame(width: 24, height: 1)
            Eyebrow("Date").frame(width: StatementRowView.dateWidth, alignment: .leading)
            Eyebrow("Payee")
            Spacer(minLength: Theme.Spacing.grid)
            Eyebrow("Amount")
        }
        .padding(.bottom, Theme.Spacing.grid * 2)
        .overlay(alignment: .bottom) { Rule() }
        .accessibilityHidden(true)
    }

    private var refused: some View {
        let refused = review.upload.refusedRows
        return VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            SectionHeader(title: refused.count == 1 ? "1 line was not read" : "\(refused.count) lines were not read")
            Text("The server could not find these values in the file, so it did not make transactions for them. Add them by hand if they are real.")
                .font(Theme.Typography.helper).foregroundStyle(Tokens.mutedForeground)
            ForEach(Array(refused.enumerated()), id: \.offset) { _, item in
                VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                    Text("\(review.upload.source == .images ? "Page" : "Line") \(item.source): \(item.refusal)")
                        .font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.warning)
                    if !item.description.isEmpty {
                        Text(item.description).font(.footnote.monospaced()).foregroundStyle(Tokens.mutedForeground).lineLimit(2)
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
        .accessibilityIdentifier("import.refused")
    }
}

private struct BalanceCheckLine: View {
    let check: StatementUpload.BalanceCheck
    let money: MoneyFormatter

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            HStack(spacing: Theme.Spacing.group) {
                figure("Opening", check.openingBalanceCents)
                figure("Closing", check.closingBalanceCents)
            }
            switch check.status {
            case .agrees:
                Label("The transactions add up to the closing balance.", systemImage: "checkmark").foregroundStyle(Tokens.positive)
            case .differs:
                Label("The transactions do not add up to the closing balance. Difference \(money.formatSigned(check.differenceCents)).",
                      systemImage: "exclamationmark.triangle").foregroundStyle(Tokens.warning)
            case .unknown:
                Text("The statement does not show both balances, so the server cannot check the total.").foregroundStyle(Tokens.mutedForeground)
            }
        }
        .font(Theme.Typography.helper)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("import.balance")
    }

    private func figure(_ title: String, _ cents: Int?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Eyebrow(title)
            Text(cents.map(money.formatSigned) ?? "Not shown")
                .font(Theme.Typography.secondaryFigure)
                .foregroundStyle(cents == nil ? Tokens.mutedForeground : Tokens.foreground)
        }
    }
}

private struct StatementRowView: View {
    static let dateWidth: CGFloat = 52
    @Environment(\.dynamicTypeSize) private var typeSize
    let row: StatementReviewRow
    let review: StatementReview
    let categories: [WorthnookKit.Category]
    let timezone: String
    let toggle: () -> Void
    let choose: (String?) -> Void

    private var selected: Bool { review.selected.contains(row.lineId) }
    private var date: String { HumanDate.range(row.line.date, row.line.date, timezone: timezone) }
    private var recorded: Bool { row.status == .recorded }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.cardInner) {
            selectMark
            if !typeSize.isAccessibilitySize {
                Text(date)
                    .font(Theme.Typography.rowSubtitle.monospacedDigit())
                    .foregroundStyle(Tokens.mutedForeground)
                    .frame(width: Self.dateWidth, alignment: .leading)
            }
            VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                Text(row.payee.isEmpty ? "No payee" : row.payee)
                    .font(Theme.Typography.rowTitle)
                    .foregroundStyle(recorded ? Tokens.mutedForeground : Tokens.foreground)
                if typeSize.isAccessibilitySize {
                    Text(date).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                }
                if !row.description.isEmpty && row.description != row.payee {
                    Text(row.description)
                        .font(Theme.Typography.rowSubtitle)
                        .foregroundStyle(Tokens.mutedForeground)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                        .truncationMode(.middle)
                }
                statusLine
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { if row.bookable { toggle() } }
            Text(review.money.formatSigned(row.line.amountCents))
                .font(Theme.Typography.rowAmount)
                .foregroundStyle(recorded ? Tokens.mutedForeground : row.line.amountCents > 0 ? Tokens.positive : Tokens.foreground)
                .accessibilityIdentifier("import.amount.\(row.lineId)")
        }
        .padding(.vertical, Theme.Spacing.grid * 2)
    }

    @ViewBuilder private var selectMark: some View {
        if row.bookable {
            Button(action: toggle) {
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(selected ? Tokens.primary : Tokens.mutedForeground)
                    .frame(width: 24)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Book \(row.payee), \(date)")
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("import.select.\(row.lineId)")
            .sensoryFeedback(.selection, trigger: selected)
        } else {
            Image(systemName: recorded ? "checkmark" : "questionmark")
                .font(Theme.Typography.symbol)
                .foregroundStyle(Tokens.mutedForeground)
                .frame(width: 24)
                .accessibilityHidden(true)
        }
    }

    @ViewBuilder private var statusLine: some View {
        HStack(spacing: Theme.Spacing.grid * 2) {
            switch row.status {
            case .new:
                categoryMenu
            case .cardPayment:
                Label("Card payment", systemImage: "arrow.left.arrow.right").foregroundStyle(Tokens.mutedForeground)
            case .recorded:
                Text("Already in Worthnook").foregroundStyle(Tokens.mutedForeground)
            case .possibleDuplicate:
                Text("Possible duplicate").foregroundStyle(Tokens.warning)
            }
            if !row.verified && row.bookable {
                Text("Unverified").foregroundStyle(Tokens.warning)
            }
        }
        .font(Theme.Typography.helper)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("import.status.\(row.lineId)")
    }

    private var categoryMenu: some View {
        let current = review.categories[row.lineId] ?? nil
        let name = current.flatMap { id in categories.first { $0.id == id }?.name } ?? "No category"
        return Menu {
            Picker("Category", selection: Binding(get: { current }, set: choose)) {
                Text("No category").tag(String?.none)
                ForEach(categories) { Text($0.name).tag(Optional($0.id)) }
            }
        } label: {
            HStack(spacing: 2) {
                Text(name)
                Image(systemName: "chevron.up.chevron.down").imageScale(.small)
            }
            .foregroundStyle(current == nil ? Tokens.mutedForeground : Tokens.primary)
        }
        .accessibilityLabel("Category for \(row.payee): \(name)")
        .accessibilityIdentifier("import.category.\(row.lineId)")
    }
}

struct BookBar: View {
    let review: StatementReview
    let book: () -> Void
    let startOver: () -> Void

    var body: some View {
        let count = review.chosen.count
        let net = review.chosen.reduce(0) { $0 + $1.line.amountCents }
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            if let error = review.error {
                Text(error).font(Theme.Typography.helper).foregroundStyle(Tokens.destructive)
                    .accessibilityIdentifier("import.bookError")
            }
            Text((count == 1 ? "1 transaction selected" : "\(count) transactions selected") + (count > 0 ? ", net \(review.money.formatSigned(net))" : ""))
                .foregroundStyle(Tokens.foreground)
                .accessibilityIdentifier("import.selection")
            HStack(spacing: Theme.Spacing.cardInner) {
                Button("Upload another file", action: startOver)
                    .buttonStyle(.glass)
                    .disabled(review.booking)
                Button(action: book) {
                    Text(review.booking ? "Booking…" : count == 1 ? "Book 1 transaction" : "Book \(count) transactions")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.glassProminent)
                .disabled(count == 0 || review.booking)
                .accessibilityIdentifier("import.book")
            }
            .controlSize(.large)
        }
        .font(Theme.Typography.helper)
        .padding(Theme.Spacing.gutter)
        .frame(maxWidth: .infinity, alignment: .leading)
        .chromeSurface(.rect(cornerRadius: 28))
        .padding(.horizontal, Theme.Spacing.cardInner)
        .padding(.bottom, Theme.Spacing.grid)
    }
}
