import UIKit
import SwiftUI
import UniformTypeIdentifiers
import WorthnookKit

/// Hands shared text or a link to Quick Log: the sentence waits in the App Group and the app opens on Log with it.
/// Nothing is parsed or saved here; the person checks the draft in the app.
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let model = ShareModel()
        let host = UIHostingController(rootView: ShareView(model: model) { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
        })
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor), host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor), host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        host.didMove(toParent: self)
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        Task { @MainActor in
            guard let text = await Self.sharedText(items) else { model.state = .nothing; return }
            QuickLogHandoff.deposit(text)
            model.state = openContainingApp(URL(string: "worthnook://log")!) ? .opened : .waiting
            if model.state == .opened { extensionContext?.completeRequest(returningItems: [], completionHandler: nil) }
        }
    }

    private static func sharedText(_ items: [NSExtensionItem]) async -> String? {
        for provider in items.flatMap({ $0.attachments ?? [] }) {
            if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
               let text = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String,
               !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return String(text.prefix(500))
            }
            if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
               let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
                return url.absoluteString
            }
        }
        return nil
    }

    /// A share extension has no API to open its app, so this asks the responder chain; on false the sentence waits for the next launch.
    private func openContainingApp(_ url: URL) -> Bool {
        let selector = NSSelectorFromString("openURL:options:completionHandler:")
        var responder: UIResponder? = self
        while let current = responder {
            if current.responds(to: selector), let method = class_getInstanceMethod(type(of: current), selector) {
                typealias Open = @convention(c) (AnyObject, Selector, NSURL, NSDictionary, (@convention(block) (Bool) -> Void)?) -> Void
                unsafeBitCast(method_getImplementation(method), to: Open.self)(current, selector, url as NSURL, NSDictionary(), nil)
                return true
            }
            responder = current.next
        }
        return false
    }
}

@MainActor @Observable
private final class ShareModel {
    enum State { case reading, opened, waiting, nothing }
    var state: State = .reading
}

private struct ShareView: View {
    let model: ShareModel
    let finish: () -> Void

    var body: some View {
        NavigationStack {
            VStack(spacing: Theme.cardInner) {
                switch model.state {
                case .reading, .opened: ProgressView("Opening Worthnook…")
                case .waiting:
                    Text("Open Worthnook to finish logging. The sentence is waiting in Log.").multilineTextAlignment(.center)
                case .nothing:
                    Text("Share text such as “450 swiggy dinner” to log it in Worthnook.").multilineTextAlignment(.center)
                }
            }
            .font(DesignTypography.bodyCopy)
            .foregroundStyle(Tokens.foreground)
            .padding(Theme.gutter)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Tokens.background)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", action: finish) } }
        }
        .tint(Tokens.primary)
    }
}

private enum Theme {
    static let gutter: CGFloat = 20
    static let cardInner: CGFloat = 12
}
