// The part of the Flutter app's core that the NSH app runs, compiled to JavaScript by
// app/scripts/build_core.dart. Arguments and answers are JSON, and errors come back as values: a
// Dart exception crossing into JavaScript would lose its key and parameters.
import 'dart:convert';
import 'dart:io';
import 'dart:js_interop';

import 'package:qr/qr.dart';
import 'package:sing_box/sing_box.dart';

import '../../../../airport-mobile/lib/core/app_update.dart';
import '../../../../airport-mobile/lib/core/lan/lan_qr.dart';
import '../../../../airport-mobile/lib/core/local_rule_sets.dart';
import '../../../../airport-mobile/lib/core/node_tls.dart';
import '../../../../airport-mobile/lib/core/per_app.dart';
import '../../../../airport-mobile/lib/core/security.dart';
import '../../../../airport-mobile/lib/core/subscription_nodes.dart';
import '../../../../airport-mobile/lib/core/subscription_parser.dart';
import '../../../../airport-mobile/lib/core/subscription_profile.dart';
import '../../../../airport-mobile/lib/core/tun_settings.dart';

extension type _Api._(JSObject _) implements JSObject {
  external factory _Api({
    JSFunction loadProfile,
    JSFunction profileNodes,
    JSFunction canEditTls,
    JSFunction effectiveProfile,
    JSFunction suggestTag,
    JSFunction ruleSets,
    JSFunction dueRuleSets,
    JSFunction stageRuleSet,
    JSFunction checkProfile,
    JSFunction validateProfile,
    JSFunction buildConnection,
    JSFunction commitConnection,
    JSFunction clearConnection,
    JSFunction selectOutbound,
    JSFunction qrModules,
    JSFunction lanQrUri,
    JSFunction parseLanQr,
    JSFunction releaseSums,
    JSFunction updateOffer,
  });
}

@JS('globalThis.clashNovaCore')
external set _api(_Api value);

/// What `AppState._safeError` shows for [error]: a message key, or the error's own words.
Map<String, Object?> _describe(Object error) => {
  if (error is MobileSecurityException) 'key': error.key
  else if (error is MobileConfigException) ...{'key': error.key, 'params': error.params}
  else if (error is SingBoxConfigException) 'message': error.message
  // A failed cast would name the compiled code's minified types.
  else if (error is FormatException || error is TypeError) 'key': 'msg.requestFailed'
  else 'message': '$error'.replaceFirst('Exception: ', '').replaceFirst('Bad state: ', ''),
};

/// `SubscriptionParser.loadProfile`. [fetch] downloads a provider: `(url, headersJson)`, resolving
/// to the body.
JSPromise<JSString> _loadProfile(String content, JSFunction fetch) {
  Future<JSString> load() async {
    final skipped = <List<String>>[];
    try {
      final profile = await SubscriptionParser.loadProfile(content, (url, headers) async {
        final body = fetch.callAsFunction(null, url.toJS, jsonEncode(headers).toJS);
        return (await (body as JSPromise<JSString>).toDart).toDart;
      }, onSkipped: (name, reason) => skipped.add([name, reason]));
      return jsonEncode({'profile': profile, 'nodes': profileNodes(profile), 'skipped': skipped}).toJS;
    } catch (error) {
      return jsonEncode({'error': _describe(error)}).toJS;
    }
  }

  return load().toJS;
}

/// `profileNodes`: the proxy outbounds of a stored profile.
String _profileNodes(String profile) => jsonEncode(profileNodes(jsonDecode(profile) as Profile));

/// `canEditTls`: whether the TLS dialog offers this outbound.
bool _canEditTls(String node) => canEditTls(jsonDecode(node) as Map);

/// `ExternalSub.effectiveProfile`: the profile with the TLS overrides applied.
String _effectiveProfile(String profile, String overrides) {
  try {
    final result = jsonDecode(profile) as Profile;
    applyTlsOverrides(result, _overrides(overrides));
    return jsonEncode({'profile': result});
  } catch (error) {
    return jsonEncode({'error': _describe(error)});
  }
}

