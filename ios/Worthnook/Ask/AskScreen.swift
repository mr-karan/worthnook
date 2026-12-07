import SwiftUI
import WorthnookKit

/// Read-only questions about the ledger, answered by the server's model as it streams.
/// The conversation lives in this view only; the server stores none of it.
struct AskScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var turns: [AskTurn] = []
    @State private var question = ""
    @State private var streaming: Task<Void, Never>?
    @FocusState private var focused: Bool

    private static let starters = [
        "How much is ready to assign?",
        "What did I spend on dining this month?",
        "Which bills are due this week?",
        "Am I overspent anywhere?",
    ]

    var body: some View {
        NavigationStack {
            Group {
                if app.bootstrap != nil && !app.aiEnabled {
                    off
                } else {
                    conversation
                }
            }
            .background { DesignBackdrop() }
            .navigationTitle("Ask")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !turns.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("New question", systemImage: "square.and.pencil") {
                            streaming?.cancel()
                            turns = []
                        }
                    }
                }
            }
        }
    }

    private var off: some View {
        ScrollView {
            EmptyStateView(symbol: "sparkles.slash", title: "AI is off on this server",
                           hint: "Ask answers questions from your ledger with the server's model. The server owner turns it on by setting a model key.")
        }
    }

    private var conversation: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                    if turns.isEmpty { starters }
                    ForEach(turns) { turn in AskTurnView(turn: turn).id(turn.id) }
                }
                .padding(Theme.Spacing.gutter)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: turns.last?.answer) {
                guard let last = turns.last?.id else { return }
                withAnimation(reduceMotion ? nil : .snappy) { proxy.scrollTo(last, anchor: .bottom) }
            }
            .safeAreaBar(edge: .bottom) { composer }
        }
    }

    private var starters: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            Text("Ask about your money")
                .font(Theme.Typography.sectionHeader)
                .foregroundStyle(Tokens.foreground)
            Text("Answers read your plan, bills and activity. Nothing is changed.")
                .font(Theme.Typography.rowSubtitle)
                .foregroundStyle(Tokens.mutedForeground)
            FlowLayout(spacing: Theme.Spacing.grid * 2) {
                ForEach(Self.starters, id: \.self) { starter in
                    Chip(title: starter) { send(starter) }
                }
            }
        }
        .padding(.top, Theme.Spacing.group)
    }

    private var composer: some View {
        HStack(alignment: .bottom, spacing: Theme.Spacing.cardInner) {
            TextField("Ask a question", text: $question, axis: .vertical)
                .lineLimit(1...4)
                .font(Theme.Typography.bodyCopy)
                .focused($focused)
                .submitLabel(.send)
                .onSubmit { send(question) }
                .accessibilityIdentifier("ask.field")
            Button {
                if streaming != nil { streaming?.cancel() } else { send(question) }
            } label: {
                Image(systemName: streaming != nil ? "stop.fill" : "arrow.up")
                    .font(Theme.Typography.symbol.weight(.semibold))
                    .foregroundStyle(Tokens.primaryForeground)
                    .frame(width: 36, height: 36)
                    .background(canSend || streaming != nil ? Tokens.primary : Tokens.muted, in: Circle())
                    .frame(minWidth: 44, minHeight: 44)
            }
            .buttonStyle(.plain)
            .disabled(!canSend && streaming == nil)
            .accessibilityLabel(streaming != nil ? "Stop" : "Send")
        }
        .padding(.leading, Theme.Spacing.gutter)
        .padding(.trailing, Theme.Spacing.grid)
        .padding(.vertical, Theme.Spacing.grid)
        .chromeSurface(RoundedRectangle(cornerRadius: 26, style: .continuous), interactive: true)
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.bottom, Theme.Spacing.grid * 2)
    }

    private var canSend: Bool { streaming == nil && !question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func send(_ text: String) {
        let content = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard streaming == nil, !content.isEmpty else { return }
        question = ""
        focused = false
        // The server reads up to 4000 characters a message; a long earlier answer is cut, never the new question.
        let history = turns.flatMap { turn -> [AskMessage] in
            guard turn.failure == nil, !turn.answer.isEmpty else { return [] }
            return [AskMessage(role: .user, content: turn.question), AskMessage(role: .assistant, content: String(turn.answer.prefix(4000)))]
        }
        let turn = AskTurn(question: content)
        turns.append(turn)
        let stream = AskStreamClient(client: app.client).ask(history + [AskMessage(role: .user, content: String(content.prefix(4000)))])
        streaming = Task {
            defer { streaming = nil }
            do {
                for try await event in stream {
                    update(turn.id) { $0.apply(event) }
                }
            } catch is CancellationError {
                update(turn.id) { $0.finished = true }
            } catch {
                update(turn.id) { $0.failure = AppModel.message(for: error); $0.finished = true }
            }
            update(turn.id) { $0.finished = true }
        }
    }

    private func update(_ id: UUID, _ change: (inout AskTurn) -> Void) {
        guard let index = turns.firstIndex(where: { $0.id == id }) else { return }
        change(&turns[index])
    }
}

