import Foundation

/// When app lock asks for Face ID. The prompt itself takes the app out of active and back, so prompting on every
/// return to active would loop; it asks only while locked, one prompt at a time, and never again on its own after
/// the person cancels until they press Unlock or come back to the app.
public struct AppLockGate: Sendable, Equatable {
    public private(set) var unlocked = false
    public private(set) var prompting = false
    private var declined = false

    public init() {}

    /// Turning the lock on while using the app keeps this session open; it locks from the next time the app leaves.
    public mutating func lockTurnedOn() { unlocked = true }

    public mutating func appLeft() {
        unlocked = false
        declined = false
    }

    /// True when the app should start a prompt now. `byPerson` is the Unlock button; false is a return to active.
    public mutating func beginPrompt(enabled: Bool, byPerson: Bool) -> Bool {
        guard enabled, !unlocked, !prompting, byPerson || !declined else { return false }
        prompting = true
        return true
    }

    public mutating func promptEnded(success: Bool) {
        prompting = false
        unlocked = success
        declined = !success
    }
}
