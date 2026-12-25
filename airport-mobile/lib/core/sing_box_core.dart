import 'dart:convert';

import 'package:sing_box/sing_box.dart';

import '../connection.dart';
import 'local_rule_sets.dart';
import 'security.dart';
import 'subscription_parser.dart';
import 'subscription_profile.dart';
import 'tun_settings.dart';

/// Thin wrapper over the `sing_box` plugin: tunnel control + state/stats/logs
/// streams, and mapping of the plugin status to the shared [Phase] machine.
class SingBoxCore {
  final SingBox _sb = SingBox.instance;
  MobileProfile? _profile;

  /// App Group and Packet Tunnel bundle id shared with the iOS Network
  /// Extension (see `ios/PacketTunnel/*`, scaffolded by the plugin's
  /// `add_packet_tunnel.rb`). These match the plugin defaults
  /// (`group.<bundle>` / `<bundle>.PacketTunnel`) but are stated explicitly so
  /// the app<->extension contract is visible in one place.
  static const String iosAppGroup = 'group.dev.airport.airportMobile';
  static const String iosTunnelBundleId =
      'dev.airport.airportMobile.PacketTunnel';

  Future<void> initialize() => _sb.initialize(
    const SingBoxOptions(
      ios: SingBoxIosOptions(
        appGroup: iosAppGroup,
        tunnelBundleIdentifier: iosTunnelBundleId,
        profileName: 'ClashNova',
      ),
    ),
  );

  bool get isConnected => _sb.isConnected;
  SingBoxConnectionStatus get status => _sb.status;
  String? get workingDirectory => _sb.runtimeInfo?.workingDirectory;

  Future<SingBoxRoutingRules> routingRules() => _sb.getRoutingRules();

  Stream<SingBoxConnectionState> watchState() => _sb.watchConnectionState();
  Stream<SingBoxConnectionStats> watchStats() => _sb.watchConnectionStats();
  Stream<List<SingBoxLogEntry>> watchLogBuffer({int maxEntries = 500}) =>
      _sb.watchLogBuffer(maxEntries: maxEntries);
  Stream<List<SingBoxConnection>> watchConnections() => _sb.watchConnections();
  Future<void> closeConnection(String id) => _sb.closeConnection(id);
  Future<void> closeAllConnections() => _sb.closeAllConnections();

  /// Clash routing mode (Rule / Global / Direct). The config builder enables
  /// these by default, so they are live whenever the tunnel is up.
  Stream<SingBoxClashMode> watchClashMode() => _sb.watchClashMode();
  Future<void> setClashMode(String mode) => _sb.setClashMode(mode);

  /// Map the plugin tunnel status to the app's connection [Phase].
  static Phase phaseOf(SingBoxConnectionStatus status) {
    switch (status) {
      case SingBoxConnectionStatus.connected:
        return Phase.connected;
      case SingBoxConnectionStatus.connecting:
        return Phase.connecting;
      case SingBoxConnectionStatus.disconnecting:
        return Phase.disconnecting;
      case SingBoxConnectionStatus.disconnected:
        return Phase.idle;
    }
  }

  /// Connect with a list of sing-box outbound JSON objects (node proxies). The
  /// plugin's config builder wraps them with TUN/DNS/routing and a
  /// selector + urltest group, so node selection and auto-pick work natively.
  Future<void> connectOutbounds(
    List<Map<String, dynamic>> outbounds, {
    String? selectedTag,
  }) {
    validateProxyOutbounds(outbounds);
    return connectProfile({'outbounds': outbounds}, selectedTag: selectedTag);
  }

  /// Ask the core to load [set] before it replaces the previous file.
  Future<void> acceptRuleSet(LocalRuleSet set, String root) async {
    final profile = buildMobileProfile(
      {
        'outbounds': [
          {'type': 'socks', 'tag': 'rule-check', 'server': '1.1.1.1', 'server_port': 1080},
        ],
      },
      options: _sb.configOptions,
      ruleSets: [set],
      ruleSetRoot: root,
    );
    await _sb.checkConfig(jsonEncode(profile.config));
  }

  Future<void> validateProfile(Map<String, dynamic> config) async {
    final profile = buildMobileProfile(
      config,
      options: _sb.configOptions,
      rules: await _sb.getRoutingRules(),
    );
    await _sb.checkConfig(jsonEncode(profile.config));
  }

  Future<void> connectProfile(
    Map<String, dynamic> config, {
    String? selectedTag,
    SingBoxTunStack? tunStack,
    SingBoxRoutingRules? rules,
    List<LocalRuleSet> ruleSets = const [],
    String? ruleSetRoot,
    int mtu = defaultTunMtu,
    bool ipv6 = false,
    bool dnsHijack = true,
  }) async {
    _sb.configOptions = _sb.configOptions.copyWith(
      tun: _sb.configOptions.tun.copyWith(
        stack: tunStack,
        mtu: mtu,
        enableIpv6: ipv6,
      ),
    );
    final prepared = buildMobileProfile(
      config,
      selectedTag: selectedTag,
      options: _sb.configOptions,
      rules: rules ?? await _sb.getRoutingRules(),
      ruleSets: ruleSets,
      ruleSetRoot: ruleSetRoot,
      dnsHijack: dnsHijack,
    );
    await _sb.connect(jsonEncode(prepared.config), applyRules: false);
    _profile = prepared;
  }

  /// iOS reconnects on any network. Android restarts the VPN service if the
  /// process is killed during a network change.
  Future<void> applyRecover(bool enabled) async {
    try {
      final current = await _sb.getSettings();
      await _sb.saveSettings(current.copyWith(autoReconnectOnDisconnect: enabled));
    } catch (_) {}
  }

  Future<void> connectShareLinks(String links) =>
      connectProfile(SubscriptionParser.parseProfile(links));
  Future<void> disconnect() async {
    await _sb.disconnect();
    _profile = null;
  }

  Future<void> select(String outboundTag) async {
    final profile = _profile;
    if (profile == null) throw StateError('No active subscription');
    final changes = profile.select(outboundTag);
    for (final (selector, member) in changes) {
      await _sb.selectOutbound(selector, member);
    }
  }

  Future<int> measureNodeDelay(String tag) => _sb.measureNodeDelay(tag);
}
