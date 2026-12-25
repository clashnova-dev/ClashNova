import 'package:sing_box/sing_box.dart';

/// How selected Android packages are applied to the VPN.
enum PerAppMode { bypass, include }

/// Packages the system uses to show a public Wi-Fi login page.
/// They have no launcher icon, so they are not in the app list.
const captivePortalPackages = <String>[
  'com.android.captiveportallogin',
  'com.google.android.captiveportallogin',
];

/// Hosts a captive portal and the OS probe before the user can sign in.
const captivePortalDomains = <String>[
  'connectivitycheck.gstatic.com',
  'connectivitycheck.android.com',
  'www.google.cn',
  'captive.apple.com',
  'www.msftconnecttest.com',
  'www.msftncsi.com',
  'detectportal.firefox.com',
];

class PerAppSelection {
  const PerAppSelection({
    this.mode = PerAppMode.bypass,
    this.packages = const [],
    this.publicWifi = false,
    this.defaultBrowser,
    this.portalApps = const [],
  });

  final PerAppMode mode;
  final List<String> packages;
  final bool publicWifi;

  /// Package that opens http links, added only while [publicWifi] is on.
  final String? defaultBrowser;

  /// Sign-in packages the device resolved at runtime (OEMs rename them);
  /// merged with [captivePortalPackages].
  final List<String> portalApps;

  PerAppMode get storedMode => mode;
}

PerAppMode perAppModeFromName(String? name) =>
    name == 'include' ? PerAppMode.include : PerAppMode.bypass;

/// Merge the user's app list into [base].
///
/// The portal sign-in app only ever talks to the local login page, which a
/// tunnel can never reach, so it stays outside the VPN in every mode — not
/// just while the public Wi-Fi preset is on. Include mode names the only
/// packages that enter the VPN, so the login app must stay off that list;
/// bypass mode adds it to the excluded packages. The preset additionally
/// excludes the default browser and sends the domain probes direct.
SingBoxRoutingRules composePerApp(SingBoxRoutingRules base, PerAppSelection selection) {
  final extra = <String>{
    ...captivePortalPackages,
    ...selection.portalApps,
    if (selection.publicWifi &&
        selection.defaultBrowser != null &&
        selection.defaultBrowser!.isNotEmpty)
      selection.defaultBrowser!,
  }.toList();
  final domains = selection.publicWifi
      ? <String>[...base.bypassDomains, ...captivePortalDomains]
      : base.bypassDomains;
  if (selection.mode == PerAppMode.include && selection.packages.isNotEmpty) {
    final blocked = extra.toSet();
    return base.copyWith(
      proxyApps: selection.packages.where((name) => !blocked.contains(name)).toList(),
      bypassApps: const [],
      bypassDomains: domains,
    );
  }
  return base.copyWith(
    proxyApps: const [],
    bypassApps: [...selection.packages, ...extra],
    bypassDomains: domains,
  );
}
