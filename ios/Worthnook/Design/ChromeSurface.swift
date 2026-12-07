import SwiftUI
import WorthnookKit

struct ChromeSurface<S: Shape>: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.designOpaqueSurfaces) private var opaqueSurfaces
    let shape: S
    var tint: Color?
    var interactive = false

    func body(content: Content) -> some View {
        if reduceTransparency || contrast == .increased || opaqueSurfaces {
            content
                .background(tint ?? Tokens.card, in: shape)
                .overlay(shape.stroke(Tokens.border, lineWidth: contrast == .increased ? 1 : 0))
        } else {
            let glass = Glass.regular.tint(tint)
            content.glassEffect(interactive ? glass.interactive() : glass, in: shape)
        }
    }
}

extension View {
    func chromeSurface<S: Shape>(_ shape: S, tint: Color? = nil, interactive: Bool = false) -> some View {
        modifier(ChromeSurface(shape: shape, tint: tint, interactive: interactive))
    }
}
