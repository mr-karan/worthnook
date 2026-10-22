#if DEBUG
import SwiftUI
import WorthnookKit

struct DesignGallery: View {
    @State private var dark = ProcessInfo.processInfo.arguments.contains("-designGalleryDark")
    @State private var opaqueSurfaces = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                CardSurface {
                    VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                        Text("Sample values").font(Theme.Typography.sectionHeader)
                        Text("Compare the shared views in both appearances and at large text sizes.")
                            .font(Theme.Typography.bodyCopy)
                            .foregroundStyle(Tokens.mutedForeground)
                        Toggle("Dark appearance", isOn: $dark)
                        Toggle("Opaque accessibility fallback", isOn: $opaqueSurfaces)
                        Text("Solid fills used for Reduce Transparency and Increase Contrast.")
                            .font(Theme.Typography.helper).foregroundStyle(Tokens.mutedForeground)
                    }
                }
                specimen("Light · standard text", id: "light.standard", scheme: .light, size: .large)
                specimen("Dark · standard text", id: "dark.standard", scheme: .dark, size: .large)
                specimen("Light · largest accessibility text", id: "light.ax5", scheme: .light, size: .accessibility5)
                specimen("Dark · largest accessibility text", id: "dark.ax5", scheme: .dark, size: .accessibility5)
                CardSurface {
                    VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                        SectionHeader(title: "Category palette")
                        HStack(spacing: Theme.Spacing.grid) {
                            ForEach(0..<8) { index in
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .fill(Theme.category(index))
                                    .frame(height: 34)
                                    .accessibilityLabel("Category colour \(index + 1)")
                            }
                        }
                        ScrollView(.horizontal) {
                            HStack(spacing: Theme.Spacing.cardInner) {
                                ForEach(["capture", "uncategorised", "card payment", "transfer"], id: \.self) {
                                    KindIcon(kind: $0)
                                }
                            }
                        }
                    }
                }
            }
            .padding(Theme.Spacing.gutter)
        }
        .background { DesignBackdrop() }
        .navigationTitle("Design gallery")
        .navigationBarTitleDisplayMode(.inline)
        .preferredColorScheme(dark ? .dark : .light)
    }

    private func specimen(_ title: String, id: String, scheme: ColorScheme, size: DynamicTypeSize) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            Text(title).font(Theme.Typography.sectionHeader).foregroundStyle(Tokens.foreground)
            GallerySpecimen(id: id)
                .padding(Theme.Spacing.gutter)
                .background { DesignBackdrop() }
                .clipShape(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
                .environment(\.colorScheme, scheme)
                .environment(\.dynamicTypeSize, size)
                .environment(\.designOpaqueSurfaces, opaqueSurfaces)
        }
    }
}

private struct GallerySpecimen: View {
    let id: String
    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.group) {
            ListSectionHeader(title: "Essentials", detail: "₹1,87,078.00")
            VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
                StatusPill(text: "₹62,900.00", tone: .onTrack)
                StatusPill(text: "₹4,000.00", tone: .behind)
                StatusPill(text: "-₹1,200.00", tone: .over)
                ChipLabel(title: "All", selected: true)
                ChipLabel(title: "1 overspent")
            }
            HeroCard {
                VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                    HeroFigure(minor: 129450, caption: "Sample period spending")
                    HeroFigure(minor: nil, caption: "Loading figure", loading: true)
                    EffectLine(text: "Sample financial content stays on an opaque background.")
                }
            }
            CardSurface {
                VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                    LedgerRow(title: "Groceries", subtitle: "Sample · Main account", minor: -4599,
                              symbol: "basket")
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("gallery.\(id).groceries")
                    LedgerRow(title: "Refund", subtitle: "Sample · Cash", minor: 1200,
                              symbol: "arrow.uturn.backward", amountKind: .refund)
                    UnavailableValue(reason: "Amount not read")
                }
            }
            StaleBanner(fetchedAt: Date(timeIntervalSince1970: 1_795_350_000))
            GlassEffectContainer(spacing: Theme.Spacing.cardInner) {
                VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                    Button("Start") {}.buttonStyle(PrimaryButtonStyle())
                    Button("Send now") {}.buttonStyle(SecondaryButtonStyle())
                    Button("Start unavailable") {}.buttonStyle(PrimaryButtonStyle()).disabled(true)
                    Button("Send unavailable") {}.buttonStyle(SecondaryButtonStyle()).disabled(true)
                }
            }
            EmptyStateView(symbol: "checkmark", title: "Every bank message is in Activity.")
        }
        .foregroundStyle(Tokens.foreground)
    }
}
#endif
