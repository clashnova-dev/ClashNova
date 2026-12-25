import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:crypto/crypto.dart';

import 'security.dart';

const maxRuleSets = 32;
const maxJsonRuleSetBytes = 8 * 1024 * 1024;
const maxSrsRuleSetBytes = 32 * 1024 * 1024;

/// A user rule-set stored in the app directory the core can read.
class LocalRuleSet {
  const LocalRuleSet({
    required this.id,
    required this.name,
    required this.tag,
    required this.enabled,
    required this.fileName,
    required this.format,
    required this.source,
    required this.remote,
    required this.size,
    required this.digest,
    required this.updatedAt,
    required this.intervalHours,
    required this.viaProxy,
    required this.action,
  });

  final String id;
  final String name;
  final String tag;
  final bool enabled;

  /// `id.srs` or `id.json` inside the rule-set directory. Never a path.
  final String fileName;

  /// sing-box local format: `binary` or `source`.
  final String format;
  final String source;
  final bool remote;
  final int size;
  final String digest;
  final DateTime updatedAt;
  final int intervalHours;
  final bool viaProxy;

  /// `proxy`, `direct` or `reject`. Ignored when [tag] replaces an existing set.
  final String action;

  LocalRuleSet copyWith({String? fileName, bool? enabled}) => LocalRuleSet(
    id: id,
    name: name,
    tag: tag,
    enabled: enabled ?? this.enabled,
    fileName: fileName ?? this.fileName,
    format: format,
    source: source,
    remote: remote,
    size: size,
    digest: digest,
    updatedAt: updatedAt,
    intervalHours: intervalHours,
    viaProxy: viaProxy,
    action: action,
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'name': name,
    'tag': tag,
    'enabled': enabled,
    'fileName': fileName,
    'format': format,
    'source': source,
    'remote': remote,
    'size': size,
    'digest': digest,
    'updatedAt': updatedAt.toIso8601String(),
    'intervalHours': intervalHours,
    'viaProxy': viaProxy,
    'action': action,
  };
}

final _fileName = RegExp(r'^[a-f0-9]{16}(?:\.part)?\.(srs|json)$');
final _tag = RegExp(r'^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$');
final _digest = RegExp(r'^[a-f0-9]{64}$');

bool safeRuleFileName(String name) => _fileName.hasMatch(name);

List<LocalRuleSet> parseLocalRuleSets(String? raw) {
  if (raw == null || raw.isEmpty) return const [];
  final decoded = jsonDecode(raw);
  if (decoded is! List || decoded.length > maxRuleSets) {
    throw const MobileConfigException('settings.rulesInvalid');
  }
  final ids = <String>{};
  final tags = <String>{};
  final sets = <LocalRuleSet>[];
  for (final item in decoded) {
    if (item is! Map) throw const MobileConfigException('settings.rulesInvalid');
    final set = localRuleSetFromJson(Map<String, dynamic>.from(item));
    if (!ids.add(set.id) || !tags.add(set.tag)) {
      throw const MobileConfigException('settings.rulesDuplicate');
    }
    sets.add(set);
  }
  return sets;
}

LocalRuleSet localRuleSetFromJson(Map<String, dynamic> json) {
  final id = json['id'];
  final name = json['name'];
  final tag = json['tag'];
  final fileName = json['fileName'];
  final format = json['format'];
  final source = json['source'];
  final digest = json['digest'];
  final action = json['action'];
  final size = json['size'];
  final interval = json['intervalHours'];
  final updated = json['updatedAt'];
  if (id is! String ||
      !RegExp(r'^[a-f0-9]{16}$').hasMatch(id) ||
      name is! String ||
      name.trim().isEmpty ||
      name.length > 80 ||
      tag is! String ||
      !_tag.hasMatch(tag) ||
      fileName is! String ||
      !safeRuleFileName(fileName) ||
      fileName.contains('.part.') ||
      !fileName.startsWith(id) ||
      (format != 'binary' && format != 'source') ||
      (format == 'binary' && !fileName.endsWith('.srs')) ||
      (format == 'source' && !fileName.endsWith('.json')) ||
      source is! String ||
      source.length > 2048 ||
      digest is! String ||
      !_digest.hasMatch(digest) ||
      size is! int ||
      size < 1 ||
      size > maxSrsRuleSetBytes ||
      interval is! int ||
      !const {0, 24, 168}.contains(interval) ||
      action is! String ||
      !const {'proxy', 'direct', 'reject'}.contains(action) ||
      json['enabled'] is! bool ||
      json['remote'] is! bool ||
      json['viaProxy'] is! bool ||
      updated is! String) {
    throw const MobileConfigException('settings.rulesInvalid');
  }
  final at = DateTime.tryParse(updated);
  if (at == null) throw const MobileConfigException('settings.rulesInvalid');
  return LocalRuleSet(
    id: id,
    name: name.trim(),
    tag: tag,
    enabled: json['enabled'] as bool,
    fileName: fileName,
    format: format,
    source: source,
    remote: json['remote'] as bool,
    size: size,
    digest: digest,
    updatedAt: at.toUtc(),
    intervalHours: interval,
    viaProxy: json['viaProxy'] as bool,
    action: action,
  );
}

