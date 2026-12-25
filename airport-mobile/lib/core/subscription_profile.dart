import 'dart:convert';
import 'package:sing_box/sing_box.dart';
import 'local_rule_sets.dart';
import 'security.dart';
import 'node_tls.dart';

typedef Profile = Map<String, dynamic>;

List<Profile> profileNodes(Profile config) =>
    (config['outbounds'] as List? ?? [])
        .whereType<Map>()
        .where(
          (o) => !const {
            'direct',
            'block',
            'dns',
            'selector',
            'urltest',
            'clash-url-test',
            'clash-fallback',
            'clash-load-balance',
          }.contains(o['type']),
        )
        .map((o) => Map<String, dynamic>.from(o))
        .toList();

// 配置保留规则/DNS/策略关系，监听器和控制 API 仍由客户端生成。
Profile validateSubscriptionProfile(Profile input) {
  final config = jsonDecode(jsonEncode(input)) as Profile;
  config.removeWhere(
    (k, v) => !const {
      'outbounds',
      'endpoints',
      'route',
      'dns',
      'http_clients',
    }.contains(k),
  );
  for (final node in (config['outbounds'] as List? ?? []).whereType<Map>()) {
    normalizeTls(node);
  }
  validateProxyOutbounds(profileNodes(config));
  if (utf8.encode(jsonEncode(config)).length > maxSubscriptionBytes) {
    throw const MobileSecurityException('msg.subscriptionTooLarge');
  }
  final outs = (config['outbounds'] as List? ?? [])
      .map((o) => Map<String, dynamic>.from(o as Map))
      .toList();
  final byTag = <String, Profile>{};
  for (final o in outs) {
    final tag = o['tag'];
    if (tag is! String || tag.isEmpty || byTag.containsKey(tag)) {
      throw const MobileConfigException('err.outboundTagEmptyOrDuplicate');
    }
    byTag[tag] = o;
    if (o['type'] == 'dns') throw const MobileConfigException('err.dnsOutboundRemoved');
    if (const {
      'direct',
      'block',
      'selector',
      'urltest',
      'clash-url-test',
      'clash-fallback',
      'clash-load-balance',
    }.contains(o['type'])) {
      const allowed = {
        'type',
        'tag',
        'outbounds',
        'default',
        'interrupt_exist_connections',
        'url',
        'interval',
        'tolerance',
        'idle_timeout',
        'strategy',
        'hash_key',
        'timeout',
        'lazy',
        'disable_udp',
        'expected_status',
      };
      if (o.keys.any((k) => !allowed.contains(k))) {
        throw const MobileConfigException('err.unsupportedMobilePolicyOption');
      }
    }
  }
  final visiting = <String>{}, visited = <String>{};
  void visit(String tag) {
    if (!byTag.containsKey(tag)) throw MobileConfigException('err.unknownOutbound', {'tag': tag});
    if (visiting.contains(tag) || visiting.length >= 64) {
      throw const MobileConfigException('err.policyGroupCycle');
    }
    if (!visited.add(tag)) return;
    visiting.add(tag);
    final o = byTag[tag]!;
    if (o['outbounds'] is List) {
      final members = (o['outbounds'] as List).cast<String>();
      if (members.isEmpty ||
          (o['default'] != null && !members.contains(o['default']))) {
        throw const MobileConfigException('err.policyGroupEmptyOrBadDefault');
      }
      for (final child in members) {
        visit(child);
      }
    }
    if (o['detour'] is String) visit(o['detour']);
    visiting.remove(tag);
  }

  for (final tag in byTag.keys) {
    visit(tag);
  }
  // 规则允许进程路径作为匹配值，但禁止从订阅读取本地文件/执行插件。
  var count = 0;
  void inspect(dynamic value, int depth) {
    if (depth > 32 || ++count > 100000) {
      throw const MobileSecurityException('msg.unsafeSubscription');
    }
    if (value is List) {
      for (final x in value) {
        inspect(x, depth + 1);
      }
    }
    if (value is Map) {
      for (final entry in value.entries) {
        final key = entry.key.toString();
        if ((key.endsWith('_path') ||
                key.endsWith('_paths') ||
                key.endsWith('_file') ||
                key.endsWith('_files') ||
                key.endsWith('_directory')) &&
            !const {'process_path', 'process_path_regex'}.contains(key)) {
          throw const MobileSecurityException('msg.unsafeSubscription');
        }
        if (const {
          'command',
          'script',
          'plugin',
          'plugin_opts',
          'acme',
          'include',
          'certificate_path',
          'key_path',
          'path',
          'directory',
          'netns',
          'output',
        }.contains(key)) {
          // HTTP DNS 的 path 是 URL 路径，规则集的 path 则是本地文件。
          if (!(key == 'path' &&
              const {'https', 'h3'}.contains(value['type']))) {
            throw const MobileSecurityException('msg.unsafeSubscription');
          }
        }
        if (key == 'outbound' &&
            entry.value is String &&
            !byTag.containsKey(entry.value)) {
          throw MobileConfigException('err.ruleUnknownOutbound', {'tag': '${entry.value}'});
        }
        inspect(entry.value, depth + 1);
      }
      if (value['type'] == 'remote') {
        final uri = Uri.tryParse(value['url']?.toString() ?? '');
        if (uri == null ||
            !const {'http', 'https'}.contains(uri.scheme) ||
            uri.host.isEmpty ||
            uri.userInfo.isNotEmpty) {
          throw const MobileSecurityException('msg.unsafeSubscription');
        }
      }
      if (value['type'] == 'local' && value.containsKey('path')) {
        throw const MobileSecurityException('msg.unsafeSubscription');
      }
    }
  }

  inspect(config['route'], 0);
  inspect(config['dns'], 0);
  inspect(config['http_clients'], 0);
  final finalTag = (config['route'] as Map?)?['final'];
  if (finalTag != null && !byTag.containsKey(finalTag)) {
    throw const MobileConfigException('err.finalOutboundMissing');
  }
  if (config['endpoints'] != null) {
    throw const MobileConfigException('err.endpointsUnsupported');
  }
  return config;
}

