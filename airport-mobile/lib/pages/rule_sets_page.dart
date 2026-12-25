import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../app_state.dart';
import '../core/app_update.dart';
import '../core/local_rule_sets.dart';
import '../core/security.dart';
import '../theme.dart';

class RuleSetsPage extends StatelessWidget {
  const RuleSetsPage({super.key});

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final t = state.t;
    final sets = state.ruleSets;
    return Scaffold(
      appBar: AppBar(title: Text(t('settings.rules'))),
      body: ListView(
        padding: pageScrollPadding(context, top: 8, bottom: 28),
        children: [
          Text(t('settings.rulesEmptyHint'), style: TextStyle(color: AppColors.muted, fontSize: 13)),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const RuleSetFormPage())),
            icon: const Icon(LucideIcons.link, size: 18),
            label: Text(t('settings.rulesAddUrl')),
          ),
          const SizedBox(height: 8),
          OutlinedButton.icon(
            onPressed: () => _pickFile(context),
            icon: const Icon(LucideIcons.fileUp, size: 18),
            label: Text(t('settings.rulesAddFile')),
          ),
          const SizedBox(height: 16),
          if (sets.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 24),
              child: Text(t('settings.rulesEmpty'), textAlign: TextAlign.center, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
            )
          else
            for (final set in sets) _RuleRow(set: set),
        ],
      ),
    );
  }

  Future<void> _pickFile(BuildContext context) async {
    final file = await FilePicker.pickFile(
      type: FileType.custom,
      allowedExtensions: const ['srs', 'json', 'dat', 'mmdb'],
    );
    if (file == null || !context.mounted) return;
    final bytes = await file.readAsBytes();
    if (!context.mounted) return;
    await Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => RuleSetFormPage(fileLabel: file.name, bytes: bytes),
    ));
  }
}

class _RuleRow extends StatelessWidget {
  const _RuleRow({required this.set});
  final LocalRuleSet set;

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final t = state.t;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(set.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.ink, fontSize: 15, fontWeight: FontWeight.w600)),
              ),
              Switch(
                value: set.enabled,
                onChanged: state.busy ? null : (value) => state.setRuleSetEnabled(set.id, value),
              ),
            ],
          ),
          Text(
            '${set.tag} · ${formatBytes(set.size)}',
            style: TextStyle(color: AppColors.muted, fontSize: 12),
          ),
          const SizedBox(height: 4),
          Row(
            children: [
              if (set.remote)
                TextButton(
                  onPressed: state.busy ? null : () => _run(context, () => state.refreshRuleSet(set.id)),
                  child: Text(t('settings.rulesUpdate')),
                ),
              TextButton(
                onPressed: state.busy ? null : () => _run(context, () => state.removeRuleSet(set.id)),
                child: Text(t('settings.rulesReset')),
              ),
            ],
          ),
          Divider(height: 1, color: AppColors.line),
        ],
      ),
    );
  }

  Future<void> _run(BuildContext context, Future<void> Function() action) async {
    try {
      await action();
    } catch (error) {
      if (!context.mounted) return;
      final state = AppScope.of(context);
      final message = error is MobileConfigException
          ? state.t(error.key, error.params)
          : error is MobileSecurityException
              ? state.t(error.key)
              : state.t('settings.rulesApplyFailed');
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
    }
  }
}

class RuleSetFormPage extends StatefulWidget {
  const RuleSetFormPage({super.key, this.fileLabel, this.bytes});

  /// Set when the bytes already came from a local file.
  final String? fileLabel;
  final List<int>? bytes;

  @override
  State<RuleSetFormPage> createState() => _RuleSetFormPageState();
}

class _RuleSetFormPageState extends State<RuleSetFormPage> {
  late final TextEditingController _name;
  late final TextEditingController _tag;
  late final TextEditingController _url;
  String _action = 'proxy';
  int _interval = 0;
  bool _viaProxy = false;
  bool _saving = false;
  String? _error;

  bool get _fromFile => widget.bytes != null;

