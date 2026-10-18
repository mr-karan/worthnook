import SwiftUI
import WorthnookKit

struct TargetEditor: View {
    enum Kind: String, CaseIterable, Identifiable {
        case monthly, weekly, byDate
        var id: String { rawValue }
        var title: String {
            switch self {
            case .monthly: "Monthly"
            case .weekly: "Weekly"
            case .byDate: "By date"
            }
        }
    }

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let model: PlanModel
    let month: String
    let category: BudgetCategoryPlan
    @State private var kind: Kind
    @State private var behavior: TargetBehavior
    @State private var amount: String
    @State private var dueDay: Int?
    @State private var weekday: Int
    @State private var dueDate: LedgerDate
    @State private var repeatMonths: Int?
    @State private var invalid = false

    init(model: PlanModel, month: String, category: BudgetCategoryPlan, defaultDate: LedgerDate) {
        self.model = model
        self.month = month
        self.category = category
        var kind = Kind.monthly, behavior = TargetBehavior.setAside, dueDay: Int?, weekday = 1
        var dueDate = defaultDate, repeatMonths: Int?
        switch category.target {
        case .monthly(let b, _, let day)?: behavior = b; dueDay = day
        case .weekly(let b, _, let day)?: kind = .weekly; behavior = b; weekday = day
        case .byDate(_, let date, let months)?: kind = .byDate; dueDate = date; repeatMonths = months
        case nil: break
        }
        _kind = State(initialValue: kind)
        _behavior = State(initialValue: behavior)
        _amount = State(initialValue: "")
        _dueDay = State(initialValue: dueDay)
        _weekday = State(initialValue: weekday)
        _dueDate = State(initialValue: dueDate)
        _repeatMonths = State(initialValue: repeatMonths)
    }

    var body: some View {
        Form {
            Section {
                Picker("Kind", selection: $kind) {
                    ForEach(Kind.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("plan.target.kind")
            }
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets())

            Section {
                if kind != .byDate {
                    Picker("Each \(kind == .monthly ? "month" : "week")", selection: $behavior) {
                        Text("Set aside").tag(TargetBehavior.setAside)
                        Text("Refill up to").tag(TargetBehavior.refill)
                    }
                }
                HStack {
                    Text(kind == .byDate ? "Amount to have" : "Amount")
                    Spacer()
                    TextField(app.money.format(0), text: $amount)
                        .keyboardType(app.money.minorDigits > 0 ? .decimalPad : .numberPad)
                        .multilineTextAlignment(.trailing)
                        .monospacedDigit()
                        .accessibilityIdentifier("plan.target.amount")
                }
                switch kind {
                case .monthly:
                    Picker("By", selection: $dueDay) {
                        Text("End of the month").tag(Int?.none)
                        ForEach(1...31, id: \.self) { Text("The \(PlanWording.ordinal($0))").tag(Int?.some($0)) }
                    }
                case .weekly:
                    Picker("Every", selection: $weekday) {
                        ForEach(0..<7, id: \.self) { Text(PlanWording.weekdayName($0)).tag($0) }
                    }
                case .byDate:
                    HouseholdDatePicker(title: "By", date: Binding($dueDate), timezone: app.household?.timezone ?? "UTC")
                    Picker("Repeat", selection: $repeatMonths) {
                        Text("Does not repeat").tag(Int?.none)
                        Text("Every month").tag(Int?.some(1))
                        Text("Every 3 months").tag(Int?.some(3))
                        Text("Every 6 months").tag(Int?.some(6))
                        Text("Every year").tag(Int?.some(12))
                    }
                }
            } footer: {
                if invalid { Text("Enter an amount greater than zero.").foregroundStyle(Tokens.destructive) }
            }
            .listRowBackground(Tokens.card)

            if category.target != nil {
                Section {
                    Button("Remove target", role: .destructive) {
                        let month = month, id = category.categoryId
                        Task { if await model.write(app.client, { try await $0.clearTarget(categoryId: id, month: month) }) { dismiss() } }
                    }
                    .disabled(model.writing)
                }
                .listRowBackground(Tokens.card)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Tokens.background)
        .navigationTitle(category.target == nil ? "New target" : "Edit target")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Save", action: save)
                    .disabled(model.writing)
                    .accessibilityIdentifier("plan.target.save")
            }
        }
        .onAppear {
            if amount.isEmpty, let target = category.target { amount = app.money.editableMajor(target.amountCents) }
        }
    }

    private func save() {
        guard let cents = app.money.minorUnits(fromMajor: amount), cents > 0 else { invalid = true; return }
        invalid = false
        let target: CategoryTarget
        switch kind {
        case .monthly: target = .monthly(behavior: behavior, amountCents: cents, dueDay: dueDay)
        case .weekly: target = .weekly(behavior: behavior, amountCents: cents, weekday: weekday)
        case .byDate: target = .byDate(amountCents: cents, dueDate: dueDate, repeatMonths: repeatMonths)
        }
        let month = month, id = category.categoryId
        Task { if await model.write(app.client, { try await $0.setTarget(target, categoryId: id, month: month) }) { dismiss() } }
    }
}
