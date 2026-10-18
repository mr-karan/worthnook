import Foundation
import ImageIO
import UniformTypeIdentifiers

public struct SharedContent: Sendable, Equatable {
    public static let textLimit = 2000

    public let text: String
    public let imageData: Data?

    public init(text: String, imageData: Data? = nil) {
        self.text = text
        self.imageData = imageData
    }

    public var isEmpty: Bool { text.isEmpty && imageData == nil }

    /// A share often carries the same text twice: once as the item's content text and once as an attachment.
    public static func joinedText(_ pieces: [String]) -> String {
        var kept: [String] = []
        for piece in pieces {
            let trimmed = piece.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, !kept.contains(where: { $0.contains(trimmed) }) else { continue }
            kept.removeAll { trimmed.contains($0) }
            kept.append(trimmed)
        }
        return String(kept.joined(separator: "\n").prefix(textLimit))
    }

    nonisolated(nonsending) public static func read(_ providers: [NSItemProvider], text extra: [String] = []) async -> SharedContent {
        var pieces = extra
        var image: Data?
        for provider in providers {
            if image == nil, provider.hasItemConformingToTypeIdentifier(UTType.image.identifier),
               let data = try? await provider.data(for: .image) {
                image = data
            } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                      let data = try? await provider.data(for: .plainText),
                      let value = String(data: data, encoding: .utf8) {
                pieces.append(value)
            } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                      let data = try? await provider.data(for: .url),
                      let value = URL(dataRepresentation: data, relativeTo: nil), !value.isFileURL {
                pieces.append(value.absoluteString)
            }
        }
        return SharedContent(text: joinedText(pieces), imageData: image)
    }
}

public enum StatementShare {
    static let types: [UTType] = [.pdf, .commaSeparatedText, UTType("org.openxmlformats.spreadsheetml.sheet")].compactMap { $0 }

    nonisolated(nonsending) public static func read(_ providers: [NSItemProvider]) async -> StatementFile? {
        for provider in providers {
            guard let type = types.first(where: { provider.hasItemConformingToTypeIdentifier($0.identifier) }),
                  let data = try? await provider.data(for: type) else { continue }
            return StatementFile(name: fileName(provider.suggestedName, type: type), data: data)
        }
        return nil
    }

    /// Mail can suggest a name without its extension; the server reads the type from the name.
    static func fileName(_ suggested: String?, type: UTType) -> String {
        let fallback = type.preferredFilenameExtension ?? "pdf"
        guard let suggested, !suggested.isEmpty else { return "statement.\(fallback)" }
        return StatementFile.isSupported(name: suggested) ? suggested : "\(suggested).\(fallback)"
    }
}

private extension NSItemProvider {
    nonisolated(nonsending) func data(for type: UTType) async throws -> Data {
        try await withCheckedThrowingContinuation { continuation in
            _ = loadDataRepresentation(for: type) { data, error in
                if let data { continuation.resume(returning: data) }
                else { continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown)) }
            }
        }
    }
}

public enum ReceiptImage {
    public static let maxPixelSize = 1600
    /// Stays well under the server's image cap after base64.
    public static let maxBytes = 3_500_000

    public static func jpeg(from data: Data) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        for quality in [0.8, 0.6, 0.4, 0.2] {
            let output = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
            CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            guard CGImageDestinationFinalize(destination) else { return nil }
            if output.length < maxBytes { return output as Data }
        }
        return nil
    }
}
