import Foundation

/// Every figure is the server's; the app renders it and adds nothing.
public struct Standing: Codable, Sendable, Hashable {
    public let currencyCode: String
    public let month: String
    public let today: LedgerDate
    public let nextSalaryDate: LedgerDate
    public let readyToAssign: ReadyToAssign
    public let spending: Spending
    public let actions: Actions
    public let runway: Runway
    public let netPosition: NetPosition
    public let setup: Setup
    /// Nil from a server older than the capture check; the app then says nothing about capture.
    public let capture: CaptureHealth?

    /// Whether bank message capture looks alive, decided by the server: the phone cannot see its own automation.
    public struct CaptureHealth: Codable, Sendable, Hashable {
        public enum State: String, Codable, Sendable, Hashable { case never, quiet, active }
        public let lastReceivedAt: Int?
        public let daysSince: Int?
        public let state: State
    }

    public struct Setup: Codable, Sendable, Hashable {
        public enum Step: Int, CaseIterable, Sendable, Hashable {
            case addAccounts = 1, assignMoney, logSpend
        }
        public let hasAccount: Bool
        public let hasAssigned: Bool
        public let hasTransaction: Bool

        public init(hasAccount: Bool, hasAssigned: Bool, hasTransaction: Bool) {
            self.hasAccount = hasAccount
            self.hasAssigned = hasAssigned
            self.hasTransaction = hasTransaction
        }

        public func isDone(_ step: Step) -> Bool {
            switch step {
            case .addAccounts: hasAccount
            case .assignMoney: hasAssigned
            case .logSpend: hasTransaction
            }
        }

        public var currentStep: Step? { Step.allCases.first { !isDone($0) } }
        public var isComplete: Bool { currentStep == nil }
    }

    public struct ReadyToAssign: Codable, Sendable, Hashable {
        public enum State: String, Codable, Sendable, Hashable {
            case unassigned, assigned
            case overAssigned = "over_assigned"
        }
        public let cents: Int
        public let state: State
    }

    public struct Spending: Codable, Sendable, Hashable {
        /// This month's spending, gross minus refunds.
        public let spentCents: Int
        /// Every positive Available outside card payment categories.
        public let leftCents: Int
    }

    public struct Actions: Codable, Sendable, Hashable {
        public let overspent: Overspent
        public let underfunded: Underfunded
        public let cardBills: [CardBill]
        public let bankMessages: BankMessages
    }

    /// Bank messages the server could not book: the set `GET /captures` lists by default.
    public struct BankMessages: Codable, Sendable, Hashable {
        public let count: Int
    }

    public struct Overspent: Codable, Sendable, Hashable {
        /// Total overspending, as a positive amount.
        public let cents: Int
        public let categories: [Category]

        public struct Category: Codable, Sendable, Hashable {
            public let categoryId: String
            public let name: String
            public let availableCents: Int
        }
    }

    public struct Underfunded: Codable, Sendable, Hashable {
        public let count: Int
        public let cents: Int
    }

    public struct CardBill: Codable, Sendable, Hashable, Identifiable {
        /// The server decides it: `overdue` wins, and `notInPlan` is an off-budget card.
        public enum State: String, Codable, Sendable, Hashable {
            case overdue, short, covered
            case notInPlan = "not_in_plan"
        }
        public let accountId: String
        public let name: String
        public let dueDate: LedgerDate
        public let owedCents: Int
        /// Null for an off-budget card.
        public let envelopeAvailableCents: Int?
        /// The part of `owedCents` the payment envelope does not hold. Zero means covered.
        public let shortCents: Int
        public let state: State

        public var id: String { accountId }
    }

    public struct Runway: Codable, Sendable, Hashable {
        public let months: Double?
        public let averageMonthlySpendingCents: Int?
        public let basisMonths: Int
        public let ageOfMoneyDays: Int?
    }

    public struct NetPosition: Codable, Sendable, Hashable {
        public let assetsCents: Int
        public let debtsCents: Int
        public let netCents: Int
    }
}
