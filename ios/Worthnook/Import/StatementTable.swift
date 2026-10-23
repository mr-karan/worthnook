import SwiftUI
import WorthnookKit

/// Steps 1 and 2 restate what was sent; step 3 lists the server's rows and counts them, never their money.
struct StatementTable: View {
    let review: StatementReview
    let accountName: String
    let categories: [WorthnookKit.Category]
    let timezone: String
    let toggle: (String) -> Void
    let choose: (String, String?) -> Void
    let startOver: () -> Void

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 32) {
                    ImportIntro()
                    ImportStep(1, "File") {
                        FileRow(name: review.fileName, detail: "Read by the server, not kept") {
                            Button("Change", action: startOver)
                                .font(Theme.Typography.bodyCopy)
                                .disabled(review.booking)
                        }
                    }
                    ImportStep(2, "Account") {
                        SummaryRow(accountName, subtitle: "The transactions go into this account.") { EmptyView() }
                    }
                    VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                        StepEyebrow(number: 3, title: "Check the rows")
                        summary
                    }
                }
                .padding(.bottom, Theme.Spacing.cardInner)
                Rule()
                ForEach(review.rows) { row in
                    StatementRowView(row: row, review: review, categories: categories, timezone: timezone,
                                     toggle: { toggle(row.lineId) }, choose: { choose(row.lineId, $0) })
                    Rule()
                }
                if !review.upload.refusedRows.isEmpty { refused.padding(.top, 32) }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, Theme.Spacing.cardInner)
            .padding(.bottom, Theme.Spacing.group)
        }
        .accessibilityIdentifier("import.table")
    }

    private var summary: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                Text(review.rows.count == 1 ? "1 transaction read" : "\(review.rows.count) transactions read")
                    .font(Theme.Typography.bodyEmphasis)
                    .foregroundStyle(Tokens.foreground)
                Text(countsLine)
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("import.summary")
            BalanceCheckLine(check: review.upload.balanceCheck, money: review.money)
            if review.unverifiedCount > 0 {
                Text("\(review.unverifiedCount == 1 ? "1 row is" : "\(review.unverifiedCount) rows are") unverified. This PDF has no text layer, so the server read page images and cannot check them against the file. Compare each one with the statement, then select it.")
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("import.unverified")
            }
        }
    }

    /// Counts of the server's rows only: the phone never adds their amounts.
    private var countsLine: String {
        let selected = review.selected.count
        var parts = [selected == 1 ? "1 row is selected." : "\(selected) rows are selected."]
        let attention = review.needsDecisionCount
        if attention > 0 { parts.append(attention == 1 ? "1 needs your eye." : "\(attention) need your eye.") }
        if review.recordedCount > 0 { parts.append("\(review.recordedCount) already in Worthnook, skipped.") }
        return parts.joined(separator: " ")
    }

    private var refused: some View {
        let refused = review.upload.refusedRows
        return VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                Eyebrow(refused.count == 1 ? "1 line was not read" : "\(refused.count) lines were not read")
                    .accessibilityAddTraits(.isHeader)
                Text("The server could not find these values in the file, so it made no transactions for them. Add them by hand if they are real.")
                    .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.bottom, Theme.Spacing.grid * 2)
            Rule()
            ForEach(Array(refused.enumerated()), id: \.offset) { _, item in
                VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                    HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.grid * 2) {
                        Text("\(review.upload.source == .images ? "Page" : "Line") \(item.source)")
                            .font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
                        StatusPill(text: "Not read", tone: .behind)
                    }
                    Text(item.refusal)
                        .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                    if !item.description.isEmpty {
                        Text(item.description).font(.footnote.monospaced()).foregroundStyle(Tokens.mutedForeground).lineLimit(2)
                    }
                }
                .padding(.vertical, Theme.Spacing.grid * 2)
                .frame(maxWidth: .infinity, minHeight: Theme.Spacing.rowMinHeight, alignment: .leading)
                .accessibilityElement(children: .combine)
                Rule()
            }
        }
        .accessibilityIdentifier("import.refused")
    }
}

/// "Step 1 · File": the eyebrow that numbers a stage of the upload.
struct StepEyebrow: View {
    let number: Int
    let title: String

    var body: some View {
        Eyebrow("Step \(number) · \(title)").accessibilityAddTraits(.isHeader)
    }
}

/// A numbered step with its rows under a hairline, the same rhythm as a summary block.
struct ImportStep<Content: View>: View {
    let number: Int
    let title: String
    @ViewBuilder let content: Content

    init(_ number: Int, _ title: String, @ViewBuilder content: () -> Content) {
        self.number = number
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            StepEyebrow(number: number, title: title).padding(.bottom, Theme.Spacing.grid * 2)
            Rule()
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct BalanceCheckLine: View {
    let check: StatementUpload.BalanceCheck
    let money: MoneyFormatter

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
            HStack(spacing: Theme.Spacing.group) {
                figure("Opening", check.openingBalanceCents)
                figure("Closing", check.closingBalanceCents)
            }
            switch check.status {
            case .agrees:
                Label("The transactions add up to the closing balance.", systemImage: "checkmark")
                    .foregroundStyle(Tokens.mutedForeground)
            case .differs:
                Label("The transactions do not add up to the closing balance. Difference \(money.formatSigned(check.differenceCents)).",
                      systemImage: "exclamationmark.triangle")
                    .foregroundStyle(Tokens.warning)
            case .unknown:
                Text("The statement does not show both balances, so the server cannot check the total.")
                    .foregroundStyle(Tokens.mutedForeground)
            }
        }
        .font(Theme.Typography.rowSubtitle)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("import.balance")
    }

