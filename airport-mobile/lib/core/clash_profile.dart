import 'security.dart';
import 'subscription_nodes.dart';
import 'subscription_profile.dart';

// 节点协议仍由既有解析器负责；这里单独保存策略关系和有序规则。
Profile preserveClashProfile(Profile source, List<Profile> nodes, {OnSkippedNode? onSkipped}) {
  final outs = <Profile>[...nodes];
  final excluded = (source['proxies'] as List? ?? [])
      .whereType<Map>()
      .map((p) => p['name']).whereType<String>()
      .toSet();
  final groups = (source['proxy-groups'] as List? ?? []).cast<Map>();
  final tags = {...nodes.map((n) => n['tag']), ...groups.map((g) => g['name'])};
  excluded.removeAll(tags);
  String unique(String base) {
    while (tags.contains(base) || excluded.contains(base)) {
      base += '-x';
    }
    tags.add(base);
    return base;
  }

  final direct = unique('clashnova-direct'), block = unique('clashnova-reject');
  outs.addAll([
    {'type': 'direct', 'tag': direct},
    {'type': 'block', 'tag': block},
  ]);
  String target(String tag) {
    if (tag == 'DIRECT') return direct;
    if (tag == 'REJECT' || tag == 'REJECT-DROP') return block;
    if (!tags.contains(tag) && !excluded.contains(tag)) {
      throw MobileConfigException('err.policyUnknownNode', {'tag': tag});
    }
    return tag;
  }

  for (final group in groups) {
    final kind = group['type'];
    if (!const {
      'select',
      'url-test',
      'fallback',
      'load-balance',
    }.contains(kind)) {
      throw MobileConfigException('err.unsupportedPolicyGroup', {'kind': '$kind'});
    }
    if ((group['use'] as List? ?? []).isNotEmpty) {
      throw const MobileConfigException('err.remoteProxyProviderNotLoaded');
    }
    for (final option in [
      'interface-name',
      'routing-mark',
      'exclude-type',
      if (kind == 'select') ...['disable-udp', 'expected-status'],
    ]) {
      if (group[option] != null && group[option] != false) {
        throw MobileConfigException('err.unsupportedPolicyOption', {'option': option});
      }
    }
    final collected = <String>[
      if (group['include-all'] == true || group['include-all-proxies'] == true) ...[
        ...nodes.map((n) => n['tag'] as String),
        ...excluded,
      ],
    ];
    if (group['filter'] is String) {
      collected.removeWhere((n) => !RegExp(group['filter']).hasMatch(n));
    }
    final members = <String>{
      ...(group['proxies'] as List? ?? []).cast<String>(),
      ...collected,
    }.toList();
    if (group['exclude-filter'] is String) {
      members.removeWhere((n) => RegExp(group['exclude-filter']).hasMatch(n));
    }
    final converted = members.map(target).toList();
    if (converted.isEmpty) throw MobileConfigException('err.emptyPolicyGroup', {'name': '${group['name']}'});
    final options = <String, dynamic>{};
    if (kind != 'select') {
      options['url'] = group['url'] ?? 'https://www.gstatic.com/generate_204';
      if (group['interval'] != null) {
        options['interval'] = '${group['interval']}s';
      }
      if (group['timeout'] != null) {
        options['timeout'] = '${group['timeout']}ms';
      }
      if (group['tolerance'] != null) options['tolerance'] = group['tolerance'];
      options['lazy'] = group['lazy'] ?? true;
      if (group['expected-status'] != null) {
        options['expected_status'] = '${group['expected-status']}';
      }
      if (group['disable-udp'] != null) {
        options['disable_udp'] = group['disable-udp'];
      }
      if (kind == 'load-balance') {
        options['strategy'] = group['strategy'] ?? 'consistent-hashing';
        if (group['hash-key'] != null) options['hash_key'] = group['hash-key'];
      }
    } else if (group['default-selected'] != null) {
      options['default'] = target(group['default-selected']);
    }
    outs.add({
      'type': kind == 'select' ? 'selector' : 'clash-$kind',
      'tag': group['name'],
      'outbounds': converted,
      ...options,
    });
  }
  final rules = <Profile>[], sets = <Profile>[];
  final providers = source['rule-providers'] as Map? ?? {};
  final geo = <String>{};
  Profile condition(String type, String value) {
    const fields = {
      'DOMAIN': 'domain',
      'DOMAIN-SUFFIX': 'domain_suffix',
      'DOMAIN-KEYWORD': 'domain_keyword',
      'DOMAIN-REGEX': 'domain_regex',
      'IP-CIDR': 'ip_cidr',
      'IP-CIDR6': 'ip_cidr',
      'SRC-IP-CIDR': 'source_ip_cidr',
      'SRC-IP-CIDR6': 'source_ip_cidr',
      'PROCESS-NAME': 'process_name',
      'PROCESS-PATH': 'process_path',
      'PROCESS-PATH-REGEX': 'process_path_regex',
      'NETWORK': 'network',
      'DST-PORT': 'port',
      'SRC-PORT': 'source_port',
    };
    if (fields.containsKey(type)) {
      final field = fields[type]!;
      if (field == 'port' || field == 'source_port') {
        final number = int.tryParse(value);
        if (number != null && number > 0 && number < 65536) {
          return {
            field: [number],
          };
        }
        if (RegExp(r'^\d+-\d+$').hasMatch(value)) {
          return {
            '${field}_range': [value.replaceAll('-', ':')],
          };
        }
        throw MobileConfigException('err.invalidPortRule', {'value': value});
      }
      return {
        field: [value],
      };
    }
    if (type == 'GEOIP' || type == 'GEOSITE') {
      if (type == 'GEOIP' && value.toLowerCase() == 'private') {
        return {'ip_is_private': true};
      }
      if (!RegExp(r'^[a-zA-Z0-9@!_-]+$').hasMatch(value)) {
        throw const MobileConfigException('err.invalidGeoRule');
      }
      final tag = '${type.toLowerCase()}-${value.toLowerCase()}';
      if (geo.add(tag)) {
        sets.add({
          'type': 'remote',
          'tag': tag,
          'format': 'binary',
          'url':
              'https://raw.githubusercontent.com/SagerNet/sing-${type.toLowerCase()}/rule-set/$tag.srs',
        });
      }
      return {
        'rule_set': [tag],
      };
    }
    if (type == 'RULE-SET') {
      if (!providers.containsKey(value)) {
        throw MobileConfigException('err.ruleProviderNotFound', {'value': value});
      }
      return {
        'rule_set': [value],
      };
    }
    throw MobileConfigException('err.unsupportedRule', {'type': type});
  }

  for (final entry in providers.entries) {
    final p = entry.value as Map;
    if (p['payload'] is! List) {
      throw const MobileConfigException('err.remoteRuleProviderNotLoaded');
    }
    final behavior = p['behavior'] ?? 'classical';
    final entries = <Profile>[];
    for (final raw in p['payload'] as List) {
      final line = raw.toString().trim();
      if (line.isEmpty || line.startsWith('#')) continue;
      if (behavior == 'domain') {
        entries.add(
          line.startsWith('+.') || line.startsWith('.')
              ? {
                  'domain_suffix': [line.replaceFirst(RegExp(r'^\+?\.'), '')],
                }
              : {
                  'domain': [line],
                },
        );
      } else if (behavior == 'ipcidr') {
        entries.add({
          'ip_cidr': [line],
        });
      } else {
        final parts = line.split(',');
        if (parts.length < 2) throw const MobileConfigException('err.invalidRuleProvider');
        entries.add(condition(parts[0], parts[1]));
      }
    }
    sets.add({'type': 'inline', 'tag': entry.key, 'rules': entries});
  }
  for (final line in (source['rules'] as List? ?? [])) {
    final parts = line.toString().split(',').map((p) => p.trim()).toList();
    if (parts.length < 2) throw const MobileConfigException('err.invalidSubscriptionRule');
    final finalRule = const {'MATCH', 'FINAL'}.contains(parts[0]);
    if (!finalRule && parts.length < 3) throw const MobileConfigException('err.invalidSubscriptionRule');
    if (parts.skip(finalRule ? 2 : 3).any((flag) => flag != 'no-resolve')) {
      throw const MobileConfigException('err.unsupportedSubscriptionRuleOption');
    }
    final destination = target(parts[finalRule ? 1 : 2]);
    if (!finalRule &&
        const {'IP-CIDR', 'IP-CIDR6', 'GEOIP', 'RULE-SET'}.contains(parts[0]) &&
        !parts.contains('no-resolve')) {
      rules.add({
        'action': 'resolve',
        'inbound': ['clashnova-clash-resolve'],
      });
    }
    rules.add({
      if (!finalRule) ...condition(parts[0], parts[1]),
      if (destination == block) 'action': 'reject' else 'outbound': destination,
    });
  }
  // MATCH 保持在原位置，后续规则不能被提到前面；主 selector 仅用于节点切换。
  final root =
      rules
          .where((r) => r.length == 1 && r['outbound'] != null)
          .firstOrNull?['outbound'] ??
      groups.firstOrNull?['name'] ??
      nodes.firstOrNull?['tag'];
  final config = <String,dynamic>{
    'outbounds': outs,
    'route': {
      'rules': rules,
      if (root != null) 'final': root,
      if (sets.isNotEmpty) 'rule_set': sets,
    },
  };
  pruneSubscription(config,excluded,onSkipped);
  return validateSubscriptionProfile(config);
}
