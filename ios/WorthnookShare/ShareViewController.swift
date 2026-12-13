import SwiftUI
import UniformTypeIdentifiers
import WorthnookKit

final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let providers = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem }.flatMap { $0.attachments ?? [] } ?? []
        let host = UIHostingController(rootView: ShareView(providers: providers) { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: [])
        })
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor), host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor), host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        host.didMove(toParent: self)
    }
}

private struct ShareView: View {
    let providers: [NSItemProvider]
    let finish: () -> Void
    @State private var draft: QuickLogHandoff?
    @State private var generation: UUID?
    @State private var summary = ""
    @State private var error: String?
    @State private var sent = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                if let error {
                    Text(error)
                } else if sent {
                    Label("Open Worthnook to review and save.", systemImage: "checkmark.circle")
                } else if let draft, let generation {
                    Text(summary).font(.title2).lineLimit(5).privacySensitive()
                    Button("Send to Worthnook") {
                        do {
                            try draft.deposit(for: generation)
                            sent = true
                        } catch {
                            self.error = "Couldn’t share this draft. Open Worthnook and try again."
                        }
                    }
                    .buttonStyle(.glassProminent)
                    Text("Review the expense in Worthnook before saving.").font(.footnote)
                } else {
                    ProgressView("Reading…")
                }
            }
            .multilineTextAlignment(.center)
            .padding(20)
            .navigationTitle("Worthnook")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(sent ? "Done" : "Close", action: finish) } }
        }
        .tint(Tokens.primary)
        .task { await read() }
    }

    private func read() async {
        guard let client = try? AppGroup.signedInClient(), let session = client.session else {
            error = "Sign in to Worthnook first."
            return
        }
        generation = session.generation
        let images = providers.filter { $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) }
        if let image = images.first {
            guard images.count == 1 else { error = "Share one receipt at a time."; return }
            guard let money = await client.cached(Bootstrap.self, path: "bootstrap")?.value.money else {
                error = "Open your plan in Worthnook first so we know which currency to use."
                return
            }
            let data: Data? = await withCheckedContinuation { continuation in
                image.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { bytes, _ in
                    continuation.resume(returning: bytes)
                }
            }
            guard let data, let suggestion = try? await ExpenseSuggestion.scan(data, money: money) else {
                error = "Couldn’t find a single payment total. Try a clearer image or enter it in Worthnook."
                return
            }
            summary = [suggestion.payee, money.format(suggestion.amountCents)].compactMap { $0 }.joined(separator: " · ")
            draft = .receipt(suggestion)
            return
        }
        for provider in providers {
            if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
               let text = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String,
               !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                summary = String(text.prefix(500))
                draft = .sentence(summary)
                return
            }
            if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
               let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
                summary = url.absoluteString
                draft = .sentence(summary)
                return
            }
        }
        error = "Share a receipt, a payment screenshot or a short expense description."
    }
}
