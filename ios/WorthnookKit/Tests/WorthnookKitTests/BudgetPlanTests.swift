import Foundation
import Testing
@testable import WorthnookKit

private func fixture<T: Decodable>(_ name: String, as type: T.Type) throws -> T {
    let url = Bundle.module.resourceURL!.appendingPathComponent("Fixtures/\(name).json")
    return try JSONDecoder().decode(T.self, from: Data(contentsOf: url))
}

private func row(_ name: String, in plan: BudgetPlan) throws -> BudgetCategoryPlan {
    try #require(plan.groups.flatMap(\.categories).first(where: { $0.categoryName == name }))
}

private let inr = PlanWording(money: MoneyFormatter(currencyCode: "INR", minorDigits: 2))

@Test func planFixtureDecodesMonthFigures() throws {
    let plan = try fixture("budget-plan", as: BudgetPlan.self)
    #expect(plan.month == "2026-02")
    #expect(plan.period.startDate.rawValue == "2026-02-01")
    #expect(plan.readyToAssign == 10_509_216)
    #expect(plan.targetsNeededCents == 526_664)
    #expect(plan.underfundedCents == 400_000)
    #expect(plan.groups.map(\.groupName) == ["Essentials", "Lifestyle", "Financial", "Credit card payments"])
    #expect(plan.totals.activityCents == plan.groups.map(\.totals.activityCents).reduce(0, +))
}

@Test func planFixtureDecodesEveryStatus() throws {
    let plan = try fixture("budget-plan", as: BudgetPlan.self)
    let statuses = Set(plan.groups.flatMap(\.categories).map(\.status))
    // The seed has no card-only overspending; creditOnlyOverspendingIsWordedAsCardDebt covers it.
    #expect(statuses == Set(CategoryStatus.allCases).subtracting([.overspentCard]))
    #expect(try row("Groceries", in: plan).status == .overspent)
    #expect(try row("Healthcare", in: plan).status == .underfunded)
    #expect(try row("Rent", in: plan).status == .funded)
    #expect(try row("Investments", in: plan).status == .empty)
    #expect(try row("Axis Credit Card", in: plan).isCreditCardPayment)
}

@Test func planFixtureDecodesEveryTargetKind() throws {
    let plan = try fixture("budget-plan", as: BudgetPlan.self)
    #expect(try row("Healthcare", in: plan).target == .monthly(behavior: .setAside, amountCents: 500_000, dueDay: 15))
    #expect(try row("Travel", in: plan).target == .monthly(behavior: .refill, amountCents: 300_000, dueDay: nil))
    #expect(try row("Entertainment", in: plan).target == .weekly(behavior: .refill, amountCents: 50_000, weekday: 1))
    #expect(try row("Gifts & Festivals", in: plan).target == .byDate(amountCents: 1_200_000, dueDate: LedgerDate(rawValue: "2026-12-31")!, repeatMonths: 12))
    #expect(try row("Bank Fees", in: plan).target == .byDate(amountCents: 100_000, dueDate: LedgerDate(rawValue: "2026-01-15")!, repeatMonths: nil))
    #expect(try row("Rent", in: plan).target == nil)
    #expect(try row("Rent", in: plan).targetProgress == nil)

    let healthcare = try #require(try row("Healthcare", in: plan).targetProgress)
    #expect(healthcare == TargetProgress(neededCents: 500_000, toGoCents: 400_000, dueDate: nil, expired: false))
    #expect(try row("Gifts & Festivals", in: plan).targetProgress?.dueDate?.rawValue == "2026-12-31")
    #expect(try row("Bank Fees", in: plan).targetProgress?.expired == true)
}

@Test func planWritesReturnThePlan() throws {
    let moved = try fixture("budget-move", as: BudgetPlan.self)
    #expect(moved.month == "2026-02")
    let preview = try fixture("auto-assign-preview", as: AutoAssignPreview.self)
    #expect(preview.strategies.map(\.strategy) == AutoAssignStrategy.allCases)
    #expect(preview.deltaCents(for: .underfunded) == 400_000)
    #expect(preview.deltaCents(for: .resetAvailable) == -20_934_679)
}

