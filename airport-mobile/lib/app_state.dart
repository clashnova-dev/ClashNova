import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart' show ThemeMode;
import 'package:flutter/widgets.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:sing_box/sing_box.dart';

import 'connection.dart';
import 'core/app_update.dart';
import 'core/device_bridge.dart';
import 'core/latency.dart';
import 'core/node_tls.dart';
import 'core/local_rule_sets.dart';
import 'core/mobile_http.dart';
import 'core/per_app.dart';
import 'core/security.dart';
import 'core/sing_box_core.dart';
import 'core/lan/lan_service.dart';
import 'core/lan/lan_storage.dart';
import 'core/subscription_parser.dart';
import 'core/subscription_nodes.dart';
import 'core/subscription_store.dart';
import 'core/subscription_profile.dart';
import 'core/tun_settings.dart';
import 'env.dart';
import 'i18n.dart';
import 'mobile_config.dart';
import 'theme.dart';

(Profile, List<(String, String)>) _parseSharedSubscription(String content) {
  final skipped = <(String, String)>[];
  final profile = SubscriptionParser.parseProfile(
    content,
    onSkipped: (name, reason) => skipped.add((name, reason)),
  );
  return (profile, skipped);
}

/// A user-added generic subscription (a Clash / sing-box / share-link URL from
/// outside the control panel). Its parsed node [outbounds] are cached locally so
/// the node list shows immediately on restart and a connect needs no re-fetch.
class ExternalSub {
  const ExternalSub({
    required this.name,
    required this.url,
    this.outbounds = const [],
    this.tlsOverrides = const {},
    this.profile,
    this.updatedAt,
  });

  factory ExternalSub.fromJson(Map<String, dynamic> json) => ExternalSub(
        tlsOverrides: {
          for (final entry in (json['tlsOverrides'] as Map? ?? {}).entries)
            entry.key as String: Map<String,String>.from(entry.value),
        },
        profile: json['profile'] is Map
            ? Map<String, dynamic>.from(json['profile'])
            : null,
        name: json['name'] as String? ?? '',
        url: json['url'] as String? ?? '',
        outbounds: json['profile'] is Profile
            ? profileNodes(json['profile'] as Profile)
            : (json['outbounds'] as List<dynamic>? ?? const [])
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(),
        updatedAt: json['updatedAt'] is String
            ? DateTime.tryParse(json['updatedAt'] as String)
            : null,
      );

  final String name;
  final String url;

  /// Parsed sing-box outbound objects (one per node).
  final List<Map<String, dynamic>> outbounds;
  final Map<String, dynamic>? profile;
  final TlsOverrides tlsOverrides;

  Profile effectiveProfile() {
    final result = jsonDecode(jsonEncode(profile ?? {'outbounds':outbounds})) as Profile;
    applyTlsOverrides(result, tlsOverrides);
    return result;
  }
  final DateTime? updatedAt;

  String get key => 'ext:$url';
  int get nodeCount => outbounds.length;

  ExternalSub copyWith({
    String? name,
    List<Map<String, dynamic>>? outbounds,
    Map<String, dynamic>? profile,
    TlsOverrides? tlsOverrides,
    DateTime? updatedAt,
  }) =>
      ExternalSub(
        name: name ?? this.name,
        url: url,
        outbounds: outbounds ?? this.outbounds,
        profile: profile ?? this.profile,
        tlsOverrides: tlsOverrides ?? this.tlsOverrides,
        updatedAt: updatedAt ?? this.updatedAt,
      );

  Map<String, dynamic> toJson() => {
        'name': name,
        'url': url,
        if (profile == null) 'outbounds': outbounds,
        if (tlsOverrides.isNotEmpty) 'tlsOverrides': tlsOverrides,
        if (profile != null) 'profile': profile,
        'updatedAt': updatedAt?.toIso8601String(),
      };
}

/// A proxy node for display and selection, unified across the airport plan
/// subscription (from the panel API) and user-added external subscriptions
/// (parsed from their content). [tag] is the sing-box outbound tag the selector
/// switches to; [id] is the stable key the UI selects by.
class NodeView {
  const NodeView({
    required this.id,
    required this.name,
    required this.tag,
    this.detail = '',
    this.type,
    this.region,
    this.host,
    this.port,
    this.online,
  });

  final String id;
  final String name;
  final String tag;

  /// One-line secondary text (region and protocol). Server addresses stay
  /// available for latency checks and are not shown.
  final String detail;
  final String? type;

  /// Region code for airport nodes (used for the card chip).
  final String? region;

  /// Server host/port, used for the latency (TCP) test.
  final String? host;
  final int? port;

  /// Online status for airport nodes; null when unknown (external nodes).
  final bool? online;

  /// A short 2-char code for the card chip: region for airport nodes, a
  /// protocol abbreviation for external ones.
  String get chipCode {
    final r = (region ?? '').trim();
    if (r.isNotEmpty) {
      return r.substring(0, r.length >= 2 ? 2 : 1).toUpperCase();
    }
    const abbr = {
      'shadowsocks': 'SS',
      'vmess': 'VM',
      'vless': 'VL',
      'trojan': 'TR',
      'hysteria2': 'HY',
      'hysteria': 'HY',
      'tuic': 'TU',
      'socks': 'S5',
      'http': 'HT',
      'wireguard': 'WG',
      'anytls': 'AT',
    };
    return abbr[type] ?? (type == null || type!.isEmpty ? '··' : type!.substring(0, 2).toUpperCase());
  }
}

/// Node list ordering on the nodes page.
enum NodeSort { def, latency }

/// The subscription the connect button will use, resolved from the current
/// selection (an airport plan subscription or a user-added external one).
typedef SubSource = ({String kind, String name, String url});

/// Central app state: session, subscriptions, nodes, connection and settings.
/// Mirrors the desktop client's `useApp` controller, trimmed to mobile.
///
/// High-frequency core streams (live speed, logs, active connections) are kept
/// in dedicated [ValueNotifier]s so only the widgets that show them rebuild,
/// while structural changes (phase, subscriptions, nodes) go through
/// [notifyListeners].
class AppState extends ChangeNotifier {
  AppState({SingBoxCore? core, MobileHttp? transport, SubscriptionStore? subscriptionStore})
      : _core = core ?? SingBoxCore(),
        _transport = transport ?? MobileHttp(),
        _subscriptionStore = subscriptionStore ?? SubscriptionStore();

  final SingBoxCore _core;
  final MobileHttp _transport;
  final SubscriptionStore _subscriptionStore;
  final DeviceBridge device = DeviceBridge();
  final AppUpdateClient updates = AppUpdateClient();
  bool _secureStoreReady = false;

  String _safeError(Object error) {
    if (error is MobileSecurityException) return t(error.key);
    if (error is MobileConfigException) return t(error.key, error.params);
    if (error is FormatException) return t('msg.requestFailed');
    if (error is SingBoxException) return error.message;
    return error.toString().replaceFirst('Exception: ', '').replaceFirst('Bad state: ', '');
  }

  // ---- session / settings ----
  String baseUrl = AppEnv.baseUrl;
  String email = '';
  String _access = '';
  bool localMode = false;

  // ---- theme ----
  /// Light / dark / follow-system. Watched by the MaterialApp so a change
  /// re-themes the whole app.
  final ValueNotifier<ThemeMode> themeMode = ValueNotifier(ThemeMode.system);

  Future<void> setThemeMode(ThemeMode mode) async {
    themeMode.value = mode;
    _applyBrightness();
    notifyListeners();
    _savePrefs();
  }