  @override
  void initState() {
    super.initState();
    final label = widget.fileLabel ?? '';
    _name = TextEditingController(text: label.replaceAll(RegExp(r'\.[^.]+$'), ''));
    _tag = TextEditingController(text: label.isEmpty ? '' : suggestTag(label));
    _url = TextEditingController();
  }

  @override
  void dispose() {
    _name.dispose();
    _tag.dispose();
    _url.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final state = AppScope.of(context);
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      var bytes = widget.bytes;
      var label = widget.fileLabel ?? '';
      var source = label;
      var remote = false;
      if (!_fromFile) {
        final uri = httpsUrl(_url.text);
        if (uri == null) throw const MobileConfigException('settings.rulesBadUrl');
        label = uri.pathSegments.isEmpty ? 'rules.srs' : uri.pathSegments.last;
        source = uri.toString();
        remote = true;
        bytes = await state.fetchRuleSet(uri, viaProxy: _viaProxy);
        if (_tag.text.trim().isEmpty) _tag.text = suggestTag(label);
        if (_name.text.trim().isEmpty) _name.text = suggestTag(label);
      }
      await state.addRuleSet(
        name: _name.text,
        tag: _tag.text,
        fileLabel: label,
        bytes: bytes!,
        source: source,
        remote: remote,
        intervalHours: remote ? _interval : 0,
        viaProxy: _viaProxy,
        action: _action,
      );
      if (mounted) Navigator.of(context).pop();
    } catch (error) {
      if (!mounted) return;
      final t = AppScope.of(context).t;
      setState(() {
        _error = error is MobileConfigException
            ? t(error.key, error.params)
            : error is MobileSecurityException
                ? t(error.key)
                : t('settings.rulesApplyFailed');
      });
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = AppScope.of(context).t;
    return Scaffold(
      appBar: AppBar(title: Text(t(_fromFile ? 'settings.rulesAddFile' : 'settings.rulesAddUrl'))),
      body: ListView(
        padding: pageScrollPadding(context, top: 8, bottom: 28),
        children: [
          if (!_fromFile) ...[
            TextField(controller: _url, decoration: InputDecoration(labelText: t('settings.rulesUrl'))),
            const SizedBox(height: 12),
          ],
          TextField(controller: _name, decoration: InputDecoration(labelText: t('settings.rulesName'))),
          const SizedBox(height: 12),
          TextField(controller: _tag, decoration: InputDecoration(labelText: t('settings.rulesTag'))),
          const SizedBox(height: 16),
          Text(t('settings.rulesAction'), style: TextStyle(color: AppColors.muted, fontSize: 13)),
          for (final action in const ['proxy', 'direct', 'reject'])
            _Option(
              label: t('settings.rules${action[0].toUpperCase()}${action.substring(1)}'),
              selected: _action == action,
              onTap: () => setState(() => _action = action),
            ),
          if (!_fromFile) ...[
            Text(t('settings.rulesInterval'), style: TextStyle(color: AppColors.muted, fontSize: 13)),
            for (final hours in const [0, 24, 168])
              _Option(
                label: t(hours == 0 ? 'settings.rulesManual' : hours == 24 ? 'settings.rulesDaily' : 'settings.rulesWeekly'),
                selected: _interval == hours,
                onTap: () => setState(() => _interval = hours),
              ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(t('settings.rulesViaProxy'), style: TextStyle(color: AppColors.ink, fontSize: 15)),
              value: _viaProxy,
              onChanged: (value) => setState(() => _viaProxy = value),
            ),
          ],
          if (_error != null) ...[
            const SizedBox(height: 8),
            Text(_error!, style: TextStyle(color: AppColors.bad, fontSize: 13)),
          ],
          const SizedBox(height: 12),
          FilledButton(onPressed: _saving ? null : _save, child: Text(t('common.save'))),
        ],
      ),
    );
  }
}

class _Option extends StatelessWidget {
  const _Option({required this.label, required this.selected, required this.onTap});

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Row(
          children: [
            Expanded(
              child: Text(
                label,
                style: TextStyle(
                  color: selected ? AppColors.brandText : AppColors.ink,
                  fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                ),
              ),
            ),
            if (selected) Icon(LucideIcons.circleCheck, size: 18, color: AppColors.brand),
          ],
        ),
      ),
    );
  }
}