@Test func unknownTargetKindFailsDecoding() {
    let json = Data(#"{"kind":"yearly","amountCents":100}"#.utf8)
    #expect(throws: DecodingError.self) { try JSONDecoder().decode(CategoryTarget.self, from: json) }
}

@Test(arguments: [
    (CategoryTarget.monthly(behavior: .setAside, amountCents: 500_000, dueDay: 15),
     #"{"amountCents":500000,"behavior":"set_aside","dueDay":15,"kind":"monthly"}"#),
    (CategoryTarget.monthly(behavior: .refill, amountCents: 300_000, dueDay: nil),
     #"{"amountCents":300000,"behavior":"refill","dueDay":null,"kind":"monthly"}"#),
    (CategoryTarget.weekly(behavior: .refill, amountCents: 50_000, weekday: 1),
     #"{"amountCents":50000,"behavior":"refill","kind":"weekly","weekday":1}"#),
    (CategoryTarget.byDate(amountCents: 100_000, dueDate: LedgerDate(rawValue: "2026-01-15")!, repeatMonths: nil),
     #"{"amountCents":100000,"dueDate":"2026-01-15","kind":"by_date","repeatMonths":null}"#),
]) func targetEncodesTheStrictServerShape(target: CategoryTarget, json: String) throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    #expect(String(decoding: try encoder.encode(target), as: UTF8.self) == json)
    #expect(try JSONDecoder().decode(CategoryTarget.self, from: Data(json.utf8)) == target)
}

@Test func moveFromReadyToAssignSendsExplicitNull() throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let body = MoveBody(month: "2026-02", fromCategoryId: nil, toCategoryId: "c1", amountCents: 1000)
    #expect(String(decoding: try encoder.encode(body), as: UTF8.self)
            == #"{"amountCents":1000,"fromCategoryId":null,"month":"2026-02","toCategoryId":"c1"}"#)
}

@Test func statusLinesMatchTheWebWording() throws {
    let plan = try fixture("budget-plan", as: BudgetPlan.self)
    #expect(inr.categoryNote(try row("Groceries", in: plan)) == "Overspent ₹1,000.00")
    #expect(inr.categoryNote(try row("Healthcare", in: plan)) == "₹4,000.00 more needed by the 15th")
    #expect(inr.categoryNote(try row("Travel", in: plan)) == "Target met")
    #expect(inr.categoryNote(try row("Bank Fees", in: plan)) == "Target date passed")
    #expect(inr.categoryNote(try row("Rent", in: plan)) == nil)
    #expect(inr.categoryNote(try row("Investments", in: plan)) == nil)
    #expect(PlanWording.availableLabel(try row("Groceries", in: plan)) == "Overspent")
}

@Test func creditOnlyOverspendingIsWordedAsCardDebt() throws {
    let json = Data("""
    {"categoryId":"c","categoryName":"Dining","assignedCents":0,"activityCents":-5000,"availableCents":-5000,
     "spendingCents":-5000,"monthLeftCents":-5000,"upcomingCents":0,"isCreditCardPayment":false,
     "cashOverspentCents":0,"creditOverspentCents":5000,"target":null,"targetProgress":null,"status":"overspent_card",
     "spend":{"budgetCents":0,"percent":null,"state":"over"}}
    """.utf8)
    let category = try JSONDecoder().decode(BudgetCategoryPlan.self, from: json)
    #expect(category.status == .overspentCard)
    #expect(inr.categoryNote(category) == "Overspent on card ₹50.00")
    #expect(PlanWording.availableLabel(category) == "Overspent on card")
}

@Test func underfundedByDateNamesTheDueDate() throws {
    let json = Data("""
    {"categoryId":"c","categoryName":"Gifts","assignedCents":0,"activityCents":0,"availableCents":0,
     "spendingCents":0,"monthLeftCents":0,"upcomingCents":0,"isCreditCardPayment":false,
     "cashOverspentCents":0,"creditOverspentCents":0,
     "target":{"kind":"by_date","amountCents":1200000,"dueDate":"2026-12-31","repeatMonths":12},
     "targetProgress":{"neededCents":120000,"toGoCents":120000,"dueDate":"2026-12-31","expired":false},
     "status":"underfunded","spend":{"budgetCents":0,"percent":null,"state":"none"}}
    """.utf8)
    let category = try JSONDecoder().decode(BudgetCategoryPlan.self, from: json)
    #expect(inr.categoryNote(category) == "₹1,200.00 more needed by 31 Dec")
}

@Test func spendBarDecodesTheServersState() throws {
    let plan = try fixture("budget-plan", as: BudgetPlan.self)
    let states = Set(plan.groups.flatMap(\.categories).compactMap(\.spend?.state))
    #expect(states.isSubset(of: [.none, .under, .met, .over]))
    let groceries = try row("Groceries", in: plan)
    #expect(groceries.spend?.state == .over, "An overspent envelope draws a red bar")
}

@Test func spendLineWordsEachState() throws {
    func category(spending: Int, available: Int, spend: String) throws -> BudgetCategoryPlan {
        try JSONDecoder().decode(BudgetCategoryPlan.self, from: Data("""
        {"categoryId":"c","categoryName":"C","assignedCents":0,"activityCents":\(-spending),"availableCents":\(available),
         "spendingCents":\(spending),"monthLeftCents":0,"upcomingCents":0,"isCreditCardPayment":false,
         "cashOverspentCents":0,"creditOverspentCents":0,"target":null,"targetProgress":null,"status":"funded","spend":\(spend)}
        """.utf8))
    }
    #expect(inr.spendLine(try category(spending: 600_000, available: 400_000,
        spend: #"{"budgetCents":1000000,"percent":60,"state":"under"}"#)) == "₹6,000.00 of ₹10,000.00 · 60%")
    #expect(inr.spendLine(try category(spending: 3_528_000, available: 0,
        spend: #"{"budgetCents":3528000,"percent":100,"state":"met"}"#)) == "₹35,280.00 of ₹35,280.00 · Met")
    #expect(inr.spendLine(try category(spending: 624_000, available: -124_000,
        spend: #"{"budgetCents":500000,"percent":125,"state":"over"}"#)) == "₹6,240.00 of ₹5,000.00 · 125%")
    #expect(inr.spendLine(try category(spending: 50_000, available: -50_000,
        spend: #"{"budgetCents":0,"percent":null,"state":"over"}"#)) == "₹500.00 spent, nothing budgeted")
    #expect(inr.spendLine(try category(spending: 0, available: 0,
        spend: #"{"budgetCents":0,"percent":null,"state":"none"}"#)) == nil)
}

@Test func aPlanFromAnOlderServerStillDecodesWithoutBars() throws {
    // Servers before the spending bar send no `spend`; the plan must still load.
    let category = try JSONDecoder().decode(BudgetCategoryPlan.self, from: Data("""
    {"categoryId":"c","categoryName":"Rent","assignedCents":0,"activityCents":0,"availableCents":0,
     "spendingCents":0,"monthLeftCents":0,"upcomingCents":0,"isCreditCardPayment":false,
     "cashOverspentCents":0,"creditOverspentCents":0,"target":null,"targetProgress":null,"status":"empty"}
    """.utf8))
    #expect(category.spend == nil)
    #expect(inr.spendLine(category) == nil)
}

@Test func targetSentencesMatchTheWebWording() {
    #expect(inr.targetSentence(.monthly(behavior: .setAside, amountCents: 500_000, dueDay: 15)) == "Set aside ₹5,000.00 each month by the 15th")
    #expect(inr.targetSentence(.monthly(behavior: .refill, amountCents: 600_000, dueDay: nil)) == "Refill up to ₹6,000.00 each month")
    #expect(inr.targetSentence(.weekly(behavior: .setAside, amountCents: 50_000, weekday: 1)) == "Set aside ₹500.00 every Monday")
    let due = LedgerDate(rawValue: "2026-12-31")!
    #expect(inr.targetSentence(.byDate(amountCents: 1_200_000, dueDate: due, repeatMonths: nil)) == "Have ₹12,000.00 by 31 Dec")
    #expect(inr.targetSentence(.byDate(amountCents: 1_200_000, dueDate: due, repeatMonths: 12)) == "Have ₹12,000.00 by 31 Dec, every year")
    #expect(inr.targetSentence(.byDate(amountCents: 1_200_000, dueDate: due, repeatMonths: 1)) == "Have ₹12,000.00 by 31 Dec, every month")
    #expect(inr.targetSentence(.byDate(amountCents: 1_200_000, dueDate: due, repeatMonths: 3)) == "Have ₹12,000.00 by 31 Dec, every 3 months")
}

@Test func ordinalsFollowEnglish() {
    #expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map(PlanWording.ordinal)
            == ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "31st"])
}

@Test func budgetMonthStepsAcrossYears() {
    #expect(BudgetMonth.adding(1, to: "2026-12") == "2027-01")
    #expect(BudgetMonth.adding(-1, to: "2026-01") == "2025-12")
    #expect(BudgetMonth.adding(0, to: "2026-02") == "2026-02")
    #expect(BudgetMonth.adding(1, to: "2026-13") == nil)
    #expect(BudgetMonth.title("2026-10") == "October 2026")
}
