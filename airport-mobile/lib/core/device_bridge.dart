import 'package:flutter/services.dart';

/// Android-only device helpers. Missing on iOS and in tests.
class DeviceBridge {
  DeviceBridge({MethodChannel? channel}) : _channel = channel ?? const MethodChannel('dev.airport/device');

  final MethodChannel _channel;

  Future<List<String>> abis() => _strings('abis');

  /// Installed apps for the per-app list. [system] also lists packages without
  /// a launcher icon, such as the Wi-Fi sign-in app.
  Future<List<InstalledApp>> apps({bool system = false}) async {
    try {
      final raw = await _channel.invokeMethod<List<dynamic>>('apps', {'system': system});
      if (raw == null) return const [];
      return [
        for (final item in raw)
          if (item is Map) InstalledApp(packageName: '${item['package'] ?? ''}', label: '${item['label'] ?? ''}'),
      ].where((app) => app.packageName.isNotEmpty && app.label.isNotEmpty).toList();
    } on MissingPluginException {
      return const [];
    }
  }

  /// App icon as PNG bytes, or null when the package has none.
  Future<Uint8List?> appIcon(String packageName) async {
    try {
      return await _channel.invokeMethod<Uint8List>('appIcon', {'package': packageName});
    } on PlatformException {
      return null;
    } on MissingPluginException {
      return null;
    }
  }

  /// Packages handling the system captive portal sign-in, detected at runtime
  /// because the name varies by Android version and OEM.
  Future<List<String>> captivePortalApps() => _strings('captivePortalApps');

  Future<String?> defaultBrowser() async {
    try {
      final name = await _channel.invokeMethod<String>('defaultBrowser');
      if (name == null || name.isEmpty) return null;
      return name;
    } on MissingPluginException {
      return null;
    }
  }

  /// Bind this process to a non-VPN network for one direct download.
  Future<bool> bindDirect(bool enable) async {
    try {
      return await _channel.invokeMethod<bool>('bindDirect', {'enable': enable}) ?? false;
    } on MissingPluginException {
      return true;
    }
  }

  Future<bool> canInstallPackages() async {
    try {
      return await _channel.invokeMethod<bool>('canInstall') ?? false;
    } on MissingPluginException {
      return false;
    }
  }

  Future<void> openInstallSettings() async {
    try {
      await _channel.invokeMethod<void>('openInstallSettings');
    } on MissingPluginException {
      return;
    }
  }

  Future<void> installApk(String path) => _channel.invokeMethod<void>('installApk', {'path': path});

  /// Whether this app is the system's always-on VPN. Android only.
  Future<bool> alwaysOnVpn() async {
    try {
      return await _channel.invokeMethod<bool>('alwaysOnVpn') ?? false;
    } on MissingPluginException {
      return false;
    }
  }

  Future<void> openVpnSettings() async {
    try {
      await _channel.invokeMethod<void>('openVpnSettings');
    } on MissingPluginException {
      return;
    }
  }

  Future<List<String>> _strings(String method) async {
    try {
      final raw = await _channel.invokeMethod<List<dynamic>>(method);
      return raw?.map((item) => '$item').where((item) => item.isNotEmpty).toList() ?? const [];
    } on MissingPluginException {
      return const [];
    }
  }
}

class InstalledApp {
  const InstalledApp({required this.packageName, required this.label});

  final String packageName;
  final String label;
}
