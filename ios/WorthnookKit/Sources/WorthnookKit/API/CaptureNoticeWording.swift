import Foundation

/// What a waiting bank message still needs, in one line, from the server's draft; "could not be read" only when there is no draft to show.
public struct CaptureNoticeWording: Sendable {
    public let money: MoneyFormatter?
    public init(money: MoneyFormatter?) { self.money = money }

    /// The server read the amount but matched no account, the one gap a person fills in a tap.
    public static func needsAccount(_ capture: Capture) -> Bool {
        guard let draft = capture.draft else { return false }
        return draft.amountCents != nil && draft.accountId == nil
    }

    public func line(for capture: Capture) -> String {
        guard Self.needsAccount(capture), let draft = capture.draft else { return "1 bank message could not be read" }
        let parts = [draft.amountCents.flatMap { amount in money?.format(abs(amount)) }, draft.categoryHint].compactMap { $0 }
        return parts.isEmpty ? "Which account paid?" : "\(parts.joined(separator: " · ")): which account paid?"
    }

    public func notification(for capture: Capture) -> (title: String, body: String) {
        Self.needsAccount(capture) ? (line(for: capture), "Tap to add.") : (line(for: capture), capture.sender)
    }

    /// Activity's notice row; `more` means the server's page ended before the list did.
    public func summary(_ captures: [Capture], more: Bool) -> String {
        if captures.count == 1 && !more, let only = captures.first { return line(for: only) }
        let number = "\(captures.count)\(more ? "+" : "")"
        let missingAccount = captures.filter(Self.needsAccount).count
        if missingAccount == captures.count { return "\(number) bank messages need an account" }
        if missingAccount == 0 { return "\(number) bank messages could not be read" }
        return "\(number) bank messages to add"
    }
}