Map<String, Map<String, String>> _overrides(String stored) => {
  for (final MapEntry(:key, :value) in (jsonDecode(stored) as Map).entries)
    key as String: Map<String, String>.from(value as Map),
};

/// `SingBoxCore.validateProfile`: builds the config and has [check] run it past libbox. [check]
/// resolves to null, or to the core's words for a config it cannot run.
Future<void> _validate(Profile profile, JSFunction check) async {
  final built = buildMobileProfile(profile);
  final answer = check.callAsFunction(null, jsonEncode(built.config).toJS) as JSPromise<JSString?>;
  final problem = await answer.toDart;
  if (problem != null) throw SingBoxConfigException(problem.toDart);
}

/// `_checkSubscription`: nodes libbox refuses are dropped, and the TLS overrides have to hold on
/// what is left. A [stored] profile is filtered again first, as `_resolveProfile` does: what an
/// older version kept may hold nodes this one cannot run.
JSPromise<JSString> _checkProfile(String profile, String overrides, bool stored, JSFunction check) {
  Future<JSString> run() async {
    final skipped = <List<String>>[];
    try {
      void onSkipped(String name, String reason) => skipped.add([name, reason]);
      var source = jsonDecode(profile) as Profile;
      if (stored) source = filterSubscription(source, onSkipped);
      final checked = await checkSubscription(source, (config) => _validate(config, check), onSkipped);
      final tls = _overrides(overrides);
      if (tls.isNotEmpty) {
        final effective = jsonDecode(jsonEncode(checked)) as Profile;
        applyTlsOverrides(effective, tls);
        await _validate(effective, check);
      }
      return jsonEncode({'profile': checked, 'nodes': profileNodes(checked), 'skipped': skipped}).toJS;
    } catch (error) {
      return jsonEncode({'error': _describe(error)}).toJS;
    }
  }

  return run().toJS;
}

JSPromise<JSString> _validateProfile(String profile, JSFunction check) {
  Future<JSString> run() async {
    try {
      await _validate(jsonDecode(profile) as Profile, check);
      return '{}'.toJS;
    } catch (error) {
      return jsonEncode({'error': _describe(error)}).toJS;
    }
  }

  return run().toJS;
}

/// The config being connected, and the running one, whose groups node selection walks.
MobileProfile? _building, _running;

/// `AppState._applyChain`: entry → … → exit through `detour`; the exit is what gets selected.
String? _applyChain(List<Profile> outbounds, List<String> chain) {
  if (chain.length < 2) return null;
  final present = {for (final o in outbounds) (o['tag'] ?? '').toString()};
  if (!chain.every(present.contains)) return null;
  for (var i = 1; i < chain.length; i++) {
    final at = outbounds.indexWhere((o) => (o['tag'] ?? '').toString() == chain[i]);
    if (at < 0) return null;
    outbounds[at] = {...outbounds[at], 'detour': chain[i - 1]};
  }
  return chain.last;
}

/// The per-app selection as the app sends it; only Android fills the list.
PerAppSelection _perApp(Map<String, dynamic> value) => PerAppSelection(
      mode: perAppModeFromName(value['mode'] as String?),
      packages: List<String>.from(value['packages'] as List),
      publicWifi: value['publicWifi'] as bool,
      defaultBrowser: value['defaultBrowser'] as String?,
      portalApps: List<String>.from(value['portalApps'] as List),
    );

