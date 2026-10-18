import SwiftUI

// Shared with the app, widgets and Share extension. Every role uses a system
// text style so accessibility text sizes continue to scale with iOS settings.
public enum DesignTypography {
    public static let heroFigure = Font.system(.title, weight: .light)
    public static let heroCaption = Font.subheadline
    public static let rowTitle = Font.callout.weight(.medium)
    public static let rowSubtitle = Font.footnote
    public static let rowAmount = Font.callout.weight(.medium).monospacedDigit()
    public static let sectionHeader = Font.subheadline.weight(.semibold)
    public static let secondaryFigure = Font.subheadline.monospacedDigit()
    public static let chip = Font.footnote
    public static let bodyCopy = Font.callout
    public static let bodyEmphasis = Font.callout.weight(.semibold)
    public static let helper = Font.footnote
    public static let symbol = Font.callout.weight(.regular)
    public static let eyebrow = Font.caption.weight(.semibold)
}
