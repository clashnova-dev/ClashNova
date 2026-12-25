import 'package:flutter_test/flutter_test.dart';
import 'package:sing_box/sing_box.dart';

void main() {
  const builder = SingBoxConfigBuilder();
  const rules = SingBoxRoutingRules(
    blockedApps: ['com.example.adware'],
    blockedDomains: ['ads.example.com'],
    blockAds: true,
  );
  final node = <String, dynamic>{
    'type': 'socks',
    'tag': 'node',
    'server': '192.0.2.1',
    'server_port': 1080,
  };

  for (final imported in [false, true]) {
    test(
      '${imported ? 'imported' : 'generated'} rules keep adaptive reject protection',
      () {
        final config = imported
            ? builder.apply({
                'outbounds': [node],
                'route': {'final': 'node'},
              }, rules: rules)
            : builder.build([node], rules: rules);
        final route = config['route'] as Map;
        expect(route['auto_detect_interface'], isTrue);
        final reject = (route['rules'] as List)
            .whereType<Map>()
            .where((r) => r['action'] == 'reject')
            .toList();
        expect(reject, hasLength(3));
        for (final rule in reject) {
          expect(rule['no_drop'], isNot(true));
          expect(rule['method'], isNot('drop')); // 普通请求仍快速拒绝，非全局静默丢包。
        }
        expect(reject.any((r) => r['domain_suffix'] is List), isTrue);
        expect(reject.any((r) => r['package_name'] is List), isTrue);
        expect(reject.any((r) => r['rule_set'] is List), isTrue);
      },
    );
  }
}