bool ruleSetDue(LocalRuleSet set, DateTime now) =>
    set.enabled &&
    set.remote &&
    set.intervalHours > 0 &&
    !now.isBefore(set.updatedAt.add(Duration(hours: set.intervalHours)));

/// `unsupported` for `.dat` / `.mmdb` and anything that is not a sing-box rule-set.
enum RuleFileKind { srs, json, unsupported }

RuleFileKind classifyRuleFile(String name, List<int> bytes) {
  final lower = name.toLowerCase();
  if (lower.endsWith('.dat') || lower.endsWith('.mmdb')) return RuleFileKind.unsupported;
  if (bytes.length > maxSrsRuleSetBytes) return RuleFileKind.unsupported;
  final srs = bytes.length >= 4 && bytes[0] == 0x53 && bytes[1] == 0x52 && bytes[2] == 0x53;
  if (lower.endsWith('.srs') || srs) {
    if (!srs || bytes.length > maxSrsRuleSetBytes) return RuleFileKind.unsupported;
    return RuleFileKind.srs;
  }
  if (!lower.endsWith('.json') || bytes.length > maxJsonRuleSetBytes) {
    return RuleFileKind.unsupported;
  }
  try {
    final text = utf8.decode(bytes);
    validateRuleSetJson(jsonDecode(text));
    return RuleFileKind.json;
  } catch (_) {
    return RuleFileKind.unsupported;
  }
}

void validateRuleSetJson(Object? decoded) {
  if (decoded is! Map) throw const MobileConfigException('settings.rulesUnsupported');
  final version = decoded['version'];
  final rules = decoded['rules'];
  if (version is! int || version < 1 || version > 3) {
    throw const MobileConfigException('settings.rulesUnsupported');
  }
  if (rules is! List || rules.isEmpty || rules.length > 20000 || rules.any((rule) => rule is! Map)) {
    throw const MobileConfigException('settings.rulesUnsupported');
  }
}

