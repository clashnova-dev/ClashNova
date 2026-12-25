import 'dart:convert';
import 'dart:io';

import 'package:airport_mobile/app_state.dart';
import 'package:airport_mobile/core/mobile_http.dart';
import 'package:airport_mobile/core/security.dart';
import 'package:airport_mobile/core/sing_box_core.dart';
import 'package:airport_mobile/core/subscription_nodes.dart';
import 'package:airport_mobile/core/subscription_parser.dart';
import 'package:airport_mobile/core/subscription_profile.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sing_box/sing_box.dart';

const mixed = '''
proxies:
  - {name: four, type: socks4a, server: 127.0.0.1, port: 9}
  - {name: bad, type: unknown, server: 127.0.0.1, port: 9}
  - {name: invalid, type: trojan, server: 127.0.0.1, port: 443, password: fixture, finalmask: {}}
proxy-groups:
  - {name: Main, type: select, proxies: [Empty, four, invalid], default-selected: invalid}
  - {name: Empty, type: fallback, proxies: [bad]}
rules:
  - DOMAIN,blocked.test,Empty
  - DOMAIN,invalid.test,invalid
  - MATCH,Main
''';

Profile proxy(String tag) => {
  'tag': tag,
  'type': 'socks',
  'server': '127.0.0.1',
  'server_port': 9,
};

class FixtureCore extends SingBoxCore {
  @override
  bool get isConnected => true;

  @override
  Future<void> validateProfile(Profile p) async {
    if (profileNodes(p).any((n) => n['tag'] == 'invalid')) {
      throw const SingBoxConfigException('fixture');
    }
  }
}