    private func figure(_ title: String, _ cents: Int?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Eyebrow(title)
            Text(cents.map(money.formatSigned) ?? "Not shown")
                .font(Theme.Typography.secondaryFigure)
                .monospacedDigit()
                .foregroundStyle(cents == nil ? Tokens.mutedForeground : Tokens.foreground)
        }
    }
}

/// Payee, date and the server's word for the row; a row that needs a decision carries a warning pill.
private struct StatementRowView: View {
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
            VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                let layout = typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.grid))
                    : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Theme.Spacing.cardInner))
                layout {
                    Text(row.payee.isEmpty ? "No payee" : row.payee)
                        .font(Theme.Typography.rowTitle)
                        .foregroundStyle(recorded ? Tokens.mutedForeground : Tokens.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: typeSize.isAccessibilitySize ? nil : .infinity, alignment: .leading)
                    Text(review.money.formatSigned(row.line.amountCents))
                        .font(Theme.Typography.rowAmount)
                        .monospacedDigit()
                        .foregroundStyle(recorded ? Tokens.mutedForeground : row.line.amountCents > 0 ? Tokens.positive : Tokens.foreground)
                        .accessibilityIdentifier("import.amount.\(row.lineId)")
                }
                if !row.description.isEmpty && row.description != row.payee {
                    Text(row.description)
                        .font(Theme.Typography.rowSubtitle)
                        .foregroundStyle(Tokens.mutedForeground)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                        .truncationMode(.middle)
                }
                statusLine
                if row.status == .new && row.bookable { categoryMenu }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { if row.bookable { toggle() } }
        }
        .padding(.vertical, Theme.Spacing.grid * 2)
        .frame(minHeight: Theme.Spacing.rowMinHeight)
    }

    @ViewBuilder private var selectMark: some View {
        if row.bookable {
            Button(action: toggle) {
                Image(systemName: selected ? "checkmark.square.fill" : "square")
                    .font(.title3)
                    .foregroundStyle(selected ? Tokens.primary : Tokens.mutedForeground)
                    .frame(width: 24)
            }
            .buttonStyle(.plain)
            .frame(minWidth: 44, minHeight: 44)
            .accessibilityLabel("Add \(row.payee), \(date)")
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("import.select.\(row.lineId)")
            .sensoryFeedback(.selection, trigger: selected)
        } else {
            Image(systemName: recorded ? "checkmark" : "minus")
                .font(Theme.Typography.symbol)
                .foregroundStyle(Tokens.mutedForeground)
                .frame(minWidth: 44)
                .accessibilityHidden(true)
        }
    }

    /// The date, then the server's classification as a plain word, or as a pill when the row needs a decision.
    private var statusLine: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.grid))
            : AnyLayout(HStackLayout(alignment: .center, spacing: Theme.Spacing.grid * 2))
        return layout {
            Text(word.map { "\(date) · \($0)" } ?? date)
                .font(Theme.Typography.rowSubtitle)
                .foregroundStyle(Tokens.mutedForeground)
            if row.status == .possibleDuplicate { StatusPill(text: "Possible duplicate", tone: .behind) }
            if !row.verified && row.bookable { StatusPill(text: "Unverified", tone: .behind) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("import.status.\(row.lineId)")
    }

    private var word: String? {
        switch row.status {
        case .new: "New"
        case .cardPayment: "Card payment"
        case .recorded: "Already in Worthnook"
        case .possibleDuplicate: nil
        }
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
            .font(Theme.Typography.rowSubtitle)
            .foregroundStyle(current == nil ? Tokens.mutedForeground : Tokens.foreground)
            .frame(minHeight: 32)
        }
        .accessibilityLabel("Category for \(row.payee): \(name)")
        .accessibilityIdentifier("import.category.\(row.lineId)")
    }
}

/// Counts and adds; it never sums the selected amounts, because a client does not total money.
struct BookBar: View {
    let review: StatementReview
    let book: () -> Void

    var body: some View {
        let count = review.chosen.count
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            if let error = review.error {
                Text(error)
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.destructive)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("import.bookError")
            }
            Text(count == 1 ? "1 transaction selected" : "\(count) transactions selected")
                .font(Theme.Typography.rowSubtitle)
                .foregroundStyle(Tokens.mutedForeground)
                .accessibilityIdentifier("import.selection")
            Button(action: book) {
                HStack(spacing: Theme.Spacing.cardInner) {
                    if review.booking { ProgressView() }
                    Text(review.booking ? "Adding…" : count == 1 ? "Add 1 transaction" : "Add \(count) transactions")
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(count == 0 || review.booking)
            .accessibilityIdentifier("import.book")
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.vertical, Theme.Spacing.cardInner)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Tokens.background)
        .overlay(alignment: .top) { Rule() }
    }
}