String newRuleSetId() {
  final random = Random.secure();
  return List.generate(8, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
}

/// Write [bytes] into [dir] and return the metadata. The caller validates the
/// file with the core and deletes it if the core rejects it.
LocalRuleSet storeRuleSetFile({
  required Directory dir,
  required List<LocalRuleSet> existing,
  required String name,
  required String tag,
  required String fileLabel,
  required List<int> bytes,
  required String source,
  required bool remote,
  required int intervalHours,
  required bool viaProxy,
  required String action,
  String? replaceId,
  DateTime? now,
}) {
  final trimmed = name.trim();
  final cleanTag = tag.trim();
  if (trimmed.isEmpty || trimmed.length > 80 || !_tag.hasMatch(cleanTag)) {
    throw const MobileConfigException('settings.rulesInvalid');
  }
  if (!const {0, 24, 168}.contains(intervalHours) || !const {'proxy', 'direct', 'reject'}.contains(action)) {
    throw const MobileConfigException('settings.rulesInvalid');
  }
  if (existing.any((set) => set.tag == cleanTag && set.id != replaceId)) {
    throw const MobileConfigException('settings.rulesDuplicate');
  }
  final kind = classifyRuleFile(fileLabel, bytes);
  if (kind == RuleFileKind.unsupported) {
    throw const MobileConfigException('settings.rulesUnsupported');
  }
  if (existing.length >= maxRuleSets && replaceId == null) {
    throw const MobileConfigException('settings.rulesTooLarge');
  }
  final id = replaceId ?? newRuleSetId();
  if (!RegExp(r'^[a-f0-9]{16}$').hasMatch(id)) {
    throw const MobileConfigException('settings.rulesInvalid');
  }
  final ext = kind == RuleFileKind.srs ? 'srs' : 'json';
  // Keep the previous file until the core accepts this one.
  final fileName = '$id.part.$ext';
  File('${dir.path}/$fileName').writeAsBytesSync(bytes, flush: true);
  return LocalRuleSet(
    id: id,
    name: trimmed,
    tag: cleanTag,
    enabled: true,
    fileName: fileName,
    format: kind == RuleFileKind.srs ? 'binary' : 'source',
    source: source.length > 2048 ? source.substring(0, 2048) : source,
    remote: remote,
    size: bytes.length,
    digest: sha256.convert(bytes).toString(),
    updatedAt: (now ?? DateTime.now()).toUtc(),
    intervalHours: intervalHours,
    viaProxy: viaProxy,
    action: action,
  );
}

LocalRuleSet commitRuleSetFile(Directory dir, LocalRuleSet staged) {
  if (!staged.fileName.contains('.part.')) {
    throw const MobileConfigException('settings.rulesInvalid');
  }
  final finalName = staged.fileName.replaceFirst('.part.', '.');
  if (!safeRuleFileName(finalName) || finalName.contains('.part.')) {
    throw const MobileConfigException('settings.rulesInvalid');
  }
  final from = File('${dir.path}/${staged.fileName}');
  final to = File('${dir.path}/$finalName');
  if (to.path != from.path && to.existsSync()) to.deleteSync();
  from.renameSync(to.path);
  final other = finalName.endsWith('.srs')
      ? finalName.replaceFirst(RegExp(r'\.srs$'), '.json')
      : finalName.replaceFirst(RegExp(r'\.json$'), '.srs');
  final leftover = File('${dir.path}/$other');
  if (leftover.existsSync()) leftover.deleteSync();
  return staged.copyWith(fileName: finalName);
}

void discardRuleSetFile(Directory dir, String fileName) {
  if (!safeRuleFileName(fileName)) return;
  final file = File('${dir.path}/$fileName');
  if (file.existsSync()) file.deleteSync();
}

String formatBytes(int size) {
  if (size < 1024) return '$size B';
  if (size < 1024 * 1024) return '${(size / 1024).toStringAsFixed(1)} KB';
  return '${(size / (1024 * 1024)).toStringAsFixed(1)} MB';
}

String suggestTag(String name) {
  final stem = name.split(RegExp(r'[\\/]')).last.replaceAll(RegExp(r'\.[^.]+$'), '');
  final cleaned = stem.replaceAll(RegExp(r'[^A-Za-z0-9_-]'), '-').replaceAll(RegExp(r'-+'), '-');
  final trimmed = cleaned.replaceAll(RegExp(r'^[^A-Za-z0-9_]+'), '');
  if (trimmed.isEmpty) return 'custom';
  return trimmed.length > 64 ? trimmed.substring(0, 64) : trimmed;
}

bool isLeadingRouteRule(Object? rule) {
  if (rule is! Map) return false;
  final action = rule['action'];
  if (action == 'sniff' || action == 'hijack-dns') return true;
  return rule['clash_mode'] is String && rule.length <= 3;
}

/// Replace a rule-set that already uses [LocalRuleSet.tag]. A new tag is
/// inserted after sniffing and the routing-mode rules, so it wins over the
/// subscription's later rules. Missing files are left out.
void applyLocalRuleSets(
  Map<String, dynamic> config,
  List<LocalRuleSet> sets, {
  required String proxyTag,
  required String directTag,
  required String root,
}) {
  if (sets.isEmpty || root.isEmpty) return;
  final route = config['route'] is Map
      ? Map<String, dynamic>.from(config['route'] as Map)
      : <String, dynamic>{};
  config['route'] = route;
  final defs = [
    for (final item in (route['rule_set'] as List? ?? const []))
      if (item is Map) Map<String, dynamic>.from(item),
  ];
  final rules = [
    for (final item in (route['rules'] as List? ?? const [])) item,
  ];
  final extra = <Map<String, dynamic>>[];
  for (final set in sets.where((item) => item.enabled)) {
    if (!safeRuleFileName(set.fileName)) continue;
    final path = '$root/${set.fileName}';
    if (!File(path).existsSync()) continue;
    final definition = {
      'type': 'local',
      'tag': set.tag,
      'format': set.format,
      'path': path,
    };
    final index = defs.indexWhere((item) => item['tag'] == set.tag);
    if (index >= 0) {
      defs[index] = definition;
      continue;
    }
    defs.add(definition);
    extra.add({
      'rule_set': [set.tag],
      if (set.action == 'reject') 'action': 'reject',
      if (set.action == 'direct') 'outbound': directTag,
      if (set.action == 'proxy') 'outbound': proxyTag,
    });
  }
  if (defs.isEmpty && extra.isEmpty) return;
  var at = 0;
  while (at < rules.length && isLeadingRouteRule(rules[at])) {
    at++;
  }
  rules.insertAll(at, extra);
  route['rule_set'] = defs;
  route['rules'] = rules;
}