  /// Resolve [themeMode] against the platform brightness and apply it to the
  /// runtime palette synchronously, so pages that rebuild from [notifyListeners]
  /// read the correct colors without waiting for the MaterialApp builder.
  void _applyBrightness() {
    AppColors.dark = switch (themeMode.value) {
      ThemeMode.dark => true,
      ThemeMode.light => false,
      ThemeMode.system =>
        WidgetsBinding.instance.platformDispatcher.platformBrightness == Brightness.dark,
    };
  }

  static ThemeMode _themeFromTag(String? s) => switch (s) {
        'light' => ThemeMode.light,
        'dark' => ThemeMode.dark,
        _ => ThemeMode.system,
      };

  // ---- i18n ----
  AppLanguage language = AppLanguage.system;
  String _localeCode = 'zh';
  final ValueNotifier<Locale> appLocale = ValueNotifier(const Locale('zh'));

  /// Translate an English key for the active locale, with `{name}` params.
  String t(String key, [Map<String, String>? params]) =>
      translate(_localeCode, key, params);

  String _systemLocaleCode() {
    final code = WidgetsBinding.instance.platformDispatcher.locale.languageCode.toLowerCase();
    if (code.startsWith('zh')) return 'zh';
    const supported = {'en', 'ja', 'ko', 'de', 'fr', 'ru'};
    return supported.contains(code) ? code : 'en';
  }

  void _recomputeLocale() {
    _localeCode = language == AppLanguage.system ? _systemLocaleCode() : languageTag(language);
    appLocale.value = Locale(_localeCode);
  }

  Future<void> setLanguage(AppLanguage l) async {
    language = l;
    _recomputeLocale();
    notifyListeners();
    _savePrefs();
  }

  // ---- data ----
  List<Map<String, dynamic>> subscriptions = [];
  List<Map<String, dynamic>> nodes = [];
  List<ExternalSub> externalSubs = [];
  String selectedNodeId = '';
  String? _activeSubKey;
  String? get activeSubKey => _activeSubKey;
  set activeSubKey(String? key) {
    if (_activeSubKey == key) return;
    _activeSubKey = key;
    _clearProbeResults();
  }

  void _clearProbeResults() {
    // 同名节点可能已经换了服务器或凭据，忽略旧请求的迟到响应。
    if (testing) _cancelProbe = true;
    probeAllFailed = false;
    latencies.clear();
  }

  String? _tunnelSubscription;
  bool _tunnelNodesChanged = false;
  bool get probeNeedsReconnect => _core.isConnected &&
      (_tunnelNodesChanged || (_tunnelSubscription != null && _tunnelSubscription != currentSub()?.url));

  void _nodesUpdated(String url) {
    final active = currentSub()?.url;
    if (url == active) _clearProbeResults();
    // 刷新只更新缓存，libbox 中同名的出站仍指向连接时的节点。
    if (url == (_tunnelSubscription ?? active) && (_core.isConnected || _tunnelSubscription != null)) {
      _tunnelNodesChanged = true;
    }
  }

  /// Ordered node ids forming a proxy chain (entry → exit). A chain is active
  /// with two or more members: the exit (last) is the egress node and each hop
  /// dials through the previous one via sing-box `detour`.
  List<String> chain = [];

  /// Keys of external subscriptions currently being fetched/parsed (for UI).
  final Set<String> refreshingSubs = {};
  // 仅保留本次会话的刷新结果，不将错误内容写进订阅配置。
  final Map<String, String> refreshErrors = {};

  // ---- node ordering & latency test ----
  NodeSort nodeSort = NodeSort.def;

  /// Measured latency per node id, in milliseconds; a negative value means the
  /// last test timed out / failed.
  final Map<String, int> latencies = {};
  bool testing = false;
  bool probeAllFailed = false;
  int probeDone = 0;
  int probeTotal = 0;
  bool _cancelProbe = false;
  bool _disposed = false;

  // ---- connection ----
  Phase phase = Phase.idle;
  String message = '';
  bool coreReady = false;
  bool busy = false;

  // ---- routing mode (clash modes: Rule / Global / Direct) ----
  /// Modes reported by the running tunnel; empty when not connected.
  List<String> clashModes = [];

  /// The mode the current tunnel is in (capitalised, e.g. "Rule").
  String clashMode = '';

  /// The mode the user wants; applied when the tunnel comes up and remembered
  /// across sessions.
  String preferredMode = 'Rule';
  String tunStack = 'sing-tun';
  int tunMtu = defaultTunMtu;
  bool tunIpv6 = false;
  bool dnsHijack = true;
  bool recoverNetwork = true;
  bool bypassLan = true;
  PerAppMode perAppMode = PerAppMode.bypass;
  List<String> perAppPackages = const [];
  bool publicWifi = false;
  List<LocalRuleSet> ruleSets = const [];
  AppUpdateSettings updateSettings = const AppUpdateSettings();
  UpdateOffer? availableUpdate;

  /// Display order for the mode control.
  static const List<String> modeOrder = ['Rule', 'Global'];

  /// Localised label for a routing mode ('Rule' → 规则 / Rule).
  String modeLabel(String mode) => t('mode.${mode.toLowerCase()}');

  /// The mode shown in the UI: the live mode when connected, else the preferred.
  String get currentMode => connected && clashMode.isNotEmpty ? clashMode : preferredMode;

  // ---- live core streams ----
  final ValueNotifier<SingBoxConnectionStats?> stats = ValueNotifier(null);
  final ValueNotifier<List<SingBoxLogEntry>> logs = ValueNotifier(const []);
  final _subscriptionWarnings = <SingBoxLogEntry>[];
  List<SingBoxLogEntry> _coreLogs = const [];
  final _verified = Expando<bool>();

  void _updateLogs() {
    if (_subscriptionWarnings.isEmpty) {
      logs.value = _coreLogs;
      return;
    }
    logs.value = [..._coreLogs, ..._subscriptionWarnings]
      ..sort((a, b) => a.receivedAt.compareTo(b.receivedAt));
  }

  void _skippedNode(String name, String reason) {
    // 不记录原始链接、订阅内容或内核错误中的凭据。
    final label = name.contains('://') ? '…' : name.replaceAll(RegExp(r'[\r\n\t]'), ' ');
    if (_subscriptionWarnings.length >= 100) _subscriptionWarnings.removeAt(0);
    _subscriptionWarnings.add(SingBoxLogEntry(
      level: SingBoxLogLevel.warn,
      message: 'Skipped proxy "${label.length > 80 ? label.substring(0, 80) : label}": $reason',
      receivedAt: DateTime.now(),
    ));
  }

  Future<Profile> _checkSubscription(Profile profile, ExternalSub? sub) async {
    try {
      if (!coreReady || _verified[profile] == true) return profile;
      final checked = await checkSubscription(profile, _core.validateProfile, _skippedNode);
      if (sub != null && sub.tlsOverrides.isNotEmpty) {
        await _core.validateProfile(sub.copyWith(profile: checked).effectiveProfile());
      }
      _verified[checked] = true;
      return checked;
    } finally {
      _updateLogs();
    }
  }
  final ValueNotifier<List<SingBoxConnection>> connections = ValueNotifier(const []);

  /// Live tunnel uptime, ticked each second while connected.
  final ValueNotifier<Duration> uptime = ValueNotifier(Duration.zero);
  DateTime? _connectedSince;
  Timer? _uptimeTimer;

  final List<StreamSubscription<dynamic>> _subs = [];

