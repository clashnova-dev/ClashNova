import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../app_state.dart';
import '../core/node_tls.dart';
import '../theme.dart';
import '../widgets.dart';

class NodeTlsDialog extends StatefulWidget {
  const NodeTlsDialog({
    super.key,
    required this.state,
    required this.sub,
    required this.nodes,
  });
  final AppState state;
  final ExternalSub sub;
  final List<Map<String, dynamic>> nodes;

  @override
  State<NodeTlsDialog> createState() => _NodeTlsDialogState();
}

class _NodeTlsDialogState extends State<NodeTlsDialog> {
  late String tag;
  late TlsOptions draft;
  bool saving = false;
  String? error;

  @override
  void initState() {
    super.initState();
    final selected = widget.state.selectedNodeId;
    select(
      widget.nodes.any((n) => n['tag'] == selected)
          ? selected
          : widget.nodes.first['tag'],
    );
  }

  void select(String value) {
    tag = value;
    draft = {...?widget.sub.tlsOverrides[tag]};
    error = null;
  }

  Future<void> save({bool reset = false}) async {
    if (saving) return;
    setState(() => saving = true);
    final result = await widget.state.saveNodeTls(
      widget.sub,
      tag,
      reset
          ? {}
          : {
              for (final e in draft.entries)
                if (e.value.trim().isNotEmpty) e.key: e.value.trim(),
            },
    );
    if (!mounted) return;
    if (result == null) {
      Navigator.pop(context);
    } else {
      setState(() {
        error = result;
        saving = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = widget.state.t;
    final node = widget.nodes.firstWhere((n) => n['tag'] == tag);
    const choices = {
      'fingerprint': [
        'unsafe',
        'chrome',
        'firefox',
        'safari',
        'edge',
        'ios',
        'android',
      ],
      'fragment': ['off', 'fragment', 'record_fragment'],
      'min': ['1.2', '1.3'],
      'max': ['1.2', '1.3'],
    };
    final texts = {
      'suites': t('tls.suites'),
      'alpn': 'ALPN',
      if (node['transport']?['type'] == 'ws') 'early': 'WS Early Data (B)',
    };
    return AppDialog(
      title: t('tls.title'),
      subtitle: t('tls.next'),
      scrollable: true,
      actions: [
        OutlinedButton(
          onPressed: saving ? null : () => Navigator.pop(context),
          child: Text(t('common.cancel')),
        ),
        FilledButton(
          onPressed: saving ? null : () => save(),
          child: Text(t('common.save')),
        ),
      ],
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          AppSelect<String>(
            value: tag,
            icon: LucideIcons.server,
            sheetTitle: t('nodes.title'),
            height: 44,
            options: [
              for (final n in widget.nodes) AppSelectOption(n['tag'], n['tag']),
            ],
            onChanged: (v) => setState(() => select(v)),
          ),
          const SizedBox(height: 16),
          Divider(color: AppColors.line),
          const SizedBox(height: 16),
          for (final field in choices.entries)
            _Field(
              label: t('tls.${field.key}'),
              child: AppSelect<String>(
                value: draft[field.key] ?? '',
                sheetTitle: t('tls.${field.key}'),
                options: [
                  AppSelectOption('', t('tls.inherit')),
                  for (final value in field.value)
                    AppSelectOption(
                      value,
                      value == 'off'
                          ? t('tls.off')
                          : value == 'unsafe'
                          ? 'Native (unsafe)'
                          : value,
                    ),
                ],
                onChanged: (v) => setState(() => draft[field.key] = v),
              ),
            ),
          for (final field in texts.entries)
            _Field(
              label: field.value,
              child: Semantics(
                label: field.value,
                textField: true,
                child: TextFormField(
                  key: ValueKey((tag, field.key)),
                  initialValue: draft[field.key],
                  onChanged: (v) => draft[field.key] = v,
                  keyboardType: field.key == 'early'
                      ? TextInputType.number
                      : TextInputType.text,
                  style: TextStyle(
                    color: AppColors.strong,
                    fontWeight: FontWeight.w600,
                  ),
                  decoration: InputDecoration(
                    isDense: true,
                    hintText: t('tls.inherit'),
                    hintStyle: TextStyle(
                      color: AppColors.muted,
                      fontWeight: FontWeight.w500,
                    ),
                    contentPadding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 10,
                    ),
                  ),
                ),
              ),
            ),
          if (error != null)
            Container(
              width: double.infinity,
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: AppColors.bad.withValues(alpha: 0.10),
                borderRadius: BorderRadius.circular(AppMetrics.radiusSm),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(LucideIcons.circleAlert, size: 18, color: AppColors.bad),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      error!,
                      style: TextStyle(
                        color: AppColors.bad,
                        fontSize: 13,
                        height: 1.4,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          TextButton.icon(
            onPressed: saving ? null : () => save(reset: true),
            style: TextButton.styleFrom(
              foregroundColor: AppColors.muted,
              minimumSize: const Size(0, 44),
              padding: const EdgeInsets.symmetric(horizontal: 4),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(AppMetrics.radiusBtn),
              ),
            ),
            icon: const Icon(LucideIcons.rotateCcw, size: 16),
            label: Text(t('tls.reset')),
          ),
        ],
      ),
    );
  }
}

/// A small muted caption above a control, shared by the selects and inputs so
/// every row in the form reads the same way.
class _Field extends StatelessWidget {
  const _Field({required this.label, required this.child});
  final String label;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              color: AppColors.muted,
              fontSize: 13,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 6),
          child,
        ],
      ),
    );
  }
}
