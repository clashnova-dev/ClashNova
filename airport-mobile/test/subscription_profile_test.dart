import 'dart:convert';
import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:airport_mobile/core/security.dart';
import 'package:airport_mobile/core/subscription_parser.dart';
import 'package:airport_mobile/core/subscription_profile.dart';
import 'package:airport_mobile/app_state.dart';

Map<String, dynamic> node(String tag) => {
  'type': 'socks',
  'tag': tag,
  'server': '127.0.0.1',
  'server_port': 9,
};
Map<String, dynamic> fixture() => {
  'outbounds': [
    node('proxy'),
    node('B'),
    {
      'type': 'selector',
      'tag': 'Region',
      'outbounds': ['proxy', 'B'],
      'default': 'proxy',
    },
    {
      'type': 'selector',
      'tag': 'Main',
      'outbounds': ['Region'],
      'default': 'Region',
    },
    {
      'type': 'selector',
      'tag': 'Media',
      'outbounds': ['proxy', 'B'],
      'default': 'proxy',
    },
  ],
  'dns': {
    'servers': [
      {'type': 'local', 'tag': 'local'},
    ],
    'final': 'local',
  },
  'route': {
    'final': 'Main',
    'rules': [
      {
        'domain': ['media.test'],
        'outbound': 'Media',
      },
      {
        'domain': ['deny.test'],
        'action': 'reject',
      },
    ],
  },
};

