import SwiftUI
import WorthnookKit

struct CashFlowScreen: View {
    @Environment(AppModel.self) private var app
    @State private var flow: CashFlow?
    @State private var includeIncome = false
    @State private var error: String?

    var body: some View {
        List {
            if let error {
                Text(error).foregroundStyle(Tokens.destructive)
                Button("Retry") { Task { await load() } }
            } else if let flow {
                Section {
                    Toggle("Include expected income", isOn: $includeIncome)
                } footer: {
                    Text("Projected balances through \(flow.through.rawValue). Expected income stays out of your plan until received.")
                }
                let visible = flow.events.filter { includeIncome || $0.kind != "income" }
                if visible.isEmpty { Text("No scheduled payments in this period.").foregroundStyle(.secondary) }
                ForEach(visible, id: \.occurrence) { event in
                    let account = flow.accounts.first { $0.id == event.accountId }
                    let balance = includeIncome ? event.projectedBalanceCents : event.withoutIncomeCents
                    let short = balance < 0 && account?.kind != "credit_card"
                    VStack(alignment: .leading, spacing: 5) {
                        Text(HumanDate.label(event.date, today: flow.today, timezone: app.timezone))
                            .font(.caption).foregroundStyle(.secondary)
                        LabeledContent(event.name, value: app.money.formatSigned(event.amountCents))
                        LabeledContent(account?.name ?? "Balance after", value: app.money.formatSigned(balance))
                            .font(.subheadline).foregroundStyle(short ? Tokens.destructive : Tokens.mutedForeground)
                        if short { Label("Projected shortfall", systemImage: "exclamationmark.triangle").font(.caption) }
                    }
                    .monospacedDigit()
                }
            } else {
                ProgressView("Checking upcoming payments…")
            }
        }
        .navigationTitle("Cash flow")
        .task(id: app.revision) { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        error = nil
        do { flow = try await app.client.cashFlow() }
        catch { if !Task.isCancelled { self.error = AppModel.message(for: error) } }
    }
}
