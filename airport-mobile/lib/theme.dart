import 'package:flutter/material.dart';

/// Nova Nordic design tokens, shared with the desktop client
/// (airport-client `src/styles/_tokens.scss`): a white page, mist-gray
/// secondary surfaces and a restrained cobalt accent, in light and dark.
/// Colors resolve at runtime against [AppColors.dark], which the app keeps in
/// sync with the active [ThemeData] brightness (see `main.dart`'s MaterialApp
/// builder), so every screen re-colors when the theme mode changes.
class AppColors {
  const AppColors._();

  /// Whether the dark palette is active. Set from the MaterialApp builder
  /// before descendants build, so these getters return the right color.
  static bool dark = false;

  static Color _p(int light, int dark) => Color(AppColors.dark ? dark : light);

  // Accent (--accent / --accent-text / --on-accent).
  static Color get brand => _p(0xFF2855D9, 0xFF91B0FF);
  static Color get brandText => _p(0xFF2855D9, 0xFF91B0FF);
  static Color get brandDark => _p(0xFF2046B8, 0xFFADC4FF);
  static Color get onBrand => _p(0xFFFFFFFF, 0xFF14213D);

  // Text (--text / --strong / --muted).
  static Color get ink => _p(0xFF202630, 0xFFE9EDF5);
  static Color get strong => _p(0xFF2B3340, 0xFFD8DEE9);
  static Color get muted => _p(0xFF626C7B, 0xFFAAB5C6);

  // Surfaces and lines (--bg / --surface / --line / --border).
  /// The page background.
  static Color get paper => _p(0xFFFFFFFF, 0xFF141820);

  /// Mist-gray fill for the few blocks that need a surface of their own.
  static Color get card => _p(0xFFF4F6FA, 0xFF202834);

  /// Dialogs, bottom sheets and input fields.
  static Color get sheet => _p(0xFFFFFFFF, 0xFF1A202A);

  /// The raised thumb of a segmented control (--seg-active).
  static Color get raised => _p(0xFFFFFFFF, 0xFF3A4555);
  static Color get line => _p(0xFFE6E9EE, 0xFF2A3240);
  static Color get border => _p(0xFFD6DBE3, 0xFF3A4555);

  // Selected / hover (--selected / --selected-border / --hover).
  static Color get selected => _p(0xFFEDF1FC, 0xFF24304A);
  static Color get selectedBorder => _p(0xFFAFC0F0, 0xFF4A66A3);
  static Color get hover => _p(0xFFF1F3F7, 0xFF232B38);

  // Neutral pill and segmented track (--pill-bg / --pill-text).
  static Color get pillBg => _p(0xFFEEF0F5, 0xFF202834);
  static Color get pillText => _p(0xFF535D6C, 0xFFC3CBD9);

  // Status tones (good / fair / bad / idle).
  static Color get good => _p(0xFF187650, 0xFF68CBA1);
  static Color get fair => _p(0xFF946013, 0xFFE8B66D);
  static Color get bad => _p(0xFFB83242, 0xFFF18B98);
  static Color get idle => _p(0xFF626C7B, 0xFFAAB5C6);

  // Traffic series (--download / --upload).
  static Color get download => _p(0xFF2855D9, 0xFF91B0FF);
  static Color get upload => _p(0xFF47899B, 0xFF75C3D0);
}

/// Radii and spacing shared across pages.
class AppMetrics {
  const AppMetrics._();

  static const radius = 12.0;
  static const radiusSm = 8.0;
  static const radiusBtn = 8.0;
  static const gap = 16.0;
  static const pad = 20.0;
}

/// Padding for a scrolling page. [bottom] is the design padding; the home
/// indicator inset is added so the last row stays above it. The page
/// background still paints through that inset.
EdgeInsets pageScrollPadding(
  BuildContext context, {
  double left = AppMetrics.pad,
  double top = AppMetrics.pad,
  double right = AppMetrics.pad,
  double bottom = AppMetrics.pad,
}) {
  return EdgeInsets.fromLTRB(
    left,
    top,
    right,
    bottom + MediaQuery.paddingOf(context).bottom,
  );
}

