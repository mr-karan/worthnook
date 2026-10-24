import Testing
@testable import WorthnookKit

@Test func returningToActiveAfterFaceIDDoesNotPromptAgain() {
    var gate = AppLockGate()
    let asked1 = gate.beginPrompt(enabled: true, byPerson: false)
    #expect(asked1, "A locked app asks once")
    gate.promptEnded(success: true)
    // The Face ID sheet makes the app inactive, then active again: that return must not start another scan.
    let asked2 = gate.beginPrompt(enabled: true, byPerson: false)
    #expect(!asked2)
}

@Test func cancellingDoesNotStartAnotherScanOnItsOwn() {
    var gate = AppLockGate()
    _ = gate.beginPrompt(enabled: true, byPerson: false)
    gate.promptEnded(success: false)
    #expect(!gate.unlocked)
    let asked3 = gate.beginPrompt(enabled: true, byPerson: false)
    #expect(!asked3, "Dismissing Face ID returns to active; no new scan")
    let asked4 = gate.beginPrompt(enabled: true, byPerson: true)
    #expect(asked4, "Unlock tries again")
}

@Test func onlyOnePromptAtATime() {
    var gate = AppLockGate()
    let asked5 = gate.beginPrompt(enabled: true, byPerson: false)
    #expect(asked5)
    let asked6 = gate.beginPrompt(enabled: true, byPerson: false)
    #expect(!asked6, "A second active change during the prompt is ignored")
    let asked7 = gate.beginPrompt(enabled: true, byPerson: true)
    #expect(!asked7)
}

@Test func turningTheLockOnKeepsTheCurrentSessionOpen() {
    var gate = AppLockGate()
    gate.lockTurnedOn()
    let asked8 = gate.beginPrompt(enabled: true, byPerson: false)
    #expect(!asked8)
    gate.appLeft()
    let asked9 = gate.beginPrompt(enabled: true, byPerson: false)
    #expect(asked9, "Coming back after leaving asks again")
}

@Test func leavingClearsAnEarlierCancel() {
    var gate = AppLockGate()
    _ = gate.beginPrompt(enabled: true, byPerson: false)
    gate.promptEnded(success: false)
    gate.appLeft()
    let asked10 = gate.beginPrompt(enabled: true, byPerson: false)
    #expect(asked10)
}

@Test func noPromptWhenTheLockIsOff() {
    var gate = AppLockGate()
    let asked11 = gate.beginPrompt(enabled: false, byPerson: true)
    #expect(!asked11)
}
