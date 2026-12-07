import Foundation

public struct HouseholdCalendar: Sendable {
    public let calendar: Calendar

    public init(timezone: String) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: timezone) ?? .gmt
        self.calendar = calendar
    }

    public func date(_ value: LedgerDate) -> Date {
        let parts = value.rawValue.split(separator: "-").compactMap { Int($0) }
        guard let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12)) else {
            preconditionFailure("A validated ledger date must form a Gregorian date")
        }
        return date
    }

    public func ledgerDate(_ value: Date) -> LedgerDate {
        let parts = calendar.dateComponents([.year, .month, .day], from: value)
        guard let year = parts.year, let month = parts.month, let day = parts.day,
              let date = LedgerDate(rawValue: String(format: "%04d-%02d-%02d", year, month, day)) else {
            preconditionFailure("A household date must have a valid Gregorian year, month, and day")
        }
        return date
    }
}