/// Resolve a [ThemeMode] to the concrete light/dark it will paint as. `system`
/// follows the platform brightness; an explicit light or dark choice is kept.
///
/// `main.dart` uses this to set [AppColors.dark] from the *same* value it hands
/// to `MaterialApp.themeMode`, before any page builds — so the runtime palette
/// and the active [ThemeData] can never disagree (dark cards on a light
/// background, or white cards on a dark background).
ThemeMode resolveThemeMode(ThemeMode mode, Brightness platformBrightness) {
  switch (mode) {
    case ThemeMode.light:
      return ThemeMode.light;
    case ThemeMode.dark:
      return ThemeMode.dark;
    case ThemeMode.system:
      return platformBrightness == Brightness.dark
          ? ThemeMode.dark
          : ThemeMode.light;
  }
}

ThemeData buildAppTheme(Brightness brightness) {
  final isDark = brightness == Brightness.dark;
  final brand = Color(isDark ? 0xFF91B0FF : 0xFF2855D9);
  final onBrand = Color(isDark ? 0xFF14213D : 0xFFFFFFFF);
  final ink = Color(isDark ? 0xFFE9EDF5 : 0xFF202630);
  final paper = Color(isDark ? 0xFF141820 : 0xFFFFFFFF);
  final sheet = Color(isDark ? 0xFF1A202A : 0xFFFFFFFF);
  final border = Color(isDark ? 0xFF3A4555 : 0xFFD6DBE3);
  final line = Color(isDark ? 0xFF2A3240 : 0xFFE6E9EE);
  final strong = Color(isDark ? 0xFFD8DEE9 : 0xFF2B3340);
  final selectedBorder = Color(isDark ? 0xFF4A66A3 : 0xFFAFC0F0);

  final base = ThemeData(
    useMaterial3: true,
    brightness: brightness,
    colorScheme: ColorScheme.fromSeed(
      seedColor: brand,
      brightness: brightness,
    ).copyWith(primary: brand, onPrimary: onBrand, surface: sheet),
    scaffoldBackgroundColor: paper,
    splashFactory: InkRipple.splashFactory,
  );
  return base.copyWith(
    appBarTheme: AppBarTheme(
      backgroundColor: paper,
      foregroundColor: ink,
      elevation: 0,
      scrolledUnderElevation: 0,
      surfaceTintColor: Colors.transparent,
      centerTitle: false,
      titleTextStyle: TextStyle(
        color: ink,
        fontSize: 18,
        fontWeight: FontWeight.w700,
        letterSpacing: -0.1,
      ),
    ),
    dividerTheme: DividerThemeData(color: line, space: 1, thickness: 1),
    // Keep sheets to a phone-like measure on iPad; phones are already narrower.
    bottomSheetTheme: const BottomSheetThemeData(
      constraints: BoxConstraints(maxWidth: 520),
    ),
    // Flat by default: no drop shadows, the accent fill is enough to lift it.
    floatingActionButtonTheme: FloatingActionButtonThemeData(
      backgroundColor: brand,
      foregroundColor: onBrand,
      elevation: 0,
      focusElevation: 0,
      hoverElevation: 0,
      highlightElevation: 0,
      shape: const StadiumBorder(),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: brand,
        foregroundColor: onBrand,
        elevation: 0,
        minimumSize: const Size(0, 48),
        textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 15),
        // Filled buttons share the small radius with outlined ones; only the
        // home connect button opts back into a pill (its own StadiumBorder).
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppMetrics.radiusBtn),
        ),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: strong,
        minimumSize: const Size(0, 48),
        side: BorderSide(color: border),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppMetrics.radiusBtn),
        ),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: sheet,
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(AppMetrics.radiusSm),
        borderSide: BorderSide(color: border),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(AppMetrics.radiusSm),
        borderSide: BorderSide(color: border),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(AppMetrics.radiusSm),
        borderSide: BorderSide(color: selectedBorder, width: 1.5),
      ),
    ),
  );
}