struct AskTurn: Identifiable, Equatable {
    let id = UUID()
    let question: String
    var answer = ""
    var tools: [String] = []
    var failure: String?
    var finished = false

    mutating func apply(_ event: AskEvent) {
        switch event {
        case .tool(_, let label): if !tools.contains(label) { tools.append(label) }
        case .delta(let text): answer += text
        case .done: finished = true
        case .error(let message): failure = message; finished = true
        }
    }
}

private struct AskTurnView: View {
    let turn: AskTurn

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            HStack {
                Spacer(minLength: Theme.Spacing.group * 2)
                Text(turn.question)
                    .font(Theme.Typography.bodyCopy)
                    .foregroundStyle(Tokens.primaryForeground)
                    .padding(.horizontal, Theme.Spacing.cardInner + 2)
                    .padding(.vertical, Theme.Spacing.grid * 2)
                    .background(Tokens.primary, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .textSelection(.enabled)
            }
            if !turn.tools.isEmpty {
                FlowLayout(spacing: Theme.Spacing.grid) {
                    ForEach(turn.tools, id: \.self) { label in
                        Label(label, systemImage: "magnifyingglass")
                            .font(Theme.Typography.helper.monospaced())
                            .foregroundStyle(Tokens.mutedForeground)
                            .padding(.horizontal, Theme.Spacing.grid * 2)
                            .padding(.vertical, 3)
                            .background(Tokens.muted, in: Capsule())
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("Read \(turn.tools.joined(separator: ", "))")
            }
            if !turn.answer.isEmpty {
                Text(LocalizedStringKey(turn.answer))
                    .font(Theme.Typography.bodyCopy)
                    .foregroundStyle(Tokens.foreground)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            } else if !turn.finished {
                WorkingLine(text: turn.tools.isEmpty ? "Thinking…" : "Reading your ledger…")
            }
            if let failure = turn.failure {
                Label(failure, systemImage: "exclamationmark.triangle")
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.destructive)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// Wraps chips onto as many lines as they need.
struct FlowLayout: Layout {
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(subviews, width: proposal.width ?? .infinity)
        return CGSize(width: proposal.width ?? rows.map(\.width).max() ?? 0, height: rows.last.map { $0.y + $0.height } ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for row in arrange(subviews, width: bounds.width) {
            var x = bounds.minX
            for index in row.indices {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(at: CGPoint(x: x, y: bounds.minY + row.y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
        }
    }

    private struct Row { var indices: [Int] = []; var width: CGFloat = 0; var height: CGFloat = 0; var y: CGFloat = 0 }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> [Row] {
        var rows: [Row] = [Row()]
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            if !rows[rows.count - 1].indices.isEmpty, rows[rows.count - 1].width + spacing + size.width > width {
                let last = rows[rows.count - 1]
                rows.append(Row(y: last.y + last.height + spacing))
            }
            let gap = rows[rows.count - 1].indices.isEmpty ? 0 : spacing
            rows[rows.count - 1].indices.append(index)
            rows[rows.count - 1].width += gap + size.width
            rows[rows.count - 1].height = max(rows[rows.count - 1].height, size.height)
        }
        return rows
    }
}