/// What `AppState._startConnect` does to the profile, and `SingBoxCore.connectProfile`'s config.
String _buildConnection(String request) {
  try {
    final args = jsonDecode(request) as Map<String, dynamic>;
    final profile = args['profile'] as Profile;
    final outbounds = profileNodes(profile);
    if (outbounds.isEmpty) return jsonEncode({'error': {'key': 'msg.noNodesGuard'}});
    final exit = _applyChain(outbounds, List<String>.from(args['chain'] as List));
    final replaced = {for (final o in outbounds) o['tag']: o};
    profile['outbounds'] = [
      for (final o in profile['outbounds'] as List) replaced[(o as Map)['tag']] ?? o,
    ];
    final rules = applyLanBypass(
      composePerApp(const SingBoxRoutingRules(), _perApp(args['perApp'] as Map<String, dynamic>)),
      enabled: args['bypassLan'] as bool,
    );
    const defaults = SingBoxConfigOptions();
    final options = defaults.copyWith(
      tun: defaults.tun.copyWith(
        stack: SingBoxTunStack.fromValue(args['stack'] as String),
        mtu: args['mtu'] as int,
        enableIpv6: args['ipv6'] as bool,
      ),
    );
    final root = args['ruleRoot'] as String;
    final built = IOOverrides.runWithIOOverrides(
      () => buildMobileProfile(
        profile,
        selectedTag: exit ?? args['selected'] as String?,
        options: options,
        rules: rules,
        ruleSets: parseLocalRuleSets(args['ruleSets'] as String?),
        ruleSetRoot: root,
        dnsHijack: args['dnsHijack'] as bool,
      ),
      _Files({for (final name in args['ruleFiles'] as List) '$root/$name'}),
    );
    _building = built;
    return jsonEncode({'config': jsonEncode(built.config)});
  } catch (error) {
    return jsonEncode({'error': _describe(error)});
  }
}

void _commitConnection() => _running = _building;

void _clearConnection() => _running = null;

/// `SingBoxCore.select`: the selector changes that route through [tag].
String _selectOutbound(String tag) {
  try {
    final profile = _running ?? (throw StateError('No active subscription'));
    return jsonEncode({
      'changes': [for (final (selector, member) in profile.select(tag)) [selector, member]],
    });
  } catch (error) {
    return jsonEncode({'error': _describe(error)});
  }
}

/// The rule-set code reads and writes through dart:io, which has no files in JavaScript. The app
/// does the writing, where the core can read; [existing] are the paths it says are there.
final class _Files extends IOOverrides {
  _Files([this.existing = const {}]);
  final Set<String> existing;

  @override
  File createFile(String path) => _File(path, existing);

  @override
  Directory createDirectory(String path) => _Directory(path);
}

class _File implements File {
  _File(this.path, this.existing);
  @override
  final String path;
  final Set<String> existing;

  @override
  bool existsSync() => existing.contains(path);

