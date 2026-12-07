import SwiftUI
import WorthnookKit

struct HouseholdDatePicker: View {
    let title: String
    @Binding var date: LedgerDate?
    let timezone: String

    var body: some View {
        let dates = HouseholdCalendar(timezone: timezone)
        DatePicker(title, selection: Binding(
            get: { date.map(dates.date) ?? Date() },
            set: { date = dates.ledgerDate($0) }
        ), displayedComponents: .date)
        .environment(\.calendar, dates.calendar)
        .environment(\.timeZone, dates.calendar.timeZone)
        .datePickerStyle(.compact)
    }
}