  bool get loggedIn => _access.isNotEmpty;
  bool get connected => phase == Phase.connected;
  bool get connecting => phase == Phase.connecting || phase == Phase.preparing;

  Future<void> init() async {
    await _loadPrefs();
    // Without the account system, run straight as a local subscription client.
    if (!AppEnv.enableLogin) localMode = true;
    _applyBrightness();
    _recomputeLocale();
    if (message.isEmpty) {
      message = AppEnv.enableLogin ? t('msg.welcome') : t('msg.addSubToStart');
    }
    if (!kIsWeb) {
      await _initCore();
      await _refreshDueRuleSets();
      if (updateSettings.automatic) {
        unawaited(_checkForUpdate().catchError((_) => null));
      }
    }
  }

  Future<void> _initCore() async {
    try {
      await _core.initialize();
      _subs.add(_core.watchState().listen((state) {
        final previous = phase;
        phase = SingBoxCore.phaseOf(state.status);
        // 未连接时只测 TCP 端口，不能在隧道建立后继续显示成代理实测结果。
        if (previous != phase && (previous == Phase.connected || phase == Phase.connected)) {
          _clearProbeResults();
        } else if (testing && previous != phase) {
          _cancelProbe = true;
        }
        if (phase == Phase.connected) {
          _tunnelSubscription ??= currentSub()?.url;
          _connectedSince ??= DateTime.now();
          message = t('msg.vpnConnected');
        } else {
          _connectedSince = null;
          uptime.value = Duration.zero;
          // A failed start is often followed by another "connecting" from
          // the system's auto-reconnect. Keep the failure on screen until
          // the tunnel actually comes up or the user starts again.
          if (previous == Phase.failed &&
              phase == Phase.connecting &&
              !busy) {
            phase = Phase.failed;
          } else if ((phase == Phase.idle || phase == Phase.failed) &&
              state.error != null) {
            phase = Phase.failed;
            message = t('msg.vpnStopped', {'error': '${state.error}'});
          }
        }
        notifyListeners();
      }));
      _subs.add(_core.watchStats().listen((s) => stats.value = s));
      _subs.add(_core.watchLogBuffer(maxEntries: 500).listen((entries) {
        _coreLogs = entries;
        _updateLogs();
      }));
      _subs.add(_core.watchConnections().listen((c) => connections.value = c));
      _subs.add(_core.watchClashMode().listen((m) {
        clashModes = m.modes;
        if (m.current.isNotEmpty) clashMode = m.current;
        // Apply the user's preferred mode as soon as the tunnel exposes modes.
        if (connected &&
            clashModes.contains(preferredMode) &&
            clashMode != preferredMode) {
          _core.setClashMode(preferredMode).ignore();
        }
        notifyListeners();
      }));
      _uptimeTimer = Timer.periodic(const Duration(seconds: 1), (_) {
        if (_connectedSince != null) {
          uptime.value = DateTime.now().difference(_connectedSince!);
        }
      });
      coreReady = true;
      notifyListeners();
      unawaited(_core.applyRecover(recoverNetwork));
    } catch (e) {
      message = t('msg.initFailed', {'error': '$e'});
      notifyListeners();
    }
  }

  /// 局域网传输服务（懒加载：首次进入局域网页面时创建并启动）。
  LanService? lan;

  /// 确保局域网服务已创建并启动（接收端 + 组播发现）。接收文件默认存到应用目录。
  Future<LanService> ensureLan() async {
    final existing = lan;
    if (existing != null) return existing;
    final storage = await LanStorage.open();
    final docs = await getApplicationDocumentsDirectory();
    final dir = Directory('${docs.path}/ClashNova');
    if (!await dir.exists()) await dir.create(recursive: true);
    final svc = LanService(storage: storage, defaultSaveDir: dir.path);
    await svc.start();
    lan = svc;
    notifyListeners();
    return svc;
  }

  @override
  void dispose() {
    _disposed = true;
    lan?.dispose();
    _uptimeTimer?.cancel();
    for (final s in _subs) {
      s.cancel();
    }
    stats.dispose();
    logs.dispose();
    connections.dispose();
    uptime.dispose();
    appLocale.dispose();
    themeMode.dispose();
    super.dispose();
  }

  /// Switch routing mode (Rule / Global / Direct). Remembered for next connect
  /// and applied live when the tunnel is up.
  String _httpsOrEmpty(String? raw) => raw != null && raw.isNotEmpty && httpsUrl(raw) != null ? raw : '';

  Future<void> setTunStack(String value) async {
    if (!const {'sing-tun', 'mixed', 'system', 'gvisor'}.contains(value) || value == tunStack) return;
    tunStack = value;
    notifyListeners();
    await _savePrefs();
    await reconnect();
  }

  Future<void> setTunMtu(int value) async {
    if (value < minTunMtu || value > maxTunMtu || value == tunMtu) return;
    tunMtu = value;
    notifyListeners();
    await _savePrefs();
    await reconnect();
  }

  Future<void> setTunIpv6(bool value) async {
    if (value == tunIpv6) return;
    tunIpv6 = value;
    notifyListeners();
    await _savePrefs();
    await reconnect();
  }

  Future<void> setDnsHijack(bool value) async {
    if (value == dnsHijack) return;
    dnsHijack = value;
    notifyListeners();
    await _savePrefs();
    await reconnect();
  }

  Future<void> setBypassLan(bool value) async {
    if (value == bypassLan) return;
    bypassLan = value;
    notifyListeners();
    await _savePrefs();
    await reconnect();
  }

  Future<void> setRecoverNetwork(bool value) async {
    if (value == recoverNetwork) return;
    recoverNetwork = value;
    notifyListeners();
    await _savePrefs();
    await _core.applyRecover(value);
  }

  Future<void> setPerApp({PerAppMode? mode, List<String>? packages, bool? wifi}) async {
    if (mode != null) perAppMode = mode;
    if (packages != null) perAppPackages = packages;
    if (wifi != null) publicWifi = wifi;
    notifyListeners();
    await _savePrefs();
    await reconnect();
  }

  Future<void> setUpdateSettings(AppUpdateSettings next) async {
    if (next.endpoint.isNotEmpty && httpsUrl(next.endpoint) == null) {
      throw const MobileConfigException('settings.rulesBadUrl');
    }
    if (next.downloadBase.isNotEmpty && httpsUrl(next.downloadBase) == null) {
      throw const MobileConfigException('settings.rulesBadUrl');
    }
    updateSettings = next;
    notifyListeners();
    await _savePrefs();
  }

  Future<UpdateOffer?> checkForUpdate() => _checkForUpdate();

  Future<UpdateOffer?> _checkForUpdate() async {
    final abis = await device.abis();
    final offer = await updates.check(current: AppEnv.appVersion, abis: abis, settings: updateSettings);
    availableUpdate = offer;
    notifyListeners();
    return offer;
  }

  Future<Directory> _ruleDir() async {
    final root = _core.workingDirectory;
    if (root == null || root.isEmpty) throw const MobileConfigException('settings.rulesApplyFailed');
    final dir = Directory('$root/rule-sets');
    if (!dir.existsSync()) await dir.create(recursive: true);
    return dir;
  }

  Future<List<int>> fetchRuleSet(Uri uri, {required bool viaProxy}) =>
      _fetch(uri, viaProxy: viaProxy, maxBytes: maxSrsRuleSetBytes);

  Future<List<int>> _fetch(Uri uri, {required bool viaProxy, required int maxBytes}) async {
    final bound = viaProxy ? false : await device.bindDirect(true);
    if (!viaProxy && !bound) {
      throw const MobileConfigException('settings.updateFailed', {'error': 'network'});
    }
    try {
      return await updates.fetchBytes(uri, maxBytes: maxBytes);
    } finally {
      if (bound) await device.bindDirect(false);
    }
  }