  /// The app stores the bytes under the name the staged rule set carries.
  @override
  void writeAsBytesSync(List<int> bytes, {FileMode mode = FileMode.write, bool flush = false}) {}

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Directory implements Directory {
  _Directory(this.path);
  @override
  final String path;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// `parseLocalRuleSets`: the stored rule sets, checked.
String _ruleSets(String stored) {
  try {
    return jsonEncode({'sets': [for (final set in parseLocalRuleSets(stored)) set.toJson()]});
  } catch (error) {
    return jsonEncode({'error': _describe(error)});
  }
}

/// `ruleSetDue`: the ids of the rule sets whose update time has come.
String _dueRuleSets(String stored) {
  try {
    final now = DateTime.now();
    return jsonEncode({
      'ids': [for (final set in parseLocalRuleSets(stored)) if (ruleSetDue(set, now)) set.id],
    });
  } catch (error) {
    return jsonEncode({'error': _describe(error)});
  }
}

/// `storeRuleSetFile`: checks a new rule set against the stored ones and describes it. The app writes
/// [bytes] under the answer's file name, then has the core check `config`, which is what
/// `SingBoxCore.acceptRuleSet` checks.
String _stageRuleSet(String request, JSUint8Array bytes) {
  try {
    final args = jsonDecode(request) as Map<String, dynamic>;
    final root = args['root'] as String;
    final staged = IOOverrides.runWithIOOverrides(
      () => storeRuleSetFile(
        dir: Directory(root),
        existing: parseLocalRuleSets(args['existing'] as String?),
        name: args['name'] as String,
        tag: args['tag'] as String,
        fileLabel: args['fileLabel'] as String,
        bytes: bytes.toDart,
        source: args['source'] as String,
        remote: args['remote'] as bool,
        intervalHours: args['intervalHours'] as int,
        viaProxy: args['viaProxy'] as bool,
        action: args['action'] as String,
        replaceId: args['replaceId'] as String?,
      ),
      _Files(),
    );
    final check = IOOverrides.runWithIOOverrides(
      () => buildMobileProfile(
        {
          'outbounds': [
            {'type': 'socks', 'tag': 'rule-check', 'server': '1.1.1.1', 'server_port': 1080},
          ],
        },
        ruleSets: [staged],
        ruleSetRoot: root,
      ),
      _Files({'$root/${staged.fileName}'}),
    );
    return jsonEncode({'set': staged.toJson(), 'config': jsonEncode(check.config)});
  } catch (error) {
    return jsonEncode({'error': _describe(error)});
  }
}

/// The modules `qr_flutter` draws for [data] with its defaults (error level L): a string of 0 and 1
/// for each row.
String _qrModules(String data) {
  final image = QrImage(QrCode.fromData(data: data, errorCorrectLevel: QrErrorCorrectLevel.L));
  final size = image.moduleCount;
  return jsonEncode([
    for (var row = 0; row < size; row++)
      [for (var column = 0; column < size; column++) image.isDark(row, column) ? '1' : '0'].join(),
  ]);
}

/// `LanQrPayload.toUri`: what this device's QR code holds.
String _lanQrUri(String ip, int port, String fingerprint, String alias) =>
    LanQrPayload(ip: ip, port: port, fingerprint: fingerprint, alias: alias).toUri();

/// `LanQrPayload.parse`, null for any other code.
String _parseLanQr(String raw) {
  final code = LanQrPayload.parse(raw);
  return jsonEncode(
    code == null
        ? null
        : {'ip': code.ip, 'port': code.port, 'fingerprint': code.fingerprint, 'alias': code.alias},
  );
}

/// The first half of `AppUpdateClient.check`: the checksum file of a release newer than [current].
String _releaseSums(String release, String current, String downloadBase) {
  try {
    final decoded = jsonDecode(release);
    final version = releaseVersion(decoded);
    if (version == null || !isNewerVersion(version, current)) return jsonEncode({});
    final sums = parseReleaseAssets(decoded).where((asset) => asset.name == 'SHA256SUMS');
    if (sums.isEmpty) throw const MobileSecurityException('settings.updateHashFailed');
    return jsonEncode({'sumsUrl': downloadUri(sums.first.url, downloadBase).toString()});
  } catch (error) {
    return jsonEncode({'error': _describe(error)});
  }
}

/// The second half: the APK for these ABIs, where it downloads from and the checksum it has to
/// match. [abis] is a JSON list.
String _updateOffer(String release, String sums, String current, String abis, String downloadBase) {
  try {
    final offer = resolveOffer(
      release: jsonDecode(release),
      sumsText: sums,
      current: current,
      abis: List<String>.from(jsonDecode(abis) as List),
    );
    if (offer == null) return jsonEncode({});
    return jsonEncode({
      'offer': {
        'version': offer.version,
        'url': downloadUri(offer.asset.url, downloadBase).toString(),
        'sha256': offer.sha256,
      },
    });
  } catch (error) {
    return jsonEncode({'error': _describe(error)});
  }
}

void main() {
  _api = _Api(
    loadProfile: _loadProfile.toJS,
    profileNodes: _profileNodes.toJS,
    canEditTls: _canEditTls.toJS,
    effectiveProfile: _effectiveProfile.toJS,
    suggestTag: suggestTag.toJS,
    ruleSets: _ruleSets.toJS,
    dueRuleSets: _dueRuleSets.toJS,
    stageRuleSet: _stageRuleSet.toJS,
    checkProfile: _checkProfile.toJS,
    validateProfile: _validateProfile.toJS,
    buildConnection: _buildConnection.toJS,
    commitConnection: _commitConnection.toJS,
    clearConnection: _clearConnection.toJS,
    selectOutbound: _selectOutbound.toJS,
    qrModules: _qrModules.toJS,
    lanQrUri: _lanQrUri.toJS,
    parseLanQr: _parseLanQr.toJS,
    releaseSums: _releaseSums.toJS,
    updateOffer: _updateOffer.toJS,
  );
}
