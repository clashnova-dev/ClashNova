import 'dart:convert';

import 'package:sing_box/sing_box.dart';
import 'package:yaml/yaml.dart';
import 'security.dart';
import 'node_tls.dart';
import 'subscription_profile.dart';
import 'subscription_nodes.dart';
import 'clash_profile.dart';

/// Turns raw subscription content into sing-box outbound objects.
///
/// Delegates most formats to the plugin's [SingBoxShareLink.parseSubscription]
/// (sing-box config JSON, a JSON array of outbounds, SIP008, and share links —
/// plain or base64, i.e. the Shadowrocket / v2rayN / NekoBox style). The one
/// thing the plugin explicitly does not handle is **Clash YAML**, so this layer
/// detects a Clash document and converts its `proxies:` into sing-box outbounds
/// before handing anything over.
///
/// parse 保留旧的节点解析 API；实际导入使用 loadProfile/parseProfile，
/// 保存完整规则和策略组，无法保留语义时明确报错，不静默退化成节点列表。
abstract final class SubscriptionParser {
  // 失效地址可能返回含有分享链接的导航页，必须先于 YAML 和链接解析拒绝。
  static void _validateSource(String content) {
    validateSubscriptionSize(content);
    if (RegExp(
      r'^\s*<(?:!doctype\s+html|html|head|body)\b',
      caseSensitive: false,
    ).hasMatch(content)) {
      throw const MobileConfigException('msg.subscriptionPage');
    }
  }

  /// 完整配置入口；不能用节点列表替代规则/策略组后再保存。
  static Map<String, dynamic> parseProfile(
    String content, {
    OnSkippedNode? onSkipped,
  }) {
    _validateSource(content);
    final trimmed = content.replaceAll('\uFEFF', '').trim();
    if (trimmed.startsWith('{')) {
      final value = jsonDecode(trimmed);
      if (value is Map && value['proxies'] is List) {
        return _clashProfile(value.cast<String, dynamic>(), onSkipped);
      }
      if (value is Map && value['outbounds'] is List) {
        return filterSubscription(Map<String, dynamic>.from(value), onSkipped);
      }
    }
    if (_looksLikeClash(trimmed)) {
      final source = (_plain(loadYaml(trimmed)) as Map).cast<String, dynamic>();
      return _clashProfile(source, onSkipped);
    }
    final nodes = parse(content, onSkipped: onSkipped);
    if (nodes.isEmpty) throw const MobileConfigException('err.noUsableNodes');
    return validateSubscriptionProfile({'outbounds': nodes});
  }

