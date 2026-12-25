import 'package:flutter_test/flutter_test.dart';
import 'package:sing_box/sing_box.dart';

// sing-box 1.14 移除了旧版 dns.servers 写法（`{"address": ...}`）。导入为旧内核写的
// 完整配置时，SingBoxConfigBuilder.apply 需把它迁移到新格式，否则内核启动即报
// "legacy DNS server formats ... removed"。
void main() {
  test('apply 把导入配置里的旧版 dns.servers 迁移到 sing-box 1.14 新格式', () {
    final config = <String, dynamic>{
      'outbounds': [
        {
          'type': 'shadowsocks',
          'tag': 'node',
          'server': '1.2.3.4',
          'server_port': 443,
          'method': 'aes-128-gcm',
          'password': 'x',
        },
      ],
      'dns': {
        'servers': [
          {'tag': 'local', 'address': '223.5.5.5'},
          {'tag': 'remote', 'address': 'https://1.1.1.1/dns-query', 'detour': 'select'},
          {'tag': 'fakeip', 'address': 'fakeip'},
          {'tag': 'rc', 'address': 'rcode://refused'},
        ],
        'rules': [
          {
            'query_type': ['A', 'AAAA'],
            'server': 'fakeip',
          },
        ],
        'fakeip': {
          'enabled': true,
          'inet4_range': '198.18.0.0/15',
          'inet6_range': '2001:2::/48',
        },
      },
    };

    final result = const SingBoxConfigBuilder().apply(config);
    final dns = result['dns'] as Map<String, dynamic>;

    expect(dns.containsKey('fakeip'), isFalse, reason: '顶层 fakeip 块应被移除');
    expect(dns['servers'], [
      {'type': 'udp', 'tag': 'local', 'server': '223.5.5.5'},
      // IP DoH：默认 /dns-query 路径省略，带 detour，无需 domain_resolver。
      {'type': 'https', 'tag': 'remote', 'server': '1.1.1.1', 'detour': 'select'},
      // 折叠顶层 fakeip 块的 inet 范围。
      {
        'type': 'fakeip',
        'tag': 'fakeip',
        'inet4_range': '198.18.0.0/15',
        'inet6_range': '2001:2::/48',
      },
      // rcode:// 无 1.14 对应，被丢弃。
    ]);
    // dns.rules 的 server 标签引用保持不变。
    expect(dns['rules'], [
      {
        'query_type': ['A', 'AAAA'],
        'server': 'fakeip',
      },
    ]);
  });

  test('已是新格式的 dns 不被改动', () {
    final config = <String, dynamic>{
      'outbounds': [
        {'type': 'direct', 'tag': 'node'},
      ],
      'dns': {
        'servers': [
          {'type': 'https', 'tag': 'cf', 'server': '1.1.1.1'},
        ],
        'final': 'cf',
      },
    };
    final result = const SingBoxConfigBuilder().apply(config);
    final dns = result['dns'] as Map<String, dynamic>;
    expect(dns['servers'], [
      {'type': 'https', 'tag': 'cf', 'server': '1.1.1.1'},
    ]);
    expect(dns['final'], 'cf');
  });
}