void main() {
  test('刷新失败保留节点，更新同名节点后必须重连才能测新配置', () async {
    final old = proxy('same');
    final sub = ExternalSub(
      name: 'fixture',
      url: 'https://example.test/sub',
      outbounds: [old],
      profile: {
        'outbounds': [old],
      },
    );
    var body =
        '\uFEFF  <!DOCtype html><html><body>vmess://invalid</body></html>';
    var status = 200;
    final state =
        AppState(
            core: FixtureCore(),
            transport: MobileHttp(
              clientFactory: () => MockClient(
                (_) async => http.Response.bytes(utf8.encode(body), status),
              ),
            ),
          )
          ..externalSubs = [sub]
          ..activeSubKey = sub.key
          ..coreReady = true;
    addTearDown(state.dispose);
    state.latencies['same'] = 23;
    await state.refreshExternalSub(sub.key);
    expect(
      state.refreshErrors[sub.key],
      contains(state.t('msg.subscriptionPage')),
    );
    expect(state.externalSubs.single, same(sub));
    status = 403;
    await state.refreshExternalSub(sub.key);
    expect(state.refreshErrors[sub.key], contains('403'));
    expect(state.externalSubs.single, same(sub));
    expect(state.latencies['same'], 23);
    status = 200;
    body = jsonEncode(sub.profile);
    await state.refreshExternalSub(sub.key);
    expect(state.refreshErrors, isEmpty);
    expect(state.probeNeedsReconnect, isFalse);
    body = jsonEncode({
      'outbounds': [
        {...old, 'server_port': 1080},
      ],
    });
    await state.refreshExternalSub(sub.key);
    expect(state.latencies, isEmpty);
    expect(state.probeNeedsReconnect, isTrue);
    await state.testLatencies();
    expect(state.message, state.t('msg.probeReconnect'));
  });

  test('VLESS TCP 备注和 none 保留 Reality、Vision，未知传输仍跳过', () {
    const networks = [
      'tcp#备注',
      'tcp%23tag',
      'tcp%2523tag',
      'none',
      'tcp-extra',
      'xhttp#tag',
    ];
    final skipped = <String>[];
    final profile = SubscriptionParser.parseProfile(
      jsonEncode({
        'proxies': [
          for (final network in networks)
            {
              'name': network,
              'type': 'vless',
              'server': '127.0.0.1',
              'port': 443,
              'network': network,
              'uuid': '00000000-0000-4000-8000-000000000001',
              'flow': 'xtls-rprx-vision',
              'tls': true,
              'servername': 'example.test',
              'reality-opts': {'public-key': 'A' * 43, 'short-id': '0012'},
            },
        ],
      }),
      onSkipped: (tag, _) => skipped.add(tag),
    );
    expect(skipped, networks.skip(4));
    final nodes = profileNodes(profile);
    expect(nodes, hasLength(4));
    for (final node in nodes) {
      expect(node['transport'], isNull);
      expect(node['flow'], 'xtls-rprx-vision');
      expect(node['tls']['server_name'], 'example.test');
      expect(node['tls']['reality']['short_id'], '0012');
      expect(node['tls']['reality']['enabled'], isTrue);
    }
  });

  TestWidgetsFlutterBinding.ensureInitialized();
  test('混合订阅清理默认项及嵌套空组，保留拒绝规则和有效节点', () async {
    final notices = <String, String>{};
    final p = await SubscriptionParser.loadProfile(
      mixed,
      (url, headers) => throw StateError('unexpected fetch'),
      onSkipped: (tag, reason) => notices[tag] = reason,
    );
    expect(notices.keys, unorderedEquals(['bad', 'invalid']));
    expect(notices['invalid'], 'finalmask');
    final nodes = profileNodes(p);
    expect(nodes.single['version'], '4a');
    expect(p['outbounds'].last, {
      'tag': 'Main',
      'type': 'selector',
      'outbounds': ['four'],
    });
    expect(p['route']['rules'], [
      {
        'action': 'reject',
        'domain': ['blocked.test'],
      },
      {
        'action': 'reject',
        'domain': ['invalid.test'],
      },
      {'outbound': 'Main'},
    ]);
    final restored = ExternalSub.fromJson(
      jsonDecode(
        jsonEncode(
          ExternalSub(
            name: 'test',
            url: '',
            profile: p,
            outbounds: nodes,
          ).toJson(),
        ),
      ),
    );
    expect(restored.outbounds, nodes);
    final cfg =
        buildMobileProfile(restored.profile!, selectedTag: 'four').config
          ..['inbounds'] = []
          ..remove('experimental');
    final dir = Platform.environment['CLASHNOVA_MOBILE_FIXTURES'];
    if (dir != null) {
      await File('$dir/mixed-profile.json').writeAsString(jsonEncode(cfg));
    }
  });
  test('默认代理失效不会自动转到 DIRECT', () {
    final p = SubscriptionParser.parseProfile(
      mixed
          .replaceFirst(
            '[Empty, four, invalid]',
            '[Empty, DIRECT, four, invalid]',
          )
          .replaceFirst('[bad]', '[bad, DIRECT]'),
    );
    expect(p['outbounds'].last['default'], 'four');
    expect(p['route']['rules'].first['action'], 'reject');
  });
  test('GEOIP 默认下载出口和科学计数法形式的十六进制 short-id', () {
    const yaml = '''
proxies:
  - {name: real, type: vless, server: 127.0.0.1, port: 443, uuid: 00000000-0000-4000-8000-000000000001, tls: true, reality-opts: {public-key: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA, short-id: 00123456e1234567}}
rules:
  - GEOIP,CN,DIRECT
  - MATCH,real
''';
    final p = SubscriptionParser.parseProfile(yaml);
    expect(
      profileNodes(p).single['tls']['reality']['short_id'],
      '00123456e1234567',
    );
    expect(p['route']['rule_set'].single.containsKey('http_client'), isFalse);
  });
  test('2,000 个节点经解析、缓存和运行配置构建后仍可选择', () {
    final p = SubscriptionParser.parseProfile(
      jsonEncode({'outbounds': List.generate(2000, (i) => proxy('node-$i'))}),
    );
    expect(
      profileNodes(buildMobileProfile(p, selectedTag: 'node-1999').config),
      hasLength(2000),
    );
  });
  test('只有部分节点未通过 libbox 时删除依赖，复验失败不改原配置', () async {
    final original = {
      'outbounds': [
        proxy('ok'),
        proxy('invalid'),
        {...proxy('hop'), 'detour': 'invalid'},
      ],
      'route': {'final': 'invalid'},
    };
    final checked = await checkSubscription(
      original,
      FixtureCore().validateProfile,
      null,
    );
    expect(profileNodes(checked), [proxy('ok')]);
    expect(checked['outbounds'].last, {'type': 'block', 'tag': 'invalid'});
    expect(profileNodes(original), hasLength(3));
    for (final error in [
      StateError('system'),
      const SingBoxConfigException('global'),
    ]) {
      var calls = 0;
      await expectLater(
        checkSubscription(original, (p) async {
          calls++;
          if (p['route'] != null) throw error;
        }, null),
        throwsA(same(error)),
      );
      expect(calls, error is StateError ? 1 : 2);
    }
  });
  test('分享链接中仅剔除不支持的选项，不记录原链接', () {
    const link =
        'vless://00000000-0000-4000-8000-000000000001@127.0.0.1:443?security=tls';
    final names = <String>[];
    final p = SubscriptionParser.parseProfile(
      base64Encode(utf8.encode('$link&finalmask=1#bad\n$link#good')),
      onSkipped: (n, r) => names.add(n),
    );
    expect(names, ['bad']);
    expect(profileNodes(p).single['tag'], 'good');
  });
  test('实际刷新路径记录警告，再次拉取全坏配置时保留已验证节点', () async {
    var body = jsonEncode({
      'outbounds': [proxy('ok'), proxy('invalid')],
    });
    const sub = ExternalSub(name: 'test', url: 'https://example.test/sub');
    final state =
        AppState(
            core: FixtureCore(),
            transport: MobileHttp(
              clientFactory: () =>
                  MockClient((_) async => http.Response(body, 200)),
            ),
          )
          ..coreReady = true
          ..externalSubs = [sub];
    addTearDown(state.dispose);
    await state.refreshExternalSub(sub.key);
    expect(state.externalSubs.single.outbounds, [proxy('ok')]);
    expect(state.logs.value.single.level, SingBoxLogLevel.warn);
    expect(state.logs.value.single.message, contains('invalid'));
    body = jsonEncode({
      'outbounds': [proxy('invalid')],
    });
    await state.refreshExternalSub(sub.key);
    expect(state.externalSubs.single.outbounds, [proxy('ok')]);
    expect(
      () => SubscriptionParser.parseProfile(
        mixed.replaceFirst('type: socks4a', 'type: unknown'),
      ),
      throwsA(isA<MobileConfigException>()),
    );
  });
}