  /// provider 在导入/刷新时展开并随完整配置缓存，重启无需重新下载。
  static Future<Map<String, dynamic>> loadProfile(
    String content,
    Future<String> Function(String url, Map<String, String> headers) fetch, {
    OnSkippedNode? onSkipped,
  }) async {
    _validateSource(content);
    dynamic value;
    try {
      value = _plain(loadYaml(content));
    } catch (_) {
      return parseProfile(content, onSkipped: onSkipped);
    }
    if (value is! Map ||
        (!value.containsKey('proxy-providers') &&
            !value.containsKey('rule-providers'))) {
      if (value is Map && value['proxies'] is List) {
        return _clashProfile(value.cast<String, dynamic>(), onSkipped);
      }
      return parseProfile(content, onSkipped: onSkipped);
    }
    final source = value.cast<String, dynamic>();
    final proxyProviders = source['proxy-providers'] as Map? ?? {};
    final ruleProviders = source['rule-providers'] as Map? ?? {};
    // 与桌面端一致：完整规则订阅会超过 32 个 provider，下载体积仍由后面的字节上限约束。
    if (proxyProviders.length + ruleProviders.length > 128) {
      throw const MobileSecurityException('msg.subscriptionTooLarge');
    }
    var total = content.length;
    Future<dynamic> payload(Map p) async {
      if (p['payload'] != null) return p['payload'];
      if (p['type'] != 'http' || p['url'] is! String) {
        throw const MobileConfigException('err.providerUnsupportedSource');
      }
      final headers = <String, String>{};
      for (final entry in (p['header'] as Map? ?? {}).entries) {
        final raw = entry.value;
        headers[entry.key.toString()] = raw is List
            ? raw.join(', ')
            : raw.toString();
      }
      final body = await fetch(p['url'], headers);
      _validateSource(body);
      total += body.length;
      if (total > maxSubscriptionBytes) {
        throw const MobileSecurityException('msg.subscriptionTooLarge');
      }
      if (p['format'] == 'mrs' || p['format'] == 'binary') {
        throw const MobileConfigException('err.providerBinaryUnsupported');
      }
      if (p['format'] == 'text') {
        return body
            .split(RegExp(r'\r?\n'))
            .where((l) => l.trim().isNotEmpty && !l.trim().startsWith('#'))
            .toList();
      }
      final parsed = _plain(loadYaml(body));
      return parsed is Map ? (parsed['payload'] ?? parsed['proxies']) : parsed;
    }

    final providerNames = <String, List<String>>{};
    final proxies = <dynamic>[...(source['proxies'] as List? ?? [])];
    for (final entry in proxyProviders.entries) {
      final data = await payload(entry.value as Map);
      if (data is! List) {
        throw const MobileConfigException('err.invalidProxyProvider');
      }
      final named = data.whereType<Map>().where((n) => n['name'] is String);
      proxies.addAll(named);
      providerNames[entry.key.toString()] = named
          .map((n) => n['name'] as String)
          .toList();
    }
    source['proxies'] = proxies;
    for (final group in (source['proxy-groups'] as List? ?? []).cast<Map>()) {
      final uses =
          group['include-all'] == true || group['include-all-providers'] == true
          ? providerNames.keys.toList()
          : (group['use'] as List? ?? []).cast<String>();
      final names = <String>[
        ...(group['proxies'] as List? ?? []).cast<String>(),
      ];
      for (final name in uses) {
        if (!providerNames.containsKey(name)) {
          throw MobileConfigException('err.proxyProviderNotFound', {
            'name': name,
          });
        }
        names.addAll(
          providerNames[name]!.where(
            (n) =>
                group['filter'] is! String ||
                RegExp(group['filter']).hasMatch(n),
          ),
        );
      }
      group['proxies'] = names.toSet().toList();
      group.remove('use');
    }
    for (final p in ruleProviders.values.cast<Map>()) {
      p['payload'] = await payload(p);
    }
    source.remove('proxy-providers');
    return _clashProfile(source, onSkipped);
  }

  /// Parse [content] into outbound objects (ready for
  /// `SingBoxConfigBuilder` / `connect`). Returns an empty list when nothing
  /// usable is found.
  static List<Map<String, dynamic>> parse(
    String content, {
    OnSkippedNode? onSkipped,
  }) {
    _validateSource(content);
    final trimmed = content.trim();
    if (trimmed.isEmpty) return const [];

    if (_looksLikeClash(trimmed)) {
      final root = _plain(loadYaml(trimmed));
      if (root is! Map) return [];
      final clash = _parseClash(root, onSkipped);
      if (clash.isNotEmpty) {
        validateProxyOutbounds(clash);
        return clash;
      }
      // Fall through: a `proxies:`-less YAML or an all-unsupported list still
      // gets a chance at the generic parser below.
    }

    try {
      final outbounds = SingBoxShareLink.parseSubscription(
        content,
        onSkipped: onSkipped,
      ).map((o) => o.json).toList();
      if (outbounds.isEmpty) return [];
      return profileNodes(
        filterSubscription({'outbounds': outbounds}, onSkipped),
      );
    } on UnsupportedLinkOption catch (e) {
      throw MobileConfigException('tls.unsupported', {'detail': e.name});
    } on MobileConfigException {
      rethrow;
    } on MobileSecurityException {
      rethrow;
    } catch (_) {
      return const [];
    }
  }

  /// Heuristic: a Clash document is YAML (not JSON) with a `proxies:` block.
  static bool _looksLikeClash(String s) {
    if (s.startsWith('{') || s.startsWith('[')) return false; // JSON
    // A base64 blob is a single run without a YAML mapping colon.
    final hasProxiesKey = RegExp(
      r'^\s*proxies\s*:',
      multiLine: true,
    ).hasMatch(s);
    return hasProxiesKey;
  }

