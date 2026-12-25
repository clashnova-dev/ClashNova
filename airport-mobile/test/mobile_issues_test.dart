import 'dart:convert';
import 'dart:io';

import 'package:airport_mobile/core/app_update.dart';
import 'package:airport_mobile/core/local_rule_sets.dart';
import 'package:airport_mobile/core/per_app.dart';
import 'package:airport_mobile/core/security.dart';
import 'package:airport_mobile/core/subscription_profile.dart';
import 'package:airport_mobile/core/tun_settings.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sing_box/sing_box.dart';

void main() {
  test('sing-tun omits stack and the older stacks still write it', () {
    final node = {'type': 'socks', 'tag': 'node', 'server': '1.1.1.1', 'server_port': 1080};
    final current = const SingBoxConfigBuilder().build([node]);
    expect((current['inbounds'] as List).first['stack'], isNull);
    for (final stack in [SingBoxTunStack.mixed, SingBoxTunStack.system, SingBoxTunStack.gvisor]) {
      final built = SingBoxConfigBuilder(SingBoxConfigOptions(tun: SingBoxTunOptions(stack: stack))).build([node]);
      expect((built['inbounds'] as List).first['stack'], stack.value);
    }
  });

  test('public Wi-Fi keeps the login app out of the tunnel', () {
    final bypass = composePerApp(
      const SingBoxRoutingRules(bypassDomains: ['intranet.local']),
      const PerAppSelection(publicWifi: true, packages: ['com.example.mail'], defaultBrowser: 'com.android.chrome'),
    );
    expect(bypass.bypassApps, containsAll(['com.example.mail', 'com.android.captiveportallogin', 'com.android.chrome']));
    expect(bypass.bypassDomains, containsAll(['intranet.local', 'connectivitycheck.gstatic.com']));
    expect(bypass.proxyApps, isEmpty);

    final include = composePerApp(
      const SingBoxRoutingRules(),
      const PerAppSelection(
        mode: PerAppMode.include,
        publicWifi: true,
        packages: ['com.android.captiveportallogin', 'com.example.browser'],
      ),
    );
    expect(include.proxyApps, ['com.example.browser']);
    expect(include.bypassDomains, contains('captive.apple.com'));
  });

  test('the sign-in app stays outside the tunnel even without the preset', () {
    // The portal page is only reachable outside the tunnel, so the login app is
    // excluded in every mode; the probe domains stay proxied (they are blocked
    // in some regions, so going direct is opt-in via the preset).
    final bypass = composePerApp(
      const SingBoxRoutingRules(),
      const PerAppSelection(packages: ['com.example.mail'], portalApps: ['com.oem.portallogin']),
    );
    expect(
      bypass.bypassApps,
      containsAll(['com.example.mail', 'com.android.captiveportallogin', 'com.oem.portallogin']),
    );
    expect(bypass.bypassDomains, isNot(contains('connectivitycheck.gstatic.com')));

    final include = composePerApp(
      const SingBoxRoutingRules(),
      const PerAppSelection(
        mode: PerAppMode.include,
        packages: ['com.oem.portallogin', 'com.example.browser'],
        portalApps: ['com.oem.portallogin'],
      ),
    );
    expect(include.proxyApps, ['com.example.browser']);
  });

  test('rule files accept sing-box sets and reject dat or mmdb', () {
    final json = utf8.encode(jsonEncode({
      'version': 3,
      'rules': [
        {'domain': ['example.com']},
      ],
    }));
    expect(classifyRuleFile('geo.json', json), RuleFileKind.json);
    expect(classifyRuleFile('geo.srs', [0x53, 0x52, 0x53, 1]), RuleFileKind.srs);
    expect(classifyRuleFile('geoip.dat', [0x53, 0x52, 0x53, 1]), RuleFileKind.unsupported);
    expect(classifyRuleFile('geo.mmdb', [1, 2, 3, 4]), RuleFileKind.unsupported);
    expect(classifyRuleFile('notes.json', utf8.encode('{"version":1,"rules":[]}')), RuleFileKind.unsupported);
  });

  test('a custom rule set replaces the same tag and keeps the previous file until it is committed', () {
    final dir = Directory.systemTemp.createTempSync('clashnova-rules');
    addTearDown(() => dir.deleteSync(recursive: true));
    final bytes = utf8.encode(jsonEncode({
      'version': 2,
      'rules': [
        {'domain_suffix': ['example.com']},
      ],
    }));
    final staged = storeRuleSetFile(
      dir: dir,
      existing: const [],
      name: 'Example',
      tag: 'geo',
      fileLabel: 'example.json',
      bytes: bytes,
      source: 'example.json',
      remote: false,
      intervalHours: 0,
      viaProxy: false,
      action: 'proxy',
    );
    final previous = File('${dir.path}/${staged.id}.json')..writeAsBytesSync(const [9]);
    expect(File('${dir.path}/${staged.fileName}').existsSync(), isTrue);
    expect(previous.readAsBytesSync(), [9]);

    final saved = commitRuleSetFile(dir, staged);
    expect(saved.fileName, '${staged.id}.json');
    expect(File('${dir.path}/${saved.fileName}').readAsBytesSync(), bytes);

    final config = <String, dynamic>{
      'route': {
        'rules': [
          {'action': 'sniff'},
          {'clash_mode': 'Global', 'outbound': 'selector'},
          {'domain': ['old.example'], 'outbound': 'direct'},
        ],
        'rule_set': [
          {'type': 'remote', 'tag': 'geo', 'url': 'https://example.com/geo.srs', 'format': 'binary'},
        ],
      },
    };
    applyLocalRuleSets(config, [saved], proxyTag: 'selector', directTag: 'direct', root: dir.path);
    final sets = (config['route']['rule_set'] as List).cast<Map>();
    expect(sets.single['type'], 'local');
    expect(sets.single['tag'], 'geo');
    expect(sets.single['path'], '${dir.path}/${saved.fileName}');
    expect((config['route']['rules'] as List).length, 3);

    final extra = storeRuleSetFile(
      dir: dir,
      existing: [saved],
      name: 'Added',
      tag: 'added',
      fileLabel: 'added.json',
      bytes: bytes,
      source: 'added.json',
      remote: false,
      intervalHours: 0,
      viaProxy: false,
      action: 'direct',
    );
    final added = commitRuleSetFile(dir, extra);
    applyLocalRuleSets(config, [saved, added], proxyTag: 'selector', directTag: 'direct', root: dir.path);
    final rules = (config['route']['rules'] as List).cast<Map>();
    expect(rules[2]['rule_set'], ['added']);
    expect(rules[2]['outbound'], 'direct');
  });

  test('the built profile uses sing-tun and the imported rule set', () {
    final dir = Directory.systemTemp.createTempSync('clashnova-profile');
    addTearDown(() => dir.deleteSync(recursive: true));
    final bytes = utf8.encode(jsonEncode({
      'version': 3,
      'rules': [
        {'domain': ['example.com']},
      ],
    }));
    final saved = commitRuleSetFile(
      dir,
      storeRuleSetFile(
        dir: dir,
        existing: const [],
        name: 'Example',
        tag: 'example',
        fileLabel: 'example.json',
        bytes: bytes,
        source: 'example.json',
        remote: false,
        intervalHours: 0,
        viaProxy: false,
        action: 'reject',
      ),
    );
    final profile = buildMobileProfile(
      {
        'outbounds': [
          {'type': 'socks', 'tag': 'node', 'server': '1.1.1.1', 'server_port': 1080},
        ],
      },
      ruleSets: [saved],
      ruleSetRoot: dir.path,
    );
    final tun = (profile.config['inbounds'] as List).first as Map;
    expect(tun['stack'], isNull);
    final sets = (profile.config['route']['rule_set'] as List).cast<Map>();
    expect(sets.any((set) => set['tag'] == 'example' && set['type'] == 'local'), isTrue);
    final rules = (profile.config['route']['rules'] as List).cast<Map>();
    expect(rules.any((rule) => rule['action'] == 'reject' && '${rule['rule_set']}' == '[example]'), isTrue);
  });

  test('dns hijack can be turned off and lan bypass adds private ranges', () {
    final source = {
      'outbounds': [
        {'type': 'socks', 'tag': 'node', 'server': '1.1.1.1', 'server_port': 1080},
      ],
    };
    final on = buildMobileProfile(source);
    final onRules = (on.config['route']['rules'] as List).cast<Map>();
    expect(onRules.any((rule) => rule['action'] == 'hijack-dns'), isTrue);
    expect((on.config['inbounds'] as List).first['dns_mode'], 'hijack');

    final off = buildMobileProfile(source, dnsHijack: false);
    final offRules = (off.config['route']['rules'] as List).cast<Map>();
    expect(offRules.any((rule) => rule['action'] == 'hijack-dns'), isFalse);
    expect((off.config['inbounds'] as List).first['dns_mode'], 'disabled');
    expect((off.config['inbounds'] as List).first['auto_route'], isTrue);

    final bypassed = applyLanBypass(const SingBoxRoutingRules(bypassSubnets: ['1.2.3.0/24']), enabled: true);
    expect(bypassed.bypassLan, isTrue);
    expect(bypassed.bypassSubnets, containsAll(['1.2.3.0/24', '192.168.0.0/16', 'fc00::/7']));
    final direct = applyLanBypass(bypassed, enabled: false);
    expect(direct.bypassLan, isFalse);
    expect(direct.bypassSubnets, contains('1.2.3.0/24'));
    expect(parseTunMtu('1500'), 1500);
    expect(parseTunMtu('1279'), isNull);
  });

  test('release selection prefers the device ABI and refuses a bad checksum', () async {
    final hash = 'ab' * 32;
    final release = {
      'tag_name': 'v0.1.4',
      'assets': [
        {
          'name': 'ClashNova-Mobile_0.1.4_arm64-v8a.apk',
          'browser_download_url':
              'https://github.com/clashnova-dev/ClashNova-Mobile/releases/download/v0.1.4/ClashNova-Mobile_0.1.4_arm64-v8a.apk',
          'size': 12,
          'digest': 'sha256:$hash',
        },
        {
          'name': 'ClashNova-Mobile_0.1.4_armeabi-v7a.apk',
          'browser_download_url':
              'https://github.com/clashnova-dev/ClashNova-Mobile/releases/download/v0.1.4/ClashNova-Mobile_0.1.4_armeabi-v7a.apk',
          'size': 12,
          'digest': 'sha256:$hash',
        },
        {
          'name': 'SHA256SUMS',
          'browser_download_url': 'https://github.com/clashnova-dev/ClashNova-Mobile/releases/download/v0.1.4/SHA256SUMS',
          'size': 80,
        },
      ],
    };
    final sums = '$hash  ClashNova-Mobile_0.1.4_arm64-v8a.apk\n$hash  ClashNova-Mobile_0.1.4_armeabi-v7a.apk\n';
    final offer = resolveOffer(release: release, sumsText: sums, current: '0.1.3', abis: ['arm64-v8a', 'armeabi-v7a']);
    expect(offer!.asset.name, contains('arm64-v8a'));
    expect(offer.sha256, hash);
    expect(resolveOffer(release: release, sumsText: sums, current: '0.1.4', abis: ['arm64-v8a']), isNull);
    expect(
      () => resolveOffer(release: release, sumsText: '${'cd' * 32}  ClashNova-Mobile_0.1.4_arm64-v8a.apk\n', current: '0.1.3', abis: ['arm64-v8a']),
      throwsA(isA<MobileSecurityException>()),
    );
    expect(
      downloadUri(offer.asset.url, 'https://mirror.example/clashnova').toString(),
      'https://mirror.example/clashnova/ClashNova-Mobile_0.1.4_arm64-v8a.apk',
    );
    expect(downloadUri(offer.asset.url, 'http://mirror.example/clashnova'), offer.asset.url);

    final client = AppUpdateClient(
      clientFactory: () => MockClient((request) async {
        if (request.url.path.endsWith('/releases/latest')) {
          return http.Response(jsonEncode(release), 200, headers: {'content-type': 'application/json'});
        }
        return http.Response(sums, 200);
      }),
    );
    final checked = await client.check(current: '0.1.3', abis: ['armeabi-v7a'], settings: const AppUpdateSettings());
    expect(checked!.asset.name, contains('armeabi-v7a'));
  });
}
