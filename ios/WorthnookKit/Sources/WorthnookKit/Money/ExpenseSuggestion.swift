import Foundation
import Vision

/// Unconfirmed fields for the editor. Ignore unlabelled receipt amounts and conflicting totals.
public struct ExpenseSuggestion: Codable, Sendable {
    public let amountCents: Int
    public let payee: String?

    /// OCR often reads a whole column before the next. Reassemble rows before looking for a total.
    public static func scan(_ data: Data, money: MoneyFormatter) async throws -> ExpenseSuggestion? {
        let observations = try await RecognizeTextRequest().perform(on: data)
        let boxes: [(text: String, rect: CGRect)] = observations.compactMap { observation in
            guard let candidate = observation.topCandidates(1).first else { return nil }
            return (candidate.string, observation.boundingBox.cgRect)
        }
        return ExpenseSuggestion(boxes: boxes, money: money)
    }

    init?(boxes: [(text: String, rect: CGRect)], money: MoneyFormatter) {
        var lines: [[(text: String, rect: CGRect)]] = []
        for box in boxes.sorted(by: { $0.rect.midY > $1.rect.midY }) {
            if let anchor = lines.last?.first?.rect, box.rect.maxY >= anchor.midY {
                lines[lines.count - 1].append(box)
            } else {
                lines.append([box])
            }
        }
        let text = lines.map { line in
            line.sorted { $0.rect.minX < $1.rect.minX }.map(\.text).joined(separator: " ")
        }.joined(separator: "\n")
        self.init(receipt: text, money: money)
    }

    init?(receipt: String, money: MoneyFormatter) {
        let lines = receipt.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
        let unresolved = /^(?i:(?:payment|transaction|transfer)\s+(?:failed|pending|declined|cancel+ed|reversed))\b/
        guard !lines.contains(where: { $0.prefixMatch(of: unresolved) != nil }) else { return nil }
        let label = /^(?i:grand\s+total|total(?:\s+due)?|amount\s+(?:due|payable|paid)|paid|sent|balance\s+due)\b[\s:]*/
        var totals = Set<Int>()
        for (index, line) in lines.enumerated() {
            guard let match = line.prefixMatch(of: label) else { continue }
            let value = String(line[match.range.upperBound...])
            let amount = value.isEmpty ? lines.dropFirst(index + 1).first : value
            if let amount, let cents = money.captureAmount(amount) { totals.insert(cents) }
        }
        let payeeLabel = /^(?i:paid to|sent to|to)[:\s]+/
        let recipients = Set(lines.compactMap { line -> String? in
            guard let match = line.prefixMatch(of: payeeLabel) else { return nil }
            let value = String(line[match.range.upperBound...])
            return value.isEmpty || value.count > 60 ? nil : value
        })
        guard recipients.count <= 1 else { return nil }
        let recipient = recipients.first
        // Payment screenshots often put a currency amount on its own line next to “Paid to …”.
        if recipient != nil && totals.isEmpty {
            for line in lines where line.hasPrefix(money.symbol) || line.hasPrefix(money.currencyCode) {
                if let cents = money.captureAmount(line) { totals.insert(cents) }
            }
        }
        guard totals.count == 1, let total = totals.first else { return nil }
        amountCents = total
        payee = recipient ?? lines.first.flatMap { line in
            guard line.prefixMatch(of: label) == nil, line.count <= 60, line.contains(where: \.isLetter),
                  !line.localizedCaseInsensitiveContains("invoice"), !line.localizedCaseInsensitiveContains("receipt")
            else { return nil }
            return line
        }
    }

    public init?(phrase: String, money: MoneyFormatter) {
        var text = phrase.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.last == "." { text.removeLast() }
        let parts = text.split(whereSeparator: \.isWhitespace)
        guard let first = parts.first, let last = parts.last else { return nil }
        let name: String
        if let amount = money.captureAmount(String(first)) {
            amountCents = amount
            let tail = parts.dropFirst()
            name = (tail.first?.lowercased() == "at" ? tail.dropFirst() : tail).joined(separator: " ")
        } else if let amount = money.captureAmount(String(last)) {
            amountCents = amount
            name = parts.dropLast().joined(separator: " ")
        } else { return nil }
        guard !name.contains(where: \.isNumber) else { return nil }
        payee = name.isEmpty ? nil : name
    }
}

private extension MoneyFormatter {
    func captureAmount(_ text: String) -> Int? {
        let symbols = currencyCode == "INR" ? ["₹", "INR", "RS.", "RS"] : [currencyCode, symbol]
        let prefix = symbols.first { text.uppercased().hasPrefix($0) } ?? ""
        guard let amount = minorUnits(fromMajor: String(text.dropFirst(prefix.count))), amount > 0 else { return nil }
        return amount
    }
}