  static Profile _clashProfile(Profile source, OnSkippedNode? onSkipped) {
    final nodes = _parseClash(source, onSkipped);
    if (nodes.isEmpty) throw const MobileConfigException('err.noUsableNodes');
    return preserveClashProfile(source, nodes, onSkipped: onSkipped);
  }

  static List<Profile> _parseClash(Map root, OnSkippedNode? onSkipped) {
    final proxies = root['proxies'];
    if (proxies is! List) return const [];
    if (proxies.length > maxProxyNodes) {
      throw const MobileSecurityException('msg.subscriptionTooLarge');
    }
    final seen = <String>{};
    final result = <Profile>[];
    MobileConfigException? first;
    for (final raw in proxies.whereType<Map>()) {
      final name = raw['name']?.toString() ?? 'proxy';
      try {
        final ob = _clashProxyToOutbound(raw.cast<String, dynamic>());
        if (ob == null) {
          onSkipped?.call(name, 'unsupported type or invalid endpoint');
          continue;
        }
        if (raw['finalmask'] != null) {
          throw const MobileConfigException('tls.unsupported', {
            'detail': 'finalmask',
          });
        }
        normalizeTls(ob);
        ob['tag'] = _uniqueTag(name, seen);
        result.add(ob);
      } on MobileConfigException catch (e) {
        first ??= e;
        onSkipped?.call(name, e.params?['detail'] ?? e.key);
      } on TypeError {
        onSkipped?.call(name, 'invalid parameters');
      } on FormatException {
        onSkipped?.call(name, 'invalid parameters');
      }
    }
    if (result.isEmpty && first != null) throw first;
    return result;
  }

  static String _uniqueTag(String base, Set<String> seen) {
    final name = base.trim().isEmpty ? 'proxy' : base.trim();
    if (seen.add(name)) return name;
    var i = 2;
    while (!seen.add('$name ($i)')) {
      i++;
    }
    return '$name ($i)';
  }

  /// Convert one Clash proxy map into a sing-box outbound, or null if the type
  /// is not supported.
  static Map<String, dynamic>? _clashProxyToOutbound(Map<String, dynamic> m) {
    final type = (m['type'] ?? '').toString().toLowerCase();
    final name = (m['name'] ?? '').toString();
    final server = (m['server'] ?? '').toString();
    final port = _int(m['port']);
    if (server.trim().isEmpty || port == null || port < 1 || port > 65535) {
      return null;
    }

    Map<String, dynamic> base() => {
      'tag': name,
      'server': server,
      'server_port': port,
    };

    switch (type) {
      case 'ss':
      case 'shadowsocks':
        final o = base()
          ..['type'] = 'shadowsocks'
          ..['method'] = (m['cipher'] ?? '').toString()
          ..['password'] = (m['password'] ?? '').toString();
        _applyPlugin(o, m);
        return o;
      case 'trojan':
        final o = base()
          ..['type'] = 'trojan'
          ..['password'] = (m['password'] ?? '').toString();
        _applyTls(o, m, defaultOn: true);
        _applyTransport(o, m);
        return o;
      case 'vmess':
        final o = base()
          ..['type'] = 'vmess'
          ..['uuid'] = (m['uuid'] ?? '').toString()
          ..['alter_id'] = _int(m['alterId']) ?? 0
          ..['security'] = (m['cipher'] ?? 'auto').toString();
        _applyTls(o, m, defaultOn: m['tls'] == true);
        _applyTransport(o, m);
        return o;
      case 'vless':
        final o = base()
          ..['type'] = 'vless'
          ..['uuid'] = (m['uuid'] ?? '').toString();
        final flow = (m['flow'] ?? '').toString();
        if (flow.isNotEmpty) o['flow'] = flow;
        _applyTls(o, m, defaultOn: m['tls'] == true);
        _applyTransport(o, m);
        return o;
      case 'hysteria2':
      case 'hy2':
        final o = base()
          ..['type'] = 'hysteria2'
          ..['password'] = (m['password'] ?? m['auth'] ?? '').toString();
        final obfs = m['obfs'];
        if (obfs != null && obfs.toString().isNotEmpty) {
          o['obfs'] = {
            'type': obfs.toString(),
            'password': (m['obfs-password'] ?? '').toString(),
          };
        }
        _applyTls(o, m, defaultOn: true);
        return o;
      case 'tuic':
        final o = base()
          ..['type'] = 'tuic'
          ..['uuid'] = (m['uuid'] ?? '').toString()
          ..['password'] = (m['password'] ?? '').toString();
        final cc = (m['congestion-controller'] ?? '').toString();
        if (cc.isNotEmpty) o['congestion_control'] = cc;
        _applyTls(o, m, defaultOn: true);
        return o;
      case 'socks4':
      case 'socks4a':
        if (m['tls'] == true) return null;
        return {
          ...base(),
          'type': 'socks',
          'version': type.substring(5),
          'network': 'tcp',
          if (m['username'] != null) 'username': m['username'].toString(),
        };
      case 'socks5':
      case 'socks':
        final o = base()..['type'] = m['tls'] == true ? 'socks-tls' : 'socks';
        if (m['tls'] == true) _applyTls(o, m, defaultOn: true);
        if (m['username'] != null) o['username'] = m['username'].toString();
        if (m['password'] != null) o['password'] = m['password'].toString();
        return o;
      case 'http':
      case 'https':
        final o = base()..['type'] = 'http';
        if (m['username'] != null) o['username'] = m['username'].toString();
        if (m['password'] != null) o['password'] = m['password'].toString();
        if (type == 'https' || m['tls'] == true) {
          _applyTls(o, m, defaultOn: true);
        }
        return o;
      default:
        return null;
    }
  }

