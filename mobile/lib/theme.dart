import 'package:material_ui/material_ui.dart';

/// The Original look's colors, from server/webapp/src/original.css.
@immutable
class Tones extends ThemeExtension<Tones> {
  const Tones({
    required this.background,
    required this.ink,
    required this.card,
    required this.primary,
    required this.onPrimary,
    required this.muted,
    required this.quiet,
    required this.accent,
    required this.danger,
    required this.positive,
    required this.border,
    required this.edge,
    required this.goodSoft,
    required this.warnSoft,
    required this.badSoft,
    required this.panel,
    required this.onPanel,
    required this.panelQuiet,
  });

  final Color background,
      ink,
      card,
      primary,
      onPrimary,
      muted,
      quiet,
      accent,
      danger,
      positive,
      border,
      edge,
      goodSoft,
      warnSoft,
      badSoft,
      panel,
      onPanel,
      panelQuiet;

  static const light = Tones(
    background: Color(0xFFF5F9F7),
    ink: Color(0xFF122624),
    card: Color(0xFFFFFFFF),
    primary: Color(0xFF00624E),
    onPrimary: Color(0xFFFFFFFF),
    muted: Color(0xFFECF3F1),
    quiet: Color(0xFF4B5C5D),
    accent: Color(0xFFE0EFE9),
    danger: Color(0xFFB02B27),
    positive: Color(0xFF00682A),
    border: Color(0xFFDBE3E2),
    edge: Color(0xFF878682),
    goodSoft: Color(0xFFCFF1E0),
    warnSoft: Color(0xFFF9E4A3),
    badSoft: Color(0xFFFED7CD),
    panel: Color(0xFF06544B),
    onPanel: Color(0xFFFFFFFF),
    panelQuiet: Color(0xFFCBE8E8),
  );

  static const dark = Tones(
    background: Color(0xFF091111),
    ink: Color(0xFFE8ECEF),
    card: Color(0xFF111C1C),
    primary: Color(0xFF71D0D2),
    onPrimary: Color(0xFF051212),
    muted: Color(0xFF181C20),
    quiet: Color(0xFFB1B8BE),
    accent: Color(0xFF21262A),
    danger: Color(0xFFFF8A82),
    positive: Color(0xFF90E9A3),
    border: Color(0xFF23272A),
    edge: Color(0xFF80878D),
    goodSoft: Color(0xFF004140),
    warnSoft: Color(0xFF433A16),
    badSoft: Color(0xFF4F251E),
    panel: Color(0xFF0C3B36),
    onPanel: Color(0xFFEEF7F7),
    panelQuiet: Color(0xFFB7D9D9),
  );

  @override
  Tones copyWith() => this;

  @override
  Tones lerp(Tones? other, double t) => t < 0.5 ? this : other ?? this;
}

/// A colour for each kind of category, so a list can be scanned. The icon and the name say the same thing.
enum Tint {
  leaf(Color(0xFFDFF3DF), Color(0xFF1F6B2E), Color(0xFF17301B), Color(0xFF8FD99B)),
  ember(Color(0xFFFFE7D6), Color(0xFFA8430F), Color(0xFF3A2213), Color(0xFFFFB487)),
  sky(Color(0xFFDFEDFB), Color(0xFF1E5C99), Color(0xFF15293D), Color(0xFF93C5F5)),
  plum(Color(0xFFEFE5FA), Color(0xFF6B3FA0), Color(0xFF2B2040), Color(0xFFC9A9F5)),
  rose(Color(0xFFFCE3E8), Color(0xFFA8324F), Color(0xFF3B1B24), Color(0xFFFF9FB2)),
  gold(Color(0xFFFBEFC9), Color(0xFF7A5900), Color(0xFF332A0E), Color(0xFFEBCB6B));

  const Tint(this._ground, this._icon, this._darkGround, this._darkIcon);
  final Color _ground, _icon, _darkGround, _darkIcon;

  (Color ground, Color icon) on(Brightness brightness) => brightness == Brightness.dark ? (_darkGround, _darkIcon) : (_ground, _icon);
}

extension Look on BuildContext {
  Tones get tones => Theme.of(this).extension<Tones>()!;
}

const _tabular = [FontFeature.tabularFigures()];

