import 'security.dart';

typedef TlsOptions = Map<String, String>;
typedef TlsOverrides = Map<String, TlsOptions>;

Never _unsupported(String detail) =>
    throw MobileConfigException('tls.unsupported', {'detail': detail});

List<String> _list(dynamic value) => (value is List ? value : [value])
    .expand((s) => s.toString().split(RegExp(r'[:,\s]+')))
    .where((s) => s.isNotEmpty)
    .toSet()
    .toList();

final _suite = RegExp(
  r'^TLS_(?:ECDHE_(?:RSA|ECDSA)_WITH_(?:AES_(?:128_CBC_SHA|256_CBC_SHA|128_GCM_SHA256|256_GCM_SHA384)|CHACHA20_POLY1305_SHA256)|AES_128_GCM_SHA256|AES_256_GCM_SHA384|CHACHA20_POLY1305_SHA256)$',
);

void normalizeTls(Map node) {
  if (node['finalmask'] != null) _unsupported('finalmask');
  final ws = node['transport'];
  if (ws is Map && ws['type'] == 'ws') {
    final size = ws['max_early_data'];
    final header = ws['early_data_header_name'];
    if (size != null && (size is! int || size < 0 || size > 65535)) {
      _unsupported('WS Early Data');
    }
    if (header != null &&
        (header is! String || !RegExp(r'^[A-Za-z0-9-]+$').hasMatch(header))) {
      _unsupported('WS header');
    }
  }
  final tls = node['tls'];
  if (tls is! Map) return;
  // unsafe 指原生 ClientHello，绝不能映射为跳过证书验证。
  if (tls['utls']?['fingerprint']?.toString().trim().toLowerCase() ==
      'unsafe') {
    if (tls['reality']?['enabled'] == true) _unsupported('REALITY + unsafe');
    tls.remove('utls');
  }
  final suites =
      tls['cipher_suites'] ?? tls['cipherSuites'] ?? tls['ciphersuites'];
  if (suites != null) {
    final names = _list(suites);
    for (final name in names) {
      if (!_suite.hasMatch(name)) {
        _unsupported(
          RegExp(r'^TLS_[A-Z0-9_]{1,80}$').hasMatch(name)
              ? name
              : 'cipher_suites',
        );
      }
    }
    tls.remove('cipherSuites');
    tls.remove('ciphersuites');
    if (names.isEmpty) {
      tls.remove('cipher_suites');
    } else {
      tls['cipher_suites'] = names;
    }
  }
}

bool canEditTls(Map node) =>
    const {'vless', 'vmess', 'trojan'}.contains(node['type']) &&
    node['tls']?['enabled'] == true &&
    node['tls']?['reality']?['enabled'] != true &&
    const {null, '', 'go'}.contains(node['tls']?['engine']);

void setEarlyData(Map ws, String size, [String? header]) {
  final n = int.tryParse(size);
  if (n == null || n < 0 || n > 65535) _unsupported('WS Early Data');
  if (n == 0) {
    ws.remove('max_early_data');
    ws.remove('early_data_header_name');
  } else {
    ws['max_early_data'] = n;
    ws['early_data_header_name'] =
        header ?? ws['early_data_header_name'] ?? 'Sec-WebSocket-Protocol';
  }
}

// 只修改本次连接的副本，原订阅和同步给其他设备的配置不受影响。
void applyTlsOverrides(Map<String, dynamic> profile, TlsOverrides overrides) {
  for (final node in profile['outbounds'] as List) {
    final opt = overrides[node['tag']];
    if (opt == null || !canEditTls(node)) continue;
    final tls = node['tls'] as Map;
    if (opt['fingerprint'] == 'unsafe') {
      tls.remove('utls');
    } else if (opt['fingerprint'] != null) {
      tls['utls'] = {'enabled': true, 'fingerprint': opt['fingerprint']};
    }
    if (opt['fragment'] != null) {
      tls['fragment'] = opt['fragment'] == 'fragment';
      tls['record_fragment'] = opt['fragment'] == 'record_fragment';
    }
    if (opt['min'] != null) tls['min_version'] = opt['min'];
    if (opt['max'] != null) tls['max_version'] = opt['max'];
    if (tls['min_version'] != null &&
        tls['max_version'] != null &&
        (tls['min_version'] as String).compareTo(tls['max_version']) > 0) {
      _unsupported('TLS min > max');
    }
    if (opt['alpn'] != null) tls['alpn'] = _list(opt['alpn']);
    if (opt['suites'] != null) {
      if (tls['utls']?['enabled'] == true || tls['min_version'] == '1.3') {
        _unsupported('cipher_suites + uTLS / TLS 1.3');
      }
      final suites = _list(opt['suites']);
      if (suites.isEmpty ||
          suites.any((name) => !name.startsWith('TLS_ECDHE_'))) {
        _unsupported('TLS 1.2 cipher_suites');
      }
      tls['cipher_suites'] = suites;
    }
    if (opt['early'] != null && node['transport']?['type'] == 'ws') {
      setEarlyData(node['transport'], opt['early']!);
    }
    normalizeTls(node);
  }
}