  /// Shadowsocks obfs / v2ray-plugin, expressed as a sing-box plugin string.
  static void _applyPlugin(Map<String, dynamic> o, Map<String, dynamic> m) {
    final plugin = (m['plugin'] ?? '').toString();
    if (plugin.isEmpty) return;
    final opts = _plain(m['plugin-opts']);
    if (plugin == 'obfs' && opts is Map) {
      final mode = (opts['mode'] ?? 'http').toString();
      final host = (opts['host'] ?? '').toString();
      o['plugin'] = 'obfs-local';
      o['plugin_opts'] = 'obfs=$mode${host.isEmpty ? '' : ';obfs-host=$host'}';
    } else if ((plugin == 'v2ray-plugin') && opts is Map) {
      final mode = (opts['mode'] ?? 'websocket').toString();
      final host = (opts['host'] ?? '').toString();
      final path = (opts['path'] ?? '').toString();
      final tls = opts['tls'] == true;
      o['plugin'] = 'v2ray-plugin';
      o['plugin_opts'] = [
        'mode=$mode',
        if (tls) 'tls',
        if (host.isNotEmpty) 'host=$host',
        if (path.isNotEmpty) 'path=$path',
      ].join(';');
    }
  }

  static void _applyTls(
    Map<String, dynamic> o,
    Map<String, dynamic> m, {
    required bool defaultOn,
  }) {
    final on = m['tls'] == true || defaultOn;
    if (!on) return;
    final tls = <String, dynamic>{'enabled': true};
    final sni = (m['servername'] ?? m['sni'] ?? m['server'] ?? '').toString();
    if (sni.isNotEmpty) tls['server_name'] = sni;
    if (m['skip-cert-verify'] == true) tls['insecure'] = true;
    final alpn = _plain(m['alpn']);
    if (alpn is List && alpn.isNotEmpty) {
      tls['alpn'] = alpn.map((e) => e.toString()).toList();
    }
    final suites =
        m['cipher-suites'] ??
        m['cipherSuites'] ??
        m['cipher_suites'] ??
        m['ciphersuites'];
    if (suites != null) tls['cipher_suites'] = suites;
    final fp = (m['client-fingerprint'] ?? '').toString();
    if (fp.isNotEmpty) tls['utls'] = {'enabled': true, 'fingerprint': fp};
    final reality = _plain(m['reality-opts']);
    if (reality is Map) {
      tls['reality'] = {
        'enabled': true,
        'public_key': (reality['public-key'] ?? '').toString(),
        'short_id': (reality['short-id'] ?? '').toString(),
      };
      tls['utls'] ??= {
        'enabled': true,
        'fingerprint': fp.isEmpty ? 'chrome' : fp,
      };
    }
    o['tls'] = tls;
  }

