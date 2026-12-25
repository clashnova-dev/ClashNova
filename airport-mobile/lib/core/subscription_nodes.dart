import 'dart:convert';

import 'package:sing_box/sing_box.dart';

import 'security.dart';
import 'subscription_profile.dart';
import 'node_tls.dart';

typedef OnSkippedNode = void Function(String tag, String reason);

// 只清理由已知失效节点引起的悬空引用；不能把规则拼写错误或空策略误当作坏节点。
void pruneSubscription(
  Profile config,
  Set<String> removed,
  OnSkippedNode? onSkipped,
) {
  if (removed.isEmpty) return;
  final outs = (config['outbounds'] as List).cast<Profile>();
  final direct = outs
      .where((o) => o['type'] == 'direct')
      .map((o) => o['tag'])
      .toSet();
  int previous;
  do {
    previous = removed.length;
    for (final o in outs) {
      final tag = o['tag'] as String;
      if (removed.contains(tag)) continue;
      if (removed.contains(o['detour'])) {
        removed.add(tag);
        onSkipped?.call(tag, 'unavailable detour');
      }
      final members = o['outbounds'];
      if (members is! List || !members.any(removed.contains)) continue;
      final lostDefault = removed.contains(o['default'] ?? members.first);
      members.removeWhere(removed.contains);
      if (removed.contains(o['default'])) o.remove('default');
      // 原来选择的是代理时，不能因清理而自动切到 DIRECT。
      final next = members.where((n) => !direct.contains(n)).firstOrNull;
      if (members.isEmpty || (lostDefault && next == null)) {
        removed.add(tag);
      } else if (lostDefault &&
          o['type'] == 'selector' &&
          direct.contains(members.first)) {
        o['default'] = next;
      }
    }
  } while (removed.length != previous);
  outs.removeWhere((o) => removed.contains(o['tag']));
  if (profileNodes(config).isEmpty) {
    throw const MobileConfigException('err.noUsableNodes');
  }
  final route = config['route'];
  if (route == null) return;
  // 原地拒绝，避免删除匹配条件后落入后面的直连规则。
  for (final rule in (route['rules'] as List? ?? []).whereType<Map>()) {
    if (removed.contains(rule['outbound'])) {
      rule.remove('outbound');
      rule['action'] = 'reject';
    }
  }
  if (removed.contains(route['final'])) {
    outs.add({'tag': route['final'], 'type': 'block'});
  }
}

Profile filterSubscription(Profile config, OnSkippedNode? onSkipped) {
  final skipped = <String>{};
  final tags = <String>{};
  MobileConfigException? first;
  for (final node in profileNodes(config)) {
    final tag = node['tag'];
    if (tag is! String || tag.isEmpty || !tags.add(tag)) {
      throw const MobileConfigException('err.outboundTagEmptyOrDuplicate');
    }
    String? reason;
    if (!supportedProxyTypes.contains(node['type'])) {
      reason = 'unsupported type';
    } else if (node['server_port'] != null &&
        (node['server_port'] is! int ||
            node['server_port'] < 1 ||
            node['server_port'] > 65535)) {
      reason = 'invalid server_port';
    } else {
      try {
        normalizeTls(node);
      } on MobileConfigException catch (e) {
        reason = e.params?['detail'] ?? e.key;
        first ??= e;
      } on TypeError {
        reason = 'invalid TLS parameters';
      }
    }
    if (reason != null) {
      skipped.add(tag);
      onSkipped?.call(tag, reason);
    }
  }
  if (first != null && skipped.length == tags.length) throw first;
  pruneSubscription(config, skipped, onSkipped);
  return validateSubscriptionProfile(config);
}

// 先整体校验。只有 libbox 明确报告配置错误时才二分复查独立节点，系统错误直接返回。
Future<Profile> checkSubscription(
  Profile source,
  Future<void> Function(Profile) validate,
  OnSkippedNode? onSkipped,
) async {
  try {
    await validate(source);
    return source;
  } on SingBoxConfigException {
    final leaves = profileNodes(source);
    final nodes = leaves
        .where((n) => n['detour'] == null && n['domain_resolver'] == null)
        .toList();
    if (leaves.length < 2 || nodes.isEmpty) rethrow;
    final bad = <String>{};
    var budget = 96;
    Future<void> check(List<Profile> batch) async {
      if (--budget < 0) return;
      try {
        await validate({'outbounds': batch});
      } on SingBoxConfigException {
        if (batch.length == 1) {
          bad.add(batch.single['tag'] as String);
        } else {
          final mid = batch.length ~/ 2;
          await check(batch.sublist(0, mid));
          await check(batch.sublist(mid));
        }
      }
    }

    await check(nodes);
    if (budget < 0 || bad.isEmpty || bad.length == leaves.length) rethrow;
    final result = jsonDecode(jsonEncode(source)) as Profile;
    final removed = {...bad};
    pruneSubscription(result, removed, onSkipped);
    await validate(result);
    for (final tag in bad) {
      onSkipped?.call(tag, 'libbox validation failed');
    }
    return result;
  }
}
