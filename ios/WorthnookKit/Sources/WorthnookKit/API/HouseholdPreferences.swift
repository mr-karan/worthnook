import Foundation

public struct HouseholdPreferences: Codable, Sendable {
    public let generation: UUID
    public let currencyCode: String
    public let minorDigits: Int
    public let timezone: String
    public let aiEnabled: Bool
    public let voiceEnabled: Bool?

    public init(session: Session, household: Users) {
        generation = session.generation
        currencyCode = household.currencyCode
        minorDigits = household.minorDigits
        timezone = household.timezone
        aiEnabled = household.aiEnabled
        voiceEnabled = household.voiceEnabled
    }

    public func household(for session: Session) -> Users {
        Users(users: [session.user], currencyCode: currencyCode, minorDigits: minorDigits,
              timezone: timezone, aiEnabled: aiEnabled, voiceEnabled: voiceEnabled)
    }
}