  static void _applyTransport(Map<String, dynamic> o, Map<String, dynamic> m) {
    final network = (m['network'] ?? '').toString();
    final net = o['type'] == 'vless'
        ? normalizeVlessNetwork(network)
        : network.trim().toLowerCase();
    switch (net) {
      case 'ws':
        final ws = _plain(m['ws-opts']) as Map? ?? {};
        final headers = _plain(ws['headers'] ?? m['ws-headers']);
        final host = headers is Map
            ? headers['Host'] ?? headers['host']
            : m['host'];
        final early = ws['max-early-data']?.toString();
        final header = ws['early-data-header-name']?.toString();
        final transport = buildTransport(
          network: 'ws',
          link: '',
          host: host?.toString(),
          path: (ws['path'] ?? m['ws-path'])?.toString(),
          earlyData: early,
          earlyHeader: header,
        )!;
        if (early != null) setEarlyData(transport, early, header);
        o['transport'] = transport;
        break;
      case 'grpc':
        final t = <String, dynamic>{'type': 'grpc'};
        final g = _plain(m['grpc-opts']);
        if (g is Map && g['grpc-service-name'] != null) {
          t['service_name'] = g['grpc-service-name'].toString();
        }
        o['transport'] = t;
        break;
      case 'h2':
      case 'http':
        final t = <String, dynamic>{'type': 'http'};
        final h = _plain(m['h2-opts'] ?? m['http-opts']);
        if (h is Map) {
          final path = h['path'];
          if (path is List && path.isNotEmpty) {
            t['path'] = path.first.toString();
          } else if (path != null) {
            t['path'] = path.toString();
          }
          final host = h['host'] ?? h['Host'];
          if (host is List) {
            t['host'] = host.map((e) => e.toString()).toList();
          } else if (host != null) {
            t['host'] = [host.toString()];
          }
        }
        o['transport'] = t;
        break;
      case '':
      case 'tcp':
      case 'raw':
        break;
      case 'httpupgrade':
      case 'quic':
        o['transport'] = buildTransport(
          network: net,
          link: '',
          host: m['host']?.toString(),
          path: m['path']?.toString(),
        );
        break;
      default:
        throw const MobileConfigException('tls.unsupported', {
          'detail': 'transport',
        });
    }
  }

  static int? _int(Object? v) {
    if (v is int) return v;
    if (v is num && v.isFinite && v == v.truncate()) return v.toInt();
    return int.tryParse(v?.toString() ?? '');
  }

  /// Recursively convert YAML nodes (YamlMap/YamlList) into plain Dart
  /// Map/List/scalars so the rest of the converter is YAML-agnostic.
  static Object? _plain(Object? node) {
    var visited = 0;
    Object? walk(Object? value, int depth) {
      if (depth > 32 || ++visited > 100000) {
        throw const MobileSecurityException('msg.unsafeSubscription');
      }
      if (value is YamlMap) {
        return value.map((k, v) {
          // REALITY short-id 是十六进制字符串。YAML 可能把前导零或 1e 数字读成数值。
          if (k == 'short-id' && v is num) {
            return MapEntry(k.toString(), value.nodes[k]!.span.text);
          }
          return MapEntry(k.toString(), walk(v, depth + 1));
        });
      }
      if (value is YamlList) {
        return value.map((v) => walk(v, depth + 1)).toList();
      }
      if (value is YamlScalar) return value.value;
      return value;
    }

    return walk(node, 0);
  }
}

/// A test seam: re-export JSON helpers if callers want to inspect results.
String encodeOutbounds(List<Map<String, dynamic>> outbounds) =>
    jsonEncode(outbounds);