  Future<void> addRuleSet({
    required String name,
    required String tag,
    required String fileLabel,
    required List<int> bytes,
    required String source,
    required bool remote,
    required int intervalHours,
    required bool viaProxy,
    required String action,
    String? replaceId,
  }) async {
    final dir = await _ruleDir();
    final staged = storeRuleSetFile(
      dir: dir,
      existing: ruleSets,
      name: name,
      tag: tag,
      fileLabel: fileLabel,
      bytes: bytes,
      source: source,
      remote: remote,
      intervalHours: intervalHours,
      viaProxy: viaProxy,
      action: action,
      replaceId: replaceId,
    );
    try {
      await _core.acceptRuleSet(staged, dir.path);
    } catch (error) {
      discardRuleSetFile(dir, staged.fileName);
      if (error is MobileConfigException || error is MobileSecurityException) rethrow;
      throw const MobileConfigException('settings.rulesApplyFailed');
    }
    final saved = commitRuleSetFile(dir, staged);
    ruleSets = [for (final current in ruleSets) if (current.id != saved.id) current, saved];
    notifyListeners();
    await _savePrefs();
    await reconnect();
  }

  Future<void> setRuleSetEnabled(String id, bool enabled) async {
    ruleSets = [
      for (final set in ruleSets) if (set.id == id) set.copyWith(enabled: enabled) else set,
    ];
    notifyListeners();
    await _savePrefs();
    await reconnect();
  }

  Future<void> removeRuleSet(String id) async {
    final dir = await _ruleDir();
    final current = ruleSets.where((set) => set.id == id).firstOrNull;
    if (current != null) discardRuleSetFile(dir, current.fileName);
    ruleSets = [for (final set in ruleSets) if (set.id != id) set];
    notifyListeners();
    await _savePrefs();
    await reconnect();
  }

  Future<void> refreshRuleSet(String id) async {
    final current = ruleSets.where((set) => set.id == id).firstOrNull;
    if (current == null || !current.remote) return;
    final uri = httpsUrl(current.source);
    if (uri == null) throw const MobileConfigException('settings.rulesBadUrl');
    final label = uri.pathSegments.isEmpty ? 'rules.srs' : uri.pathSegments.last;
    final bytes = await _fetch(uri, viaProxy: current.viaProxy, maxBytes: maxSrsRuleSetBytes);
    await addRuleSet(
      name: current.name,
      tag: current.tag,
      fileLabel: label,
      bytes: bytes,
      source: current.source,
      remote: true,
      intervalHours: current.intervalHours,
      viaProxy: current.viaProxy,
      action: current.action,
      replaceId: current.id,
    );
  }

  Future<void> _refreshDueRuleSets() async {
    final due = ruleSets.where((set) => ruleSetDue(set, DateTime.now())).map((set) => set.id).toList();
    for (final id in due) {
      try {
        await refreshRuleSet(id);
      } catch (_) {
        // Keep the previous file when a refresh fails.
      }
    }
  }

  Future<void> setMode(String mode) async {
    preferredMode = mode;
    notifyListeners();
    _savePrefs();
    if (connected && clashModes.contains(mode)) {
      try {
        await _core.setClashMode(mode);
      } catch (_) {
        // mode not available on this config; keep the preference.
      }
    }
  }