/// Bricolage Grotesque, for titles and the one lead figure of a screen.
TextStyle display(double size, {Color? color, double weight = 700}) => TextStyle(
  fontFamily: 'Bricolage',
  fontSize: size,
  height: 1.1,
  letterSpacing: size * -0.03,
  color: color,
  fontVariations: [FontVariation('wght', weight)],
  fontFeatures: _tabular,
);

TextStyle text(double size, {Color? color, double weight = 400}) => TextStyle(
  fontFamily: 'Figtree',
  fontSize: size,
  height: 1.35,
  letterSpacing: 0,
  color: color,
  fontVariations: [FontVariation('wght', weight)],
  fontFeatures: _tabular,
);

ThemeData themeFor(Tones tones, Brightness brightness) {
  final shape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(14));
  final label = text(16, weight: 600);
  return ThemeData(
    brightness: brightness,
    fontFamily: 'Figtree',
    scaffoldBackgroundColor: tones.background,
    splashFactory: InkSparkle.splashFactory,
    colorScheme: ColorScheme.fromSeed(seedColor: tones.panel, brightness: brightness).copyWith(
      primary: tones.primary,
      onPrimary: tones.onPrimary,
      surface: tones.background,
      onSurface: tones.ink,
      onSurfaceVariant: tones.quiet,
      error: tones.danger,
      outline: tones.edge,
      outlineVariant: tones.border,
      surfaceContainerHigh: tones.card,
      surfaceContainerLow: tones.card,
      secondaryContainer: tones.accent,
      onSecondaryContainer: tones.ink,
    ),
    textTheme: TextTheme(
      bodyLarge: text(16),
      bodyMedium: text(15),
      bodySmall: text(13, color: tones.quiet),
      titleMedium: text(16, weight: 600),
      labelLarge: label,
    ).apply(bodyColor: tones.ink, displayColor: tones.ink),
    extensions: [tones],
    dividerTheme: DividerThemeData(color: tones.border, space: 1, thickness: 1),
    appBarTheme: AppBarTheme(
      backgroundColor: tones.background,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: false,
      titleTextStyle: display(20, color: tones.ink),
      iconTheme: IconThemeData(color: tones.ink),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(minimumSize: const Size(64, 52), shape: shape, textStyle: label),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        minimumSize: const Size(64, 52),
        shape: shape,
        textStyle: label,
        foregroundColor: tones.ink,
        side: BorderSide(color: tones.border),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(minimumSize: const Size(48, 48), textStyle: text(15, weight: 600)),
    ),
    inputDecorationTheme: InputDecorationThemeData(
      filled: true,
      fillColor: tones.card,
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
      labelStyle: text(16, color: tones.quiet),
      hintStyle: text(16, color: tones.quiet),
      helperMaxLines: 3,
      errorMaxLines: 3,
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: BorderSide(color: tones.edge),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: BorderSide(color: tones.edge.withValues(alpha: 0.5)),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: BorderSide(color: tones.primary, width: 2),
      ),
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: tones.background,
      surfaceTintColor: Colors.transparent,
      showDragHandle: true,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: tones.card,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      height: 64,
      indicatorColor: tones.goodSoft,
      labelTextStyle: WidgetStateProperty.resolveWith(
        (states) =>
            text(12, weight: states.contains(WidgetState.selected) ? 700 : 500, color: states.contains(WidgetState.selected) ? tones.primary : tones.quiet),
      ),
      iconTheme: WidgetStateProperty.resolveWith(
        (states) => IconThemeData(size: 24, color: states.contains(WidgetState.selected) ? tones.primary : tones.quiet),
      ),
    ),
    segmentedButtonTheme: SegmentedButtonThemeData(
      style: SegmentedButton.styleFrom(
        backgroundColor: tones.card,
        selectedBackgroundColor: tones.goodSoft,
        foregroundColor: tones.ink,
        selectedForegroundColor: tones.ink,
        side: BorderSide(color: tones.border),
        textStyle: text(15, weight: 600),
      ),
    ),
    snackBarTheme: SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: tones.ink,
      contentTextStyle: text(15, color: tones.background),
      actionTextColor: brightness == Brightness.light ? Tones.dark.primary : Tones.light.primary,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
    ),
    chipTheme: ChipThemeData(
      backgroundColor: tones.card,
      selectedColor: tones.goodSoft,
      side: BorderSide(color: tones.border),
      labelStyle: text(15, color: tones.ink, weight: 500),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(99)),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
      showCheckmark: false,
    ),
  );
}