class MobileProfile {
  MobileProfile(this.config, this.selector, this.autoSelector, this.root);
  final Profile config;
  final String selector, autoSelector, root;

  // 只改变主出口中的 selector 路径，独立媒体组和 urltest 的选择不被覆盖。
  List<(String, String)> select(String tag) {
    final byTag = {
      for (final o in (config['outbounds'] as List).cast<Profile>())
        o['tag'] as String: o,
    };
    List<(String, String)>? path(String current, Set<String> seen) {
      if (current == tag) return [];
      if (!seen.add(current)) return null;
      final group = byTag[current];
      if (group?['type'] != 'selector') return null;
      for (final child in (group!['outbounds'] as List).cast<String>()) {
        final next = path(child, {...seen});
        if (next != null) return [...next, (current, child)];
      }
      return null;
    }

    final changes =
        path(root, {}) ??
        (throw const MobileConfigException('err.nodeNotInMainPolicy'));
    if (!changes.any((step) => step.$1 == selector)) {
      changes.add((selector, tag));
    }
    for (final (group, member) in changes) {
      byTag[group]!['default'] = member;
    }
    return changes;
  }
}

MobileProfile buildMobileProfile(
  Profile source, {
  String? selectedTag,
  SingBoxConfigOptions options = const SingBoxConfigOptions(),
  SingBoxRoutingRules rules = const SingBoxRoutingRules(),
  List<LocalRuleSet> ruleSets = const [],
  String? ruleSetRoot,
  bool dnsHijack = true,
}) {
  final input = validateSubscriptionProfile(source);
  final nodes = profileNodes(input);
  if (nodes.isEmpty) throw const MobileConfigException('err.noUsableNodes');
  final tags = <String>{
    for (final items in [
      input['outbounds'],
      input['dns']?['servers'],
      input['route']?['rule_set'],
      input['http_clients'],
    ])
      if (items is List)
        ...items.whereType<Map>().map((o) => o['tag']).whereType<String>(),
  };
  var prefix = 'clashnova-mobile-';
  var suffix = 0;
  while (tags.any((tag) => tag.startsWith(prefix))) {
    prefix = 'clashnova-mobile-${++suffix}-';
  }
  // 从同一构建器获取平台 TUN/DNS 默认值，使用独立命名空间避免和订阅标签碰撞。
  final generated = SingBoxConfigBuilder(options).build([
    {'type': 'socks', 'tag': 'seed', 'server': '127.0.0.1', 'server_port': 9},
  ]);
  dynamic rename(dynamic v) {
    if (v is String &&
        const {
          'proxy',
          'auto',
          'direct',
          'dns-remote',
          'dns-direct',
          'dns-local',
          'dns-fakeip',
          'tun-in',
          'seed',
        }.contains(v)) {
      return '$prefix$v';
    }
    if (v is List) return v.map(rename).toList();
    // Keep String-keyed maps: `Map.map` would widen them to Map<dynamic, dynamic>,
    // and a later `cfg['dns'] as Map<String, dynamic>` (e.g. the legacy-DNS
    // migration) would then throw when the subscription carries no dns block and
    // cfg['dns'] is the renamed generated one.
    if (v is Map) {
      return <String, dynamic>{
        for (final e in v.entries) e.key.toString(): rename(e.value),
      };
    }
    return v;
  }

  final cfg = Map<String, dynamic>.from(rename(generated) as Map);
  final selector = '${prefix}proxy', auto = '${prefix}auto';
  final nodeTags = nodes.map((o) => o['tag'] as String).toList();
  final originals = (input['outbounds'] as List).cast<Profile>();
  cfg['outbounds'] = [
    {
      'type': 'selector',
      'tag': selector,
      'outbounds': [auto, ...nodeTags],
      'default': auto,
    },
    {
      'type': 'urltest',
      'tag': auto,
      'outbounds': nodeTags,
      'url': 'https://www.gstatic.com/generate_204',
      'interval': '3m',
    },
    {'type': 'direct', 'tag': '${prefix}direct'},
    ...originals,
  ];
  final importedRoute = Map<String, dynamic>.from(input['route'] as Map? ?? {});
  final root =
      (importedRoute['final'] as String?) ??
      ((originals.where((o) => o['type'] == 'selector').firstOrNull?['tag']
              as String?) ??
          selector);
  final generatedRoute = cfg['route'] as Map;
  cfg['route'] = {
    ...generatedRoute,
    ...importedRoute,
    'final': root,
    'auto_detect_interface': true,
    'rules': [
      {'action': 'sniff'},
      {'protocol': 'dns', 'action': 'hijack-dns'},
      {'clash_mode': 'Direct', 'outbound': '${prefix}direct'},
      {'clash_mode': 'Global', 'outbound': selector},
      ...(importedRoute['rules'] as List? ?? []),
    ],
  };
  if (input['dns'] != null) {
    cfg['dns'] = input['dns'];
    final servers = (cfg['dns']['servers'] as List? ?? []);
    if (importedRoute['default_domain_resolver'] == null) {
      if (servers.length == 1) {
        cfg['route']['default_domain_resolver'] = servers.first['tag'];
      } else {
        servers.add({'type': 'local', 'tag': '${prefix}bootstrap'});
        cfg['dns']['servers'] = servers;
        cfg['route']['default_domain_resolver'] = '${prefix}bootstrap';
      }
    }
  }
  if (input['http_clients'] != null) {
    cfg['http_clients'] = input['http_clients'];
  }
  SingBoxDnsServer.migrateLegacyBlock(cfg['dns'] as Profile);
  for (final node in (cfg['outbounds'] as List).cast<Profile>()) {
    // 旧拨号策略改为 resolver 选项，不能直接删掉 IPv4/IPv6 偏好。
    final strategy = node.remove('domain_strategy');
    if (strategy != null && strategy != 'as_is') {
      node['domain_resolver'] ??= {
        'server': cfg['route']['default_domain_resolver'],
        'strategy': strategy,
      };
    }
  }
  // 远程规则集的旧 download_detour（sing-box 1.16 移除）迁移为显式 http_client.detour。
  // 没有 detour 时不注入 http_client：「使用默认出口」在 sing-box 里没有可写的 JSON
  // 字段（default_outbound 是内部字段，json:"-"），省略 http_client 即走默认出口。
  for (final rs in (cfg['route']['rule_set'] as List? ?? []).whereType<Map>()) {
    if (rs['type'] != 'remote') continue;
    final detour = rs.remove('download_detour');
    if (detour == null) continue;
    if (rs['http_client'] != null) {
      throw const MobileConfigException('err.ruleSetDownloadDetourConflict');
    }
    rs['http_client'] = {'detour': detour};
  }
  final profile = MobileProfile(
    SingBoxConfigBuilder(options).apply(cfg, rules: rules),
    selector,
    auto,
    root,
  );
  if (selectedTag != null) profile.select(selectedTag);
  if (ruleSetRoot != null) {
    applyLocalRuleSets(
      profile.config,
      ruleSets,
      proxyTag: selector,
      directTag: '${prefix}direct',
      root: ruleSetRoot,
    );
  }
  _applyDnsHijack(profile.config, enabled: dnsHijack);
  return profile;
}

void _applyDnsHijack(Map<String, dynamic> config, {required bool enabled}) {
  final inbounds = config['inbounds'];
  if (inbounds is List) {
    for (final item in inbounds) {
      if (item is Map && item['type'] == 'tun') {
        item['dns_mode'] = enabled ? 'hijack' : 'disabled';
      }
    }
  }
  if (enabled) return;
  final route = config['route'];
  final rules = route is Map ? route['rules'] : null;
  if (rules is! List) return;
  route['rules'] = [
    for (final rule in rules)
      if (rule is! Map || rule['action'] != 'hijack-dns') rule,
  ];
}
