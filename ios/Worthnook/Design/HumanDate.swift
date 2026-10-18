import Foundation
import WorthnookKit

// Calendar-day labels are relative to the server's household date, never the
// phone's local clock. Calendar calculations use the household's timezone.
enum HumanDate {
    private static let weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    private static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                                 "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    static func label(_ date: LedgerDate, today: LedgerDate?, timezone: String) -> String {
        guard let calendar = calendar(timezone), let day = civilDate(date, calendar: calendar),
              let reference = today.flatMap({ civilDate($0, calendar: calendar) }) else {
            return range(date, date, timezone: timezone)
        }
        if calendar.isDate(day, inSameDayAs: reference) { return "Today" }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: reference),
           calendar.isDate(day, inSameDayAs: yesterday) { return "Yesterday" }
        let weekday = weekdays[calendar.component(.weekday, from: day) - 1]
        let month = months[calendar.component(.month, from: day) - 1]
        return "\(weekday) \(calendar.component(.day, from: day)) \(month)"
    }

    static func range(_ start: LedgerDate, _ end: LedgerDate, timezone: String) -> String {
        guard let calendar = calendar(timezone), let first = civilDate(start, calendar: calendar),
              let last = civilDate(end, calendar: calendar) else {
            return "\(start.rawValue) – \(end.rawValue)"
        }
        let startParts = calendar.dateComponents([.year, .month, .day], from: first)
        let endParts = calendar.dateComponents([.year, .month, .day], from: last)
        guard let startYear = startParts.year, let startMonth = startParts.month,
              let startDay = startParts.day, let endYear = endParts.year,
              let endMonth = endParts.month, let endDay = endParts.day else {
            return "\(start.rawValue) – \(end.rawValue)"
        }
        let firstLabel = "\(months[startMonth - 1]) \(startDay)"
        if startYear == endYear && startMonth == endMonth {
            return startDay == endDay ? firstLabel : "\(firstLabel) – \(endDay)"
        }
        let lastLabel = "\(months[endMonth - 1]) \(endDay)"
        return startYear == endYear
            ? "\(firstLabel) – \(lastLabel)"
            : "\(firstLabel), \(startYear) – \(lastLabel), \(endYear)"
    }

    private static func calendar(_ timezone: String) -> Calendar? {
        guard let zone = TimeZone(identifier: timezone) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar
    }

    private static func civilDate(_ date: LedgerDate, calendar: Calendar) -> Date? {
        let text = date.rawValue
        guard let year = Int(text.prefix(4)), let month = Int(text.dropFirst(5).prefix(2)),
              let day = Int(text.suffix(2)) else { return nil }
        return calendar.date(from: DateComponents(year: year, month: month, day: day, hour: 12))
    }
}
