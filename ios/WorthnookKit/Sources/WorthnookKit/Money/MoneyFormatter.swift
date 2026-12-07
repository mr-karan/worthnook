import Foundation

public struct MoneyFormatter: Sendable {
    public let currencyCode: String
    public let minorDigits: Int
    private let symbol: String
    public init(currencyCode: String, minorDigits: Int) {
        self.currencyCode = currencyCode.uppercased()
        self.minorDigits = minorDigits
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.locale = Locale(identifier: self.currencyCode == "INR" ? "en_IN" : "en_US")
        formatter.currencyCode = self.currencyCode
        self.symbol = formatter.currencySymbol
    }
    private var scale: Double { pow(10, Double(minorDigits)) }
    private func currency(_ amount: Double) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.locale = Locale(identifier: currencyCode == "INR" ? "en_IN" : "en_US")
        formatter.currencyCode = currencyCode
        formatter.minimumFractionDigits = minorDigits
        formatter.maximumFractionDigits = minorDigits
        return formatter.string(from: NSNumber(value: amount)) ?? "\(symbol)\(amount)"
    }
    public func minorUnits(fromMajor text: String) -> Int? {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...2).contains(parts.count), minorDigits >= 0, !parts[0].isEmpty else { return nil }
        let integer = parts[0].split(separator: ",", omittingEmptySubsequences: false)
        guard !integer.contains(where: \.isEmpty) else { return nil }
        if integer.count > 1 {
            guard integer.last?.count == 3 else { return nil }
            let leftmostLimit = currencyCode == "INR" && integer.count > 2 ? 2 : 3
            guard (1...leftmostLimit).contains(integer[0].count) else { return nil }
            for group in integer.dropFirst().dropLast() {
                guard group.count == (currencyCode == "INR" ? 2 : 3) else { return nil }
            }
        }
        var units = 0
        for group in integer {
            for byte in group.utf8 {
                guard (48...57).contains(byte) else { return nil }
                let (scaled, multiplyOverflow) = units.multipliedReportingOverflow(by: 10)
                let (next, addOverflow) = scaled.addingReportingOverflow(Int(byte - 48))
                guard !multiplyOverflow, !addOverflow else { return nil }
                units = next
            }
        }
        var scale = 1
        for _ in 0..<minorDigits {
            let (next, overflow) = scale.multipliedReportingOverflow(by: 10)
            guard !overflow else { return nil }
            scale = next
        }
        let (major, overflow) = units.multipliedReportingOverflow(by: scale)
        guard !overflow else { return nil }
        if parts.count == 1 { return major }
        let fraction = parts[1]
        guard minorDigits > 0, !fraction.isEmpty, fraction.count <= minorDigits else { return nil }
        var remainder = 0
        for byte in fraction.utf8 {
            guard (48...57).contains(byte) else { return nil }
            remainder = remainder * 10 + Int(byte - 48)
        }
        for _ in fraction.count..<minorDigits { remainder *= 10 }
        let (result, addOverflow) = major.addingReportingOverflow(remainder)
        return addOverflow ? nil : result
    }
    /// The unsigned amount as an editable field value that `minorUnits(fromMajor:)` reads back exactly.
    public func editableMajor(_ minor: Int) -> String {
        let magnitude = minor.magnitude
        guard minorDigits > 0 else { return String(magnitude) }
        var scale: UInt = 1
        for _ in 0..<minorDigits { scale *= 10 }
        let fraction = String(magnitude % scale)
        return "\(magnitude / scale).\(String(repeating: "0", count: minorDigits - fraction.count))\(fraction)"
    }
    public func format(_ minor: Int) -> String { formatSigned(minor) }
    public func formatSigned(_ minor: Int) -> String {
        let value = Double(minor) / scale
        let rendered = currency(abs(value))
        return minor < 0 ? "-\(rendered)" : rendered
    }
    public func formatCompact(_ minor: Int) -> String {
        let major = floor(Double(minor) / scale + 0.5)
        if currencyCode != "INR" {
            let formatter = NumberFormatter()
            formatter.numberStyle = .currency
            formatter.locale = Locale(identifier: "en_US")
            formatter.currencyCode = currencyCode
            formatter.numberStyle = .decimal
            formatter.minimumFractionDigits = 0
            formatter.maximumFractionDigits = 1
            formatter.roundingMode = .halfUp
            let magnitude = abs(major)
            let unit: String
            let divisor: Double
            if magnitude >= 999_950_000_000 { unit = "T"; divisor = 1_000_000_000_000 }
            else if magnitude >= 999_950_000 { unit = "B"; divisor = 1_000_000_000 }
            else if magnitude >= 999_950 { unit = "M"; divisor = 1_000_000 }
            else if magnitude >= 1_000 { unit = "K"; divisor = 1_000 }
            else { unit = ""; divisor = 1 }
            let rendered = formatter.string(from: NSNumber(value: magnitude / divisor)) ?? String(magnitude / divisor)
            return "\(major < 0 ? "-" : "")\(symbol)\(rendered)\(unit)"
        }
        let magnitude = abs(major)
        let sign = major < 0 ? "-" : ""
        let divisor: Double
        let suffix: String
        let digits: Int
        if magnitude >= 10_000_000 { divisor = 10_000_000; suffix = "Cr"; digits = 2 }
        else if magnitude >= 100_000 { divisor = 100_000; suffix = "L"; digits = 2 }
        else if magnitude >= 1_000 { divisor = 1_000; suffix = "K"; digits = 1 }
        else { divisor = 1; suffix = ""; digits = 0 }
        if suffix == "K", (magnitude / divisor).rounded(toOneDecimal: true) >= 100 {
            return "\(sign)\(symbol)1L"
        }
        if suffix == "L", (magnitude / divisor).rounded(toTwoDecimals: true) >= 100 {
            return "\(sign)\(symbol)1Cr"
        }
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: "en_IN")
        formatter.numberStyle = .decimal
        formatter.minimumFractionDigits = 0
        formatter.maximumFractionDigits = digits
        formatter.roundingMode = .halfUp
        let rendered = formatter.string(from: NSNumber(value: magnitude / divisor)) ?? String(magnitude / divisor)
        return "\(sign)\(symbol)\(rendered)\(suffix)"
    }
}
private extension Double {
    func rounded(toOneDecimal: Bool) -> Double { (self * 10).rounded(.toNearestOrAwayFromZero) / 10 }
    func rounded(toTwoDecimals: Bool) -> Double { (self * 100).rounded(.toNearestOrAwayFromZero) / 100 }
}
