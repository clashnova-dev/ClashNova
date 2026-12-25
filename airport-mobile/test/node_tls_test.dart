import 'dart:convert';
import 'dart:io';

import 'package:airport_mobile/app_state.dart';
import 'package:airport_mobile/core/security.dart';
import 'package:airport_mobile/core/subscription_parser.dart';
import 'package:airport_mobile/core/subscription_profile.dart';
import 'package:flutter/material.dart';
import 'package:airport_mobile/pages/node_tls_dialog.dart';
import 'package:sing_box/sing_box.dart';
import 'package:flutter_test/flutter_test.dart';

const uuid = '00000000-0000-4000-8000-000000000001';
const suite = 'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256';
const link =
    'vless://$uuid@127.0.0.1:443?type=ws&security=tls&sni=example.com&host=example.com&path=%2Fws%3Fed%3D2048&fp=unsafe&cipherSuites=$suite#Test';
const yaml =
    '''
proxies:
  - name: Test
    type: vless
    server: 127.0.0.1
    port: 443
    uuid: $uuid
    tls: true
    servername: example.com
    client-fingerprint: unsafe
    cipher-suites: [$suite]
    network: ws
    ws-opts:
      path: /ws
      headers: {host: example.com}
      max-early-data: 2048
      early-data-header-name: Sec-WebSocket-Protocol
''';

void main() {
  testWidgets(
    'scroll and select the last of 100 TLS nodes on a compact phone',
    (tester) async {
      tester.view.physicalSize = const Size(360, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final nodes = List.generate(
        100,
        (i) => <String, dynamic>{'tag': 'Test $i'},
      );
      final state = AppState();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: NodeTlsDialog(
              state: state,
              sub: ExternalSub(
                name: 'QA',
                url: 'https://example.test',
                outbounds: nodes,
              ),
              nodes: nodes,
            ),
          ),
        ),
      );
      await tester.tap(find.text('Test 0'));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(
        find.text('Test 99'),
        300,
        scrollable: find
            .descendant(
              of: find.byType(ListView),
              matching: find.byType(Scrollable),
            )
            .last,
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Test 99'));
      await tester.pumpAndSettle();
      expect(find.text('Test 99'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );

  test('custom WS header and cipher suites survive re-export', () {
    final node = SubscriptionParser.parse(
      link.replaceFirst('fp=', 'eh=X-Early&fp='),
    ).single;
    final imported = SubscriptionParser.parse(
      SingBoxShareLink.toLink(node),
    ).single;
    expect(imported['tls']['cipher_suites'], [suite]);
    expect(imported['transport']['early_data_header_name'], 'X-Early');
  });
  test(
    'VLESS share, base64, Clash and mobile runtime agree on TLS and WS',
    () async {
      for (final source in [link, base64.encode(utf8.encode(link)), yaml]) {
        final profile = SubscriptionParser.parseProfile(source);
        final node = profileNodes(profile).single;
        expect(node['tls']['utls'], isNull);
        expect(node['tls']['insecure'], isNot(true));
        expect(node['tls']['cipher_suites'], [suite]);
        expect(node['transport'], {
          'type': 'ws',
          'path': '/ws',
          'headers': {'Host': 'example.com'},
          'max_early_data': 2048,
          'early_data_header_name': 'Sec-WebSocket-Protocol',
        });
        final config = buildMobileProfile(profile).config
          ..['inbounds'] = []
          ..remove('experimental');
        final dir = Platform.environment['CLASHNOVA_MOBILE_FIXTURES'];
        if (dir != null) {
          await File(
            '$dir/vless-ws-tls.json',
          ).writeAsString(jsonEncode(config));
        }
      }
    },
  );
  test('unsupported TLS parameters never fall back to chrome or insecure', () {
    for (final source in [
      link.replaceFirst('security=tls', 'security=reality&pbk=fixture'),
      link.replaceFirst(suite, 'TLS_INVALID'),
      link.replaceFirst('2048', '99999'),
      link.replaceFirst('fp=', 'eh=invalid%0Aheader&fp='),
      link.replaceFirst('fp=', 'finalmask=1&fp='),
    ]) {
      expect(
        () => SubscriptionParser.parseProfile(source),
        throwsA(isA<MobileConfigException>()),
      );
    }
  });
  test(
    'overrides persist separately, survive refresh and reset to provider',
    () {
      final profile = SubscriptionParser.parseProfile(
        yaml.replaceFirst('unsafe', 'chrome'),
      );
      final sub = ExternalSub(
        name: 'one',
        url: 'https://example.test',
        profile: profile,
        outbounds: profileNodes(profile),
        tlsOverrides: const {
          'Test': {
            'fragment': 'record_fragment',
            'fingerprint': 'unsafe',
            'max': '1.2',
            'early': '0',
            'suites': suite,
          },
        },
      );
      final restored = ExternalSub.fromJson(
        jsonDecode(jsonEncode(sub.toJson())),
      );
      final refreshed = restored.copyWith(
        profile: SubscriptionParser.parseProfile(
          yaml.replaceFirst('unsafe', 'safari'),
        ),
      );
      final node = profileNodes(refreshed.effectiveProfile()).single;
      expect(node['tls']['utls'], isNull);
      expect(node['tls']['record_fragment'], true);
      expect(node['tls']['max_version'], '1.2');
      expect(node['transport']['max_early_data'], isNull);
      expect(
        profileNodes(
          refreshed.copyWith(tlsOverrides: {}).effectiveProfile(),
        ).single['tls']['utls']['fingerprint'],
        'safari',
      );
    },
  );
}
