import Foundation
import Testing
@testable import WorthnookKit

private func fixture<T: Decodable>(_ name: String, as type: T.Type) throws -> T {
    let url = try #require(Bundle.module.resourceURL).appendingPathComponent("Fixtures/\(name).json")
    return try JSONDecoder().decode(T.self, from: Data(contentsOf: url))
}

@Test func standingDecodesTheServersWhereYouStand() throws {
    let standing = try fixture("standing", as: Standing.self)
    #expect(standing.readyToAssign.state == .unassigned)
    #expect(standing.readyToAssign.cents == 17_377_900)
    #expect(standing.runway.months == 4)
    #expect(standing.netPosition.assetsCents == 66_324_000)
    #expect(standing.netPosition.debtsCents == 16_911_700)
    #expect(standing.netPosition.netCents == 49_412_300)
}

@Test func aCardBillCarriesTheServersState() throws {
    let bills = try fixture("standing", as: Standing.self).actions.cardBills
    #expect(bills.map(\.state) == [.overdue, .covered, .short, .notInPlan])
    // Overdue wins even with money short in the envelope.
    let axis = try #require(bills.first { $0.name == "Axis Credit Card" })
    #expect(axis.state == .overdue && axis.shortCents == 1_357_600)
    let forex = try #require(bills.first { $0.name == "Forex Card" })
    #expect(forex.envelopeAvailableCents == nil)
}

@Test func notInPlanDecodesFromTheServersWord() throws {
    let state = try JSONDecoder().decode(Standing.CardBill.State.self, from: Data(#""not_in_plan""#.utf8))
    #expect(state == .notInPlan)
}

@Test func aSetUpHouseholdHasNoFirstRunStep() throws {
    let setup = try fixture("standing", as: Standing.self).setup
    #expect(setup.isComplete)
    #expect(setup.currentStep == nil)
}

@Test func aFreshInstallStartsAtTheFirstStep() throws {
    let standing = try fixture("standing-empty", as: Standing.self)
    #expect(standing.setup == Standing.Setup(hasAccount: false, hasAssigned: false, hasTransaction: false))
    #expect(standing.setup.currentStep == .addAccounts)
    #expect(!standing.setup.isComplete)
    #expect(standing.runway.months == nil)
}

@Test func theCurrentStepIsTheFirstOneNotDone() {
    let cases: [(Standing.Setup, Standing.Setup.Step?)] = [
        (.init(hasAccount: true, hasAssigned: false, hasTransaction: false), .assignMoney),
        (.init(hasAccount: true, hasAssigned: true, hasTransaction: false), .logSpend),
        // A spend logged before any money is assigned leaves Plan as the step.
        (.init(hasAccount: true, hasAssigned: false, hasTransaction: true), .assignMoney),
        (.init(hasAccount: false, hasAssigned: true, hasTransaction: true), .addAccounts),
        (.init(hasAccount: true, hasAssigned: true, hasTransaction: true), nil),
    ]
    for (setup, step) in cases {
        #expect(setup.currentStep == step)
        #expect(setup.isComplete == (step == nil))
    }
}

@Test func overAssignedDecodesFromTheServersWord() throws {
    let state = try JSONDecoder().decode(Standing.ReadyToAssign.State.self, from: Data(#""over_assigned""#.utf8))
    #expect(state == .overAssigned)
}

@Test func captureAttentionWordsTheServersState() throws {
    func capture(_ json: String) throws -> Standing.CaptureHealth {
        try JSONDecoder().decode(Standing.CaptureHealth.self, from: Data(json.utf8))
    }
    let quiet = try capture(#"{"lastReceivedAt":1,"daysSince":9,"state":"quiet"}"#)
    #expect(GlanceWording.captureAttention(quiet)?.title == "No bank messages in 9 days")
    #expect(GlanceWording.captureStatus(quiet) == "Quiet for 9 days")
    let never = try capture(#"{"lastReceivedAt":null,"daysSince":null,"state":"never"}"#)
    #expect(GlanceWording.captureAttention(never)?.title == "Bank messages are not set up")
    let active = try capture(#"{"lastReceivedAt":1,"daysSince":0,"state":"active"}"#)
    #expect(GlanceWording.captureAttention(active) == nil)
    #expect(GlanceWording.captureAttention(nil) == nil, "An older server says nothing about capture")
}

@Test func standingFromAnOlderServerHasNoCaptureCheck() throws {
    let standing = try fixture("standing", as: Standing.self)
    #expect(standing.capture == nil)
}