void main() {
  test('完整配置、独立策略和顺序在序列化/重启恢复后保留，旧缓存可读取', () {
    final input = fixture();
    final parsed = SubscriptionParser.parseProfile(jsonEncode(input));
    final sub = ExternalSub(
      name: 'test',
      url: 'https://example.test/sub',
      profile: parsed,
      outbounds: profileNodes(parsed),
    );
    final restored = ExternalSub.fromJson(jsonDecode(jsonEncode(sub.toJson())));
    expect(restored.profile, parsed);
    expect(restored.nodeCount, 2);
    expect(
      ExternalSub.fromJson({
        'name': 'old',
        'url': 'url',
        'outbounds': [node('A')],
      }).profile,
      isNull,
    );
    final built = buildMobileProfile(restored.profile!, selectedTag: 'B');
    final outs = {for (final o in built.config['outbounds']) o['tag']: o};
    expect(outs['Region']['default'], 'B');
    expect(outs['Main']['default'], 'Region');
    expect(outs['Media']['default'], 'proxy');
    expect(outs['proxy']['server_port'], 9);
    expect(
      (built.config['route']['rules'] as List).reversed
          .take(2)
          .toList()
          .reversed
          .toList(),
      input['route']['rules'],
    );
    expect(input['outbounds'][2]['default'], 'proxy', reason: '不修改订阅源副本');
  });
  test('拒绝悬空引用、循环引用、本地文件、空组', () {
    for (final outs in [
      [
        node('A'),
        {
          'type': 'selector',
          'tag': 'X',
          'outbounds': ['missing'],
        },
      ],
      [
        node('A'),
        {
          'type': 'selector',
          'tag': 'X',
          'outbounds': ['Y'],
        },
        {
          'type': 'selector',
          'tag': 'Y',
          'outbounds': ['X'],
        },
      ],
      [
        node('A'),
        {'type': 'selector', 'tag': 'X', 'outbounds': []},
      ],
    ]) {
      expect(
        () => validateSubscriptionProfile({'outbounds': outs}),
        throwsA(isA<MobileConfigException>()),
      );
    }
    expect(
      () => validateSubscriptionProfile({
        'outbounds': [node('A')],
        'route': {
          'rule_set': [
            {'type': 'local', 'tag': 'x', 'path': '/private/file'},
          ],
        },
      }),
      throwsException,
    );
  });
  test('Clash select/url-test/fallback/load-balance 与 MATCH 原序保留', () {
    final parsed = SubscriptionParser.parseProfile(
      jsonEncode({
        'proxies': [
          {'name': 'A', 'type': 'socks5', 'server': '127.0.0.1', 'port': 9},
        ],
        'proxy-groups': [
          for (final type in ['select', 'url-test', 'fallback', 'load-balance'])
            {
              'name': type,
              'type': type,
              'proxies': ['A', 'DIRECT'],
            },
        ],
        'rules': [
          'DOMAIN,deny.test,REJECT',
          'DOMAIN-SUFFIX,media.test,load-balance',
          'MATCH,select',
          'DOMAIN,after.test,DIRECT',
        ],
      }),
    );
    expect(
      (parsed['outbounds'] as List)
          .where((o) => o['type'] == 'clash-fallback')
          .length,
      1,
    );
    final rules = parsed['route']['rules'];
    expect(rules[0]['action'], 'reject');
    expect(rules[2], {'outbound': 'select'});
    expect(rules[3]['domain'], ['after.test']);
  });
  test('远程 provider 展开后离线配置包含节点、内联规则和策略组', () async {
    var calls = 0;
    final raw = jsonEncode({
      'proxy-providers': {
        'nodes': {'type': 'http', 'url': 'https://example.test/nodes'},
      },
      'rule-providers': {
        'ads': {
          'type': 'http',
          'url': 'https://example.test/rules',
          'behavior': 'domain',
        },
      },
      'proxy-groups': [
        {
          'name': 'Main',
          'type': 'select',
          'use': ['nodes'],
        },
      ],
      'rules': ['RULE-SET,ads,REJECT', 'MATCH,Main'],
    });
    final parsed = await SubscriptionParser.loadProfile(raw, (
      url,
      headers,
    ) async {
      calls++;
      return url.endsWith('nodes')
          ? 'proxies:\n  - {name: A, type: socks5, server: 127.0.0.1, port: 9}'
          : 'payload:\n  - +.ads.test';
    });
    expect(calls, 2);
    expect(profileNodes(parsed).length, 1);
    expect(parsed['route']['rule_set'][0]['rules'], [
      {
        'domain_suffix': ['ads.test'],
      },
    ]);
    expect(SubscriptionParser.parseProfile(jsonEncode(parsed)), parsed);
  });
  test('33 个规则集合可以导入', () async {
    final providers = {
      for (var i = 0; i < 33; i++)
        'r$i': {
          'type': 'inline',
          'behavior': 'domain',
          'payload': ['rule$i.test'],
        },
    };
    final raw = jsonEncode({
      'proxies': [
        {'name': 'A', 'type': 'socks5', 'server': '127.0.0.1', 'port': 9},
      ],
      'proxy-groups': [
        {
          'name': 'Main',
          'type': 'select',
          'proxies': ['A'],
        },
      ],
      'rule-providers': providers,
      'rules': [
        for (final name in providers.keys) 'RULE-SET,$name,Main',
        'MATCH,Main',
      ],
    });
    final parsed = await SubscriptionParser.loadProfile(
      raw,
      (url, headers) async => fail('inline providers must not download'),
    );
    expect((parsed['route']['rule_set'] as List).length, 33);
  });
  test('新内核实际 check + run 验证移动完整配置和四类 DNS 兼容输入', () async {
    final binary = File(
      '../airport-client/src-tauri/binaries/airport-core-aarch64-apple-darwin',
    ).absolute.path;
    if (!File(binary).existsSync()) {
      markTestSkipped('先运行 prepare-sidecars.py');
      return;
    }
    final dir = await Directory.systemTemp.createTemp('nova-mobile-profile-');
    try {
      for (final variant in [
        'baseline',
        'cache',
        'strategy',
        'address',
        'empty',
      ]) {
        final source = fixture();
        if (variant == 'cache') source['dns']['independent_cache'] = true;
        if (variant == 'strategy') {
          source['dns']['rules'] = [
            {
              'domain': ['example.test'],
              'server': 'local',
              'strategy': 'ipv4_only',
            },
          ];
        }
        if (variant == 'address') {
          source['dns']['rules'] = [
            {
              'ip_cidr': ['10.0.0.0/8'],
              'server': 'local',
            },
          ];
        }
        if (variant == 'empty') {
          source['route']['rule_set'] = [
            {
              'type': 'inline',
              'tag': 'geo',
              'rules': [
                {
                  'ip_cidr': ['10.0.0.0/8'],
                },
              ],
            },
          ];
          source['dns']['rules'] = [
            {
              'rule_set': ['geo'],
              'rule_set_ip_cidr_accept_empty': true,
              'server': 'local',
            },
          ];
        }
        final config = buildMobileProfile(source).config
          ..['inbounds'] = []
          ..remove('experimental');
        // 可交给真正的 libbox 上下文复测，不能只依赖桌面包装内核的兼容逻辑。
        final nativeFixtures = Platform.environment['CLASHNOVA_MOBILE_FIXTURES'];
        if (nativeFixtures != null) {
          await Directory(nativeFixtures).create(recursive: true);
          await File('$nativeFixtures/$variant.json').writeAsString(jsonEncode(config));
        }
        final file = File('${dir.path}/$variant.json');
        await file.writeAsString(jsonEncode(config));
        final check = await Process.run(binary, ['check', '-c', file.path]);
        expect(check.exitCode, 0, reason: '$variant ${check.stderr}');
        final marker = File('${dir.path}/$variant.ready');
        final process = await Process.start(
          binary,
          ['run', '-c', file.path],
          environment: {
            'CLASHNOVA_READY_FILE': marker.path,
            'CLASHNOVA_READY_TOKEN': 'ready',
          },
        );
        final errors = process.stderr.transform(utf8.decoder).join();
        process.stdout.drain<void>();
        try {
          for (var i = 0; i < 100 && !await marker.exists(); i++) {
            await Future<void>.delayed(const Duration(milliseconds: 20));
          }
          expect(
            await marker.exists(),
            isTrue,
            reason: '$variant failed to start',
          );
        } finally {
          process.kill();
          await process.exitCode.timeout(const Duration(seconds: 5));
          await errors;
        }
      }
    } finally {
      await dir.delete(recursive: true);
    }
  });
}