  // ---- persistence ----
  Future<void> _loadPrefs() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      baseUrl = prefs.getString('baseUrl') ?? baseUrl;
      preferredMode = prefs.getString('preferredMode') ?? preferredMode;
      language = languageFromTag(prefs.getString('language'));
      themeMode.value = _themeFromTag(prefs.getString('themeMode'));
      final storedStack = prefs.getString('tunStack');
      if (const {'sing-tun', 'mixed', 'system', 'gvisor'}.contains(storedStack)) {
        tunStack = storedStack!;
      }
      final storedMtu = prefs.getInt('tunMtu');
      if (storedMtu != null && storedMtu >= minTunMtu && storedMtu <= maxTunMtu) {
        tunMtu = storedMtu;
      }
      tunIpv6 = prefs.getBool('tunIpv6') ?? tunIpv6;
      dnsHijack = prefs.getBool('dnsHijack') ?? dnsHijack;
      recoverNetwork = prefs.getBool('recoverNetwork') ?? recoverNetwork;
      bypassLan = prefs.getBool('bypassLan') ?? bypassLan;
      perAppMode = perAppModeFromName(prefs.getString('perAppMode'));
      perAppPackages = prefs.getStringList('perAppPackages') ?? const [];
      publicWifi = prefs.getBool('publicWifi') ?? false;
      updateSettings = AppUpdateSettings(
        automatic: prefs.getBool('updateAutomatic') ?? true,
        viaProxy: prefs.getBool('updateViaProxy') ?? false,
        endpoint: _httpsOrEmpty(prefs.getString('updateEndpoint')),
        downloadBase: _httpsOrEmpty(prefs.getString('updateDownloadBase')),
      );
      try {
        ruleSets = parseLocalRuleSets(prefs.getString('ruleSets'));
      } catch (_) {
        ruleSets = const [];
      }
      final private = await _subscriptionStore.load(prefs);
      selectedNodeId = private['selectedNodeId'] as String? ?? '';
      chain = (private['chain'] as List<dynamic>? ?? []).cast<String>();
      activeSubKey = private['activeSubKey'] as String?;
      final raw = (private['externalSubs'] as List<dynamic>? ?? []).cast<String>();
      externalSubs = raw
          .map((s) => ExternalSub.fromJson(jsonDecode(s) as Map<String, dynamic>))
          .toList();
      _secureStoreReady = true;
    } catch (_) {
      // Preserve inaccessible/corrupt data and prevent later default writes.
      message = t('msg.storageFailed');
    }
  }

  Future<void> _saveSubscriptions(List<ExternalSub> subs) async {
    if (!_secureStoreReady) throw StateError(t('msg.storageFailed'));
    await _subscriptionStore.save({
      'selectedNodeId': selectedNodeId,
      'chain': [...chain],
      'activeSubKey': activeSubKey,
      'externalSubs': subs.map((e) => jsonEncode(e.toJson())).toList(),
    });
  }

  Future<void> _savePrefs() async {
    try {
      await _saveSubscriptions(externalSubs);
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString('baseUrl', baseUrl);
      await prefs.setString('preferredMode', preferredMode);
      await prefs.setString('language', languageTag(language));
      await prefs.setString('themeMode', themeMode.value.name);
      await prefs.setString('tunStack', tunStack);
      await prefs.setInt('tunMtu', tunMtu);
      await prefs.setBool('tunIpv6', tunIpv6);
      await prefs.setBool('dnsHijack', dnsHijack);
      await prefs.setBool('recoverNetwork', recoverNetwork);
      await prefs.setBool('bypassLan', bypassLan);
      await prefs.setString('perAppMode', perAppMode == PerAppMode.include ? 'include' : 'bypass');
      await prefs.setStringList('perAppPackages', perAppPackages);
      await prefs.setBool('publicWifi', publicWifi);
      await prefs.setBool('updateAutomatic', updateSettings.automatic);
      await prefs.setBool('updateViaProxy', updateSettings.viaProxy);
      await prefs.setString('updateEndpoint', updateSettings.endpoint);
      await prefs.setString('updateDownloadBase', updateSettings.downloadBase);
      await prefs.setString('ruleSets', jsonEncode(ruleSets.map((set) => set.toJson()).toList()));
    } catch (_) {
      message = t('msg.storageFailed');
    }
  }

  // ---- REST ----
  Future<Map<String, dynamic>> _api(String path, {String method = 'GET', Object? body}) async {
    final headers = <String, String>{'content-type': 'application/json'};
    if (_access.isNotEmpty) headers['authorization'] = 'Bearer $_access';
    final uri = Uri.parse('$baseUrl$path');
    final response = await _transport.request(uri, method: method,
        headers: headers, body: method == 'POST' ? jsonEncode(body) : null);
    final decoded = jsonDecode(response.body) as Map<String, dynamic>;
    if (response.statusCode >= 400) {
      throw Exception(decoded['message'] as String? ?? t('msg.requestFailed'));
    }
    return decoded;
  }

  // ---- auth ----
  Future<void> login(String base, String mail, String password) async {
    try {
      final uri = MobileHttp.validateUri(Uri.parse(base.trim()));
      if (uri.hasQuery) {
        throw const MobileSecurityException('msg.httpsRequired');
      }
      // Never send the previous account's bearer token to a new login host.
      _access = '';
      subscriptions = [];
      nodes = [];
      baseUrl = base.trim().replaceFirst(RegExp(r'/+$'), '');
      email = mail.trim();
      final body = await _api('/api/v1/app/auth/login', method: 'POST', body: {
        'email': email,
        'password': password,
      });
      final data = body['data'] as Map<String, dynamic>;
      final tokens = data['tokens'] as Map<String, dynamic>;
      _access = tokens['accessToken'] as String;
      await _savePrefs();
      await refresh();
      message = t('msg.signedIn');
      notifyListeners();
    } catch (e) {
      message = _safeError(e);
      notifyListeners();
    }
  }

  void enterLocal(String base) {
    baseUrl = base.trim();
    localMode = true;
    message = externalSubs.isEmpty ? t('msg.localEmpty') : t('msg.localMode');
    _savePrefs();
    notifyListeners();
  }

  Future<bool> logout() async {
    if (busy) return false;
    _set(() => busy = true);
    try {
      // Do not display an idle/signed-out state while the old account's VPN
      // is still connected. A failed stop keeps the real status visible.
      if (coreReady && (connected || connecting || _core.isConnected)) {
        await _core.disconnect();
      }
      _access = '';
      localMode = false;
      subscriptions = [];
      nodes = [];
      selectedNodeId = '';
      phase = Phase.idle;
      message = t('msg.signedOut');
      return true;
    } catch (e) {
      message = t('msg.disconnectFailed', {'error': _safeError(e)});
      return false;
    } finally {
      _set(() => busy = false);
    }
  }

  // ---- data ----
  Future<void> refresh() async {
    if (!loggedIn) {
      notifyListeners();
      return;
    }
    final subs = await _api('/api/v1/app/subscriptions');
    final nodeBody = await _api('/api/v1/app/nodes');
    subscriptions = (subs['data'] as List<dynamic>? ?? []).cast<Map<String, dynamic>>();
    nodes = (nodeBody['data'] as List<dynamic>? ?? []).cast<Map<String, dynamic>>();
    final online = nodes.where((n) => n['agentOnline'] == true).toList();
    _validateSelection();
    message = subscriptions.isEmpty
        ? t('msg.noSubs')
        : t('msg.loadedSubs', {'n': '${subscriptions.length}'});
    if (online.isEmpty && nodes.isNotEmpty) message = t('msg.nodesOffline');
    notifyListeners();
  }

  /// Refresh whatever the connect button would use right now: the airport data
  /// when logged in, plus the active external subscription.
  Future<void> refreshActive() async {
    if (loggedIn) await refresh();
    final sub = currentSub();
    if (sub != null && sub.kind == 'external') {
      final e = externalSubs.where((x) => x.url == sub.url).firstOrNull;
      if (e != null) await refreshExternalSub(e.key);
    }
  }

  // ---- node selection ----
  /// The nodes of the currently active subscription, unified for the node list
  /// and for connect. Airport nodes come from the panel API (with the
  /// `node-<id8>` tag convention and online status); external nodes come from
  /// the subscription's parsed outbounds.
  List<NodeView> get activeNodes {
    final sub = currentSub();
    if (sub != null && sub.kind == 'external') {
      final e = externalSubs.where((x) => x.url == sub.url).firstOrNull;
      final outs = e?.outbounds ?? const <Map<String, dynamic>>[];
      return [
        for (final o in outs)
          NodeView(
            id: (o['tag'] ?? '').toString(),
            name: (o['tag'] ?? '').toString(),
            tag: (o['tag'] ?? '').toString(),
            type: o['type']?.toString(),
            host: (o['server'] ?? '').toString().isEmpty ? null : o['server'].toString(),
            port: _asInt(o['server_port']),
            detail: [
              if ((o['type'] ?? '').toString().isNotEmpty) o['type'].toString(),
            ].join(' · '),
          ),
      ];
    }
    return [
      for (final n in nodes)
        NodeView(
          id: (n['id'] ?? '').toString(),
          name: (n['name'] ?? '').toString(),
          tag: _airportTag((n['id'] ?? '').toString()),
          online: n['agentOnline'] == true,
          type: (n['protocol'] ?? '').toString().isEmpty ? null : n['protocol'].toString(),
          region: (n['region'] ?? '').toString().isEmpty ? null : n['region'].toString(),
          host: (n['host'] ?? '').toString().isEmpty ? null : n['host'].toString(),
          port: _asInt(n['port']),
          detail: [
            if ((n['region'] ?? '').toString().isNotEmpty) n['region'].toString(),
            if ((n['protocol'] ?? '').toString().isNotEmpty) n['protocol'].toString(),
          ].join(' · '),
        ),
    ];
  }

  static String _airportTag(String id) {
    final hex = id.replaceAll('-', '');
    return 'node-${hex.length >= 8 ? hex.substring(0, 8) : hex}';
  }

  /// The outbound tag for the selected node; null when "auto" (let the plugin's
  /// urltest group pick the fastest).
  String? get selectedTag {
    if (selectedNodeId.isEmpty) return null;
    return activeNodes.where((n) => n.id == selectedNodeId).firstOrNull?.tag;
  }

  // ---- proxy chain (链式代理) ----
  /// A chain needs at least two hops to mean anything.
  bool get chainActive => chain.length >= 2;

  /// The chain resolved to outbound tags, entry → exit. Null when the chain is
  /// inactive or any hop is no longer in the active node list.
  List<String>? get chainTags {
    if (!chainActive) return null;
    final byId = {for (final n in activeNodes) n.id: n.tag};
    final tags = <String>[];
    for (final id in chain) {
      final tag = byId[id];
      if (tag == null) return null;
      tags.add(tag);
    }
    return tags;
  }

  /// Display names of the chain members, entry → exit (for summaries).
  List<String> get chainNames {
    final byId = {for (final n in activeNodes) n.id: n};
    return [for (final id in chain) (byId[id]?.name ?? id)];
  }

  /// A compact entry → exit summary of the active chain, e.g. "A → B".
  String get chainSummary => chainNames.join(' → ');

  /// Replace the chain (ordered entry → exit) and persist. Reconnects when live
  /// so the new `detour` wiring takes effect (it is baked in at connect time).
  Future<void> setChain(List<String> ids) async {
    chain = [...ids];
    notifyListeners();
    _savePrefs();
    if (connected || connecting) await reconnect();
  }

  /// Rewrite [outbounds] in place so the active chain dials entry → … → exit via
  /// sing-box `detour`, returning the exit tag to select. Returns null and
  /// leaves [outbounds] untouched when no valid chain applies. Hop maps are
  /// copied before mutation so cached external outbounds are never polluted.
  String? _applyChain(List<Map<String, dynamic>> outbounds) {
    final tags = chainTags;
    if (tags == null) return null;
    final present = {for (final o in outbounds) (o['tag'] ?? '').toString()};
    if (!tags.every(present.contains)) return null;
    for (var i = 1; i < tags.length; i++) {
      final idx = outbounds.indexWhere((o) => (o['tag'] ?? '').toString() == tags[i]);
      if (idx < 0) return null;
      outbounds[idx] = {...outbounds[idx], 'detour': tags[i - 1]};
    }
    return tags.last;
  }

  /// Label for the current node on the connect card.
  String get currentNodeLabel {
    final n = currentNode;
    return (n != null && n.name.isNotEmpty) ? n.name : t('home.autoSelect');
  }

  /// The selected node in the active list, or null when "auto".
  NodeView? get currentNode {
    if (selectedNodeId.isEmpty) return null;
    return activeNodes.where((x) => x.id == selectedNodeId).firstOrNull;
  }

  /// Drop the selection and any chain members no longer present in the active
  /// node list.
  void _validateSelection() {
    final ids = activeNodes.map((n) => n.id).toSet();
    if (selectedNodeId.isNotEmpty && !ids.contains(selectedNodeId)) {
      selectedNodeId = '';
    }
    if (chain.isNotEmpty) {
      final pruned = chain.where(ids.contains).toList();
      if (pruned.length != chain.length) chain = pruned;
    }
  }

  ExternalSub? get tlsSubscription {
    final sub = currentSub();
    if (sub?.kind != 'external') return null;
    return externalSubs.where((s) => s.url == sub!.url).firstOrNull;
  }

  Future<String?> saveNodeTls(ExternalSub sub, String tag, TlsOptions options) async {
    if (busy || testing || sub != tlsSubscription || refreshingSubs.contains(sub.key) ||
        !sub.outbounds.any((o) => o['tag'] == tag && canEditTls(o))) {
      return t('msg.requestFailed');
    }
    _set(() => busy = true);
    try {
      final overrides = {...sub.tlsOverrides, tag: options};
      if (options.isEmpty) overrides.remove(tag);
      final updated = sub.copyWith(tlsOverrides: overrides);
      final config = updated.effectiveProfile();
      if (coreReady) await _core.validateProfile(config);
      if (sub != tlsSubscription) return t('msg.requestFailed');
      final next = [...externalSubs]..[externalSubs.indexOf(sub)] = updated;
      await _saveSubscriptions(next);
      externalSubs = next;
      if (!mapEquals(sub.tlsOverrides[tag], overrides[tag])) _nodesUpdated(sub.url);
      return null;
    } catch (e) {
      return _safeError(e);
    } finally {
      _set(() => busy = false);
    }
  }

  Future<void> selectNode(String id) async {
    final previous = selectedNodeId;
    selectedNodeId = id;
    notifyListeners();
    if (connected) {
      final tag = selectedTag;
      if (tag != null) {
        try {
          await _core.select(tag);
        } catch (e) {
          selectedNodeId = previous;
          _set(() => message = _safeError(e));
        }
      } else {
        await reconnect();
      }
    }
    await _savePrefs();
  }

  /// The active node list, ordered per [nodeSort]. Untested / failed nodes sink
  /// to the bottom when sorting by latency (mirrors the desktop node-order).
  List<NodeView> get sortedActiveNodes {
    final list = activeNodes;
    if (nodeSort != NodeSort.latency) return list;
    final copy = [...list];
    copy.sort((a, b) {
      final x = latencies[a.id];
      final y = latencies[b.id];
      final xv = (x == null || x < 0) ? null : x;
      final yv = (y == null || y < 0) ? null : y;
      if (xv == null) return yv == null ? 0 : 1;
      if (yv == null) return -1;
      return xv - yv;
    });
    return copy;
  }

  void setNodeSort(NodeSort sort) {
    nodeSort = sort;
    notifyListeners();
  }

  /// Measure latency for the active nodes.
  ///
  /// While the tunnel is up, each node is tested by a request through that
  /// node, which is the only measurement Hysteria2 and TUIC can answer.
  /// While it is down, TCP protocols get a direct handshake; UDP protocols
  /// are left untested because nothing is listening on TCP.
  Future<void> testLatencies() async {
    if (testing) {
      _cancelProbe = true;
      return;
    }
    if (probeNeedsReconnect) {
      _set(() => message = t('msg.probeReconnect'));
      return;
    }
    final list = activeNodes
        .where((n) => n.online != false && (n.host ?? '').isNotEmpty && n.port != null)
        .toList();
    if (list.isEmpty) {
      _set(() => message = t('msg.noTestable'));
      return;
    }
    _cancelProbe = false;
    final byId = {for (final n in list) n.id: n};
    final plan = planLatency(
      list.map((n) => LatencyTarget(id: n.id, tag: n.tag, type: n.type, testable: true)),
      connected: _core.isConnected,
    );
    final subscription = activeSubKey;
    bool cancelled() => _disposed || _cancelProbe || subscription != activeSubKey ||
        plan.throughTunnel != _core.isConnected;
    _set(() {
      testing = true;
      probeAllFailed = false;
      probeDone = 0;
      probeTotal = plan.measure.length;
      for (final node in plan.skippedUdp) {
        latencies.remove(node.id);
      }
    });
    Timer? refresh;
    var succeeded = 0;
    try {
      await runLatencyTests(
        plan.measure,
        cancelled: cancelled,
        measure: (target) {
          if (plan.throughTunnel) return _core.measureNodeDelay(target.tag);
          final node = byId[target.id]!;
          return _tcpPing(node.host!, node.port!);
        },
        onResult: (target, ms) {
          latencies[target.id] = ms;
          if (ms >= 0) succeeded++;
          probeDone++;
          // 合并同一批完成的节点，避免频繁重排整个列表。
          refresh ??= Timer(const Duration(milliseconds: 100), () {
            refresh = null;
            if (!_disposed) notifyListeners();
          });
        },
      );
      if (!cancelled()) {
        probeAllFailed = plan.throughTunnel && probeTotal > 1 && succeeded == 0;
        message = probeAllFailed
            ? t('msg.allFailed', {'total': '$probeTotal'})
            : plan.skippedUdp.isNotEmpty ? t('msg.udpTestNeedsConnection') : t('msg.testDone');
      }
    } catch (error) {
      if (!cancelled()) message = t('msg.testFailed', {'error': '$error'});
    } finally {
      refresh?.cancel();
      testing = false;
      _cancelProbe = false;
      if (!_disposed) notifyListeners();
    }
  }

  Future<int> _tcpPing(
    String host,
    int port, {
    Duration timeout = const Duration(milliseconds: 2500),
  }) async {
    final sw = Stopwatch()..start();
    Socket? socket;
    try {
      socket = await Socket.connect(host, port, timeout: timeout);
      sw.stop();
      return sw.elapsedMilliseconds;
    } on TimeoutException {
      return latencyTimeout;
    } on SocketException catch (error) {
      // Dart 的连接超时在部分平台通过 SocketException 返回。
      return error.message.toLowerCase().contains('timed out') ? latencyTimeout : latencyFailed;
    } finally {
      socket?.destroy();
    }
  }

  static int? _asInt(Object? v) {
    if (v is int) return v;
    if (v is num) return v.toInt();
    return int.tryParse(v?.toString() ?? '');
  }

  // ---- external subscriptions ----
  Future<void> addExternalSub(String name, String url) async {
    final trimmed = url.trim();
    if (trimmed.isEmpty) return;
    try {
      MobileHttp.validateUri(resolveSubscriptionURL(trimmed, baseUrl));
    } catch (e) {
      _set(() => message = _safeError(e));
      return;
    }
    final existing = externalSubs.where((e) => e.url == trimmed).firstOrNull;
    final sub = (existing ?? ExternalSub(name: trimmed, url: trimmed))
        .copyWith(name: name.trim().isEmpty ? trimmed : name.trim());
    externalSubs = [...externalSubs.where((e) => e.url != trimmed), sub];
    activeSubKey = sub.key;
    selectedNodeId = ''; // new subscription defaults to auto
    await _savePrefs();
    notifyListeners();
    // Mainstream flow: fetch + parse immediately so the node list is populated.
    await refreshExternalSub(sub.key);
  }

  Future<Map<String, dynamic>> _loadSubscriptionProfile(String content) =>
      SubscriptionParser.loadProfile(content, (url, headers) async {
        final response = await _transport.request(
          Uri.parse(url),
          subscription: true,
          headers: headers,
        );
        if (response.statusCode != 200) {
          throw StateError(
            t('msg.downloadFailed', {'code': '${response.statusCode}'}),
          );
        }
        return response.body;
      }, onSkipped: _skippedNode);

  /// Fetch an external subscription and parse it into nodes.
  Future<void> refreshExternalSub(String key) async {
    final idx = externalSubs.indexWhere((e) => e.key == key);
    if (idx < 0 || refreshingSubs.contains(key)) return;
    final sub = externalSubs[idx];
    refreshingSubs.add(key);
    refreshErrors.remove(key);
    _set(() => message = t('msg.refreshingSub', {'name': sub.name}));
    try {
      final uri = resolveSubscriptionURL(sub.url, baseUrl);
      final resp = await _transport.request(uri, subscription: true);
      if (resp.statusCode != 200) {
        throw StateError(t('msg.downloadFailed', {'code': '${resp.statusCode}'}));
      }
      final profile = await _checkSubscription(await _loadSubscriptionProfile(resp.body), sub);
      final outs = profileNodes(profile);
      if (outs.isEmpty) throw StateError(t('msg.noNodesInSub'));
      // Re-locate by key: the list may have changed during the await.
      final at = externalSubs.indexWhere((e) => e.key == key);
      if (at >= 0) {
        if (jsonEncode(externalSubs[at].outbounds) != jsonEncode(outs)) _nodesUpdated(sub.url);
        final updated = externalSubs[at].copyWith(
          outbounds: outs,
          profile: profile,
          updatedAt: DateTime.now(),
        );
        externalSubs = [...externalSubs]..[at] = updated;
      }
      _validateSelection();
      await _savePrefs();
      _set(() => message = outs.isEmpty
          ? t('msg.parseEmpty', {'name': sub.name})
          : t('msg.subUpdated', {'name': sub.name, 'n': '${outs.length}'}));
    } catch (e) {
      final failure = t('msg.refreshFailed', {'error': _safeError(e)});
      if (externalSubs.any((item) => item.key == key)) refreshErrors[key] = failure;
      _set(() => message = failure);
    } finally {
      refreshingSubs.remove(key);
      notifyListeners();
    }
  }

  Future<void> removeExternalSub(ExternalSub sub) async {
    refreshErrors.remove(sub.key);
    externalSubs = externalSubs.where((e) => e.url != sub.url).toList();
    if (activeSubKey == sub.key) activeSubKey = null;
    _validateSelection();
    await _savePrefs();
    notifyListeners();
  }

  void setActiveSub(String key) {
    activeSubKey = key;
    _validateSelection();
    _savePrefs();
    notifyListeners();
  }

  // ---- LAN 跨端同步 ----
  /// 采集本机「自建订阅 + 当前选择」为统一 payload（跨端 schema，详见桌面实现）。
  /// content 用 sing-box JSON（outbounds），对端各自解析回自己的形态。
  String buildSyncPayload() {
    final active = externalSubs.where((e) => e.key == activeSubKey).firstOrNull;
    return jsonEncode({
      'v': 1,
      'subs': [
        for (final e in externalSubs)
          {
            'name': e.name,
            'url': e.url,
            'content': jsonEncode(e.profile ?? {'outbounds': e.outbounds}),
          },
      ],
      'sel': {
        'activeUrl': active?.url,
        'activeName': active?.name,
        'node': selectedNodeId.isEmpty ? null : selectedNodeId,
        'chain': [...chain],
      },
    });
  }

  /// 应用收到的配置 payload：按 url 合并自建订阅（content→outbounds，不重新下载），
  /// 再激活对应订阅并 best-effort 应用选中节点/链。返回合并的订阅条数。
  Future<int> applySyncedConfig(String payload) async {
    final data = jsonDecode(payload) as Map<String, dynamic>;
    if (data['v'] != 1 || data['subs'] is! List) {
      throw const FormatException('lan.syncBadPayload');
    }
    final byUrl = {for (final e in externalSubs) e.url: e};
    var count = 0;
    for (final raw in (data['subs'] as List).whereType<Map>()) {
      final s = Map<String, dynamic>.from(raw);
      final url = (s['url'] as String?) ?? '';
      final content = (s['content'] as String?) ?? '';
      if (content.isEmpty) continue;
      final name = (s['name'] as String?)?.trim().isNotEmpty == true
          ? (s['name'] as String).trim()
          : (url.isEmpty ? 'sub' : url);
      Map<String, dynamic> profile;
      List<Map<String, dynamic>> outs;
      try {
        final parsed = await compute(_parseSharedSubscription, content);
        for (final (name, reason) in parsed.$2) {
          _skippedNode(name, reason);
        }
        profile = await _checkSubscription(parsed.$1, byUrl[url]);
        outs = profileNodes(profile);
      } catch (_) {
        continue; // 跳过无法解析的订阅
      }
      refreshErrors.remove('ext:$url');
      if (jsonEncode(byUrl[url]?.outbounds) != jsonEncode(outs)) _nodesUpdated(url);
      byUrl[url] =
          ExternalSub(name: name, url: url, outbounds: outs,
        profile: profile, tlsOverrides: byUrl[url]?.tlsOverrides ?? const {}, updatedAt: DateTime.now());
      count++;
    }
    externalSubs = byUrl.values.toList();

    // 应用选择：激活对应订阅，再按 payload 覆盖选中节点/链（节点 id=outbound tag，
    // 同端可靠；跨端若 tag 体系不同则忽略，不影响订阅已同步）。
    final sel = (data['sel'] as Map?)?.cast<String, dynamic>() ?? const {};
    final activeUrl = sel['activeUrl'] as String?;
    final activeName = sel['activeName'] as String?;
    ExternalSub? active;
    if (activeUrl != null && activeUrl.isNotEmpty) {
      active = externalSubs.where((e) => e.url == activeUrl).firstOrNull;
    }
    active ??= (activeName != null && activeName.isNotEmpty)
        ? externalSubs.where((e) => e.name == activeName).firstOrNull
        : null;
    if (active != null) {
      activeSubKey = active.key;
      final tags = {for (final o in active.outbounds) (o['tag'] ?? '').toString()};
      final node = sel['node'] as String?;
      selectedNodeId = (node != null && tags.contains(node)) ? node : '';
      final chainIn = (sel['chain'] as List<dynamic>? ?? const []).cast<String>();
      chain = chainIn.where(tags.contains).toList();
    }
    _validateSelection();
    await _savePrefs();
    notifyListeners();
    return count;
  }

  /// Resolve which subscription the connect button uses right now.
  SubSource? currentSub() {
    bool hasUrl(Map<String, dynamic> s) =>
        s['subscriptionUrl'] is String && (s['subscriptionUrl'] as String).isNotEmpty;

    if (activeSubKey != null && activeSubKey!.startsWith('ext:')) {
      final e = externalSubs.where((x) => x.key == activeSubKey).firstOrNull;
      if (e != null) return (kind: 'external', name: e.name, url: e.url);
    }
    if (activeSubKey != null && activeSubKey!.startsWith('airport:')) {
      final a = subscriptions
          .where((s) => 'airport:${s['id']}' == activeSubKey && hasUrl(s))
          .firstOrNull;
      if (a != null) {
        return (kind: 'airport', name: a['planName'] as String? ?? '', url: a['subscriptionUrl'] as String);
      }
    }
    final active = subscriptions.where((s) => s['status'] == 'active' && hasUrl(s)).firstOrNull;
    if (active != null) {
      return (kind: 'airport', name: active['planName'] as String? ?? '', url: active['subscriptionUrl'] as String);
    }
    if (externalSubs.isNotEmpty) {
      final e = externalSubs.first;
      return (kind: 'external', name: e.name, url: e.url);
    }
    return null;
  }

  // ---- connect / disconnect ----
  Future<void> toggleConnect() async {
    if (busy) return;
    if (connected || connecting) {
      await _disconnect();
      return;
    }
    await _startConnect();
  }

  Future<void> _disconnect() async {
    _set(() => busy = true);
    try {
      await _core.disconnect();
      _tunnelSubscription = null;
      _tunnelNodesChanged = false;
      _set(() => message = t('msg.disconnected'));
    } catch (e) {
      _set(() {
        phase = Phase.failed;
        message = t('msg.disconnectFailed', {'error': '$e'});
      });
    } finally {
      _set(() => busy = false);
    }
  }

  /// Tear down and re-establish the tunnel so a changed config (e.g. a new
  /// proxy chain) takes effect. The chain's `detour` wiring is baked in at
  /// connect time, so a live selector switch is not enough.
  Future<void> reconnect() async {
    if (!(connected || connecting)) return;
    await _disconnect();
    await Future<void>.delayed(const Duration(milliseconds: 400));
    await _startConnect();
  }

  Future<void> _startConnect() async {
    if (phase != Phase.idle && phase != Phase.failed) return;
    if (!coreReady || kIsWeb) {
      _set(() {
        phase = Phase.failed;
        message = t('msg.coreNotReady');
      });
      return;
    }
    final sub = currentSub();
    if (sub == null) {
      _set(() => message = t('msg.addSubFirst'));
      return;
    }
    _set(() {
      busy = true;
      phase = Phase.preparing;
      message = t('msg.preparing', {'name': sub.name});
    });
    try {
      final profile = await _resolveProfile(sub);
      final outbounds = profileNodes(profile);
      if (outbounds.isEmpty) {
        // Guard: never bring up the tunnel with no usable node — that just
        // leaves the device with no internet.
        throw StateError(t('msg.noNodesGuard'));
      }
      _tunnelSubscription = sub.url;
      _tunnelNodesChanged = false;
      // When a chain is active, wire the hops with `detour` and egress through
      // the chain's exit; otherwise fall back to the single selected node.
      final exitTag = _applyChain(outbounds);
      _set(() => message = t('msg.requestingVpn'));
      final overrides = {for (final o in outbounds) o['tag']: o};
      profile['outbounds'] = [
        for (final o in profile['outbounds'] as List) overrides[o['tag']] ?? o,
      ];
      final selection = PerAppSelection(
        mode: perAppMode,
        packages: perAppPackages,
        publicWifi: publicWifi,
        defaultBrowser: publicWifi ? await device.defaultBrowser() : null,
        portalApps: await device.captivePortalApps(),
      );
      final rules = applyLanBypass(
        composePerApp(await _core.routingRules(), selection),
        enabled: bypassLan,
      );
      final ruleDir = _core.workingDirectory;
      await _core.connectProfile(
        profile,
        selectedTag: exitTag ?? selectedTag,
        tunStack: SingBoxTunStack.fromValue(tunStack),
        mtu: tunMtu,
        ipv6: tunIpv6,
        dnsHijack: dnsHijack,
        rules: rules,
        ruleSets: ruleSets,
        ruleSetRoot: ruleDir == null || ruleDir.isEmpty ? null : '$ruleDir/rule-sets',
      );
    } catch (e) {
      _set(() {
        phase = Phase.failed;
        message = t('msg.connectFailed', {
          'error': _safeError(e),
        });
      });
    } finally {
      _set(() => busy = false);
    }
  }

  /// 获取完整订阅配置。旧版本只缓存节点，需要刷新一次才能恢复原始规则。
  Future<Map<String, dynamic>> _resolveProfile(SubSource sub) async {
    if (sub.kind == 'airport') {
      final uri = resolveSubscriptionURL(sub.url, baseUrl);
      final response = await _transport.request(uri, subscription: true,
          timeout: const Duration(seconds: 15));
      if (response.statusCode != 200) {
        throw StateError(t('msg.subDownloadFailed', {'code': '${response.statusCode}'}));
      }
      try {
        return await _checkSubscription(await _loadSubscriptionProfile(response.body), null);
      } on StateError {
        throw StateError(t('msg.noNodesInSub'));
      }
    }
    var e = externalSubs.where((x) => x.url == sub.url).firstOrNull;
    if (e == null) throw StateError(t('msg.noNodesInSub'));
    if (e.outbounds.isEmpty || e.profile == null) {
      _set(() => message = t('msg.refreshingSub', {'name': e!.name}));
      await refreshExternalSub(e.key);
      e = externalSubs.where((x) => x.url == sub.url).firstOrNull;
    }
    if (e?.profile == null) throw StateError(t('msg.noNodesInSub'));
    final cached = e!;
    if (_verified[cached.profile!] == true) return cached.effectiveProfile();
    // 首次读取旧缓存也要使用当前版本的 libbox 检查，失败时不覆盖之前保存的订阅。
    final source = filterSubscription(jsonDecode(jsonEncode(cached.profile)) as Profile, _skippedNode);
    final checked = await _checkSubscription(source, cached);
    final updated = cached.copyWith(profile: checked, outbounds: profileNodes(checked));
    final index = externalSubs.indexOf(cached);
    if (index < 0) throw StateError(t('msg.noNodesInSub'));
    externalSubs = [...externalSubs]..[index] = updated;
    _validateSelection();
    return updated.effectiveProfile();
  }

  Future<void> closeConnection(String id) => _core.closeConnection(id);

  void _set(VoidCallback fn) {
    fn();
    notifyListeners();
  }
}

/// Exposes [AppState] to the widget tree and rebuilds dependents on change.
class AppScope extends InheritedNotifier<AppState> {
  const AppScope({super.key, required AppState state, required super.child})
      : super(notifier: state);

  static AppState of(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<AppScope>();
    assert(scope?.notifier != null, 'AppScope not found in context');
    return scope!.notifier!;
  }

  /// Read without subscribing to rebuilds (for callbacks).
  static AppState read(BuildContext context) {
    final scope = context.getInheritedWidgetOfExactType<AppScope>();
    return scope!.notifier!;
  }
}
