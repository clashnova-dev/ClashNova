import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../app_state.dart';
import '../core/device_bridge.dart';
import '../core/per_app.dart';
import '../theme.dart';

/// Android per-app VPN list, plus a public Wi-Fi login preset.
class PerAppPage extends StatefulWidget {
  const PerAppPage({super.key});

  @override
  State<PerAppPage> createState() => _PerAppPageState();
}

class _PerAppPageState extends State<PerAppPage> {
  final _query = TextEditingController();
  // One icon future per package, shared across rebuilds so scrolling back
  // through the list never refetches over the platform channel.
  final _icons = <String, Future<Uint8List?>>{};
  List<InstalledApp>? _apps;
  PerAppMode _mode = PerAppMode.bypass;
  Set<String> _selected = {};
  bool _wifi = false;
  bool _system = false;
  bool _saving = false;
  bool _ready = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_ready) return;
    final state = AppScope.of(context);
    _mode = state.perAppMode;
    _selected = state.perAppPackages.toSet();
    _wifi = state.publicWifi;
    _ready = true;
    _load();
  }

  Future<void> _load() async {
    final system = _system;
    final apps = await AppScope.of(context).device.apps(system: system);
    // A slower full listing must not overwrite a newer launcher-only one.
    if (!mounted || system != _system) return;
    // Checked apps first, so the current selection is visible at a glance.
    final chosen = Set.of(_selected);
    apps.sort((a, b) {
      final sa = chosen.contains(a.packageName) ? 0 : 1;
      final sb = chosen.contains(b.packageName) ? 0 : 1;
      if (sa != sb) return sa - sb;
      return a.label.toLowerCase().compareTo(b.label.toLowerCase());
    });
    setState(() => _apps = apps);
  }

  Future<Uint8List?> _icon(String packageName) => _icons.putIfAbsent(
        packageName,
        () => AppScope.of(context).device.appIcon(packageName),
      );

  @override
  void dispose() {
    _query.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (_saving) return;
    setState(() => _saving = true);
    await AppScope.of(context).setPerApp(
      mode: _mode,
      packages: _selected.toList()..sort(),
      wifi: _wifi,
    );
    if (mounted) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final t = AppScope.of(context).t;
    final apps = _apps;
    final q = _query.text.trim().toLowerCase();
    final shown = apps
            ?.where((app) => q.isEmpty || app.label.toLowerCase().contains(q) || app.packageName.contains(q))
            .toList() ??
        const <InstalledApp>[];
    return Scaffold(
      appBar: AppBar(
        title: Text(t('settings.perApp')),
        actions: [
          TextButton(
            onPressed: _saving ? null : _save,
            child: Text(t('common.save')),
          ),
        ],
      ),
      body: ListView(
        padding: pageScrollPadding(context, top: 8, bottom: 28),
        children: [
          _card([
            _modeRow(t('settings.perAppBypass'), PerAppMode.bypass),
            _modeRow(t('settings.perAppInclude'), PerAppMode.include),
          ]),
          const SizedBox(height: 12),
          _card([
            _switchRow(
              title: t('settings.perAppWifi'),
              value: _wifi,
              onChanged: (value) => setState(() => _wifi = value),
            ),
            _switchRow(
              title: t('settings.perAppSystem'),
              value: _system,
              onChanged: (value) {
                setState(() {
                  _system = value;
                  _apps = null;
                });
                _load();
              },
            ),
          ]),
          if (_wifi)
            Padding(
              padding: const EdgeInsets.only(top: 8, left: 6, right: 6),
              child: Text(t('settings.perAppAlwaysOn'), style: TextStyle(color: AppColors.fair, fontSize: 12)),
            ),
          const SizedBox(height: 12),
          TextField(
            controller: _query,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(
              hintText: t('settings.perAppSearch'),
              prefixIcon: const Icon(LucideIcons.search, size: 18),
            ),
          ),
          const SizedBox(height: 12),
          Padding(
            padding: const EdgeInsets.only(left: 6, bottom: 8),
            child: Text(
              t('settings.perAppCount', {'n': '${_selected.length}'}),
              style: TextStyle(color: AppColors.muted, fontSize: 13, fontWeight: FontWeight.w600),
            ),
          ),
          if (apps == null)
            _card([for (var i = 0; i < 8; i++) const _SkeletonRow()])
          else if (shown.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 28),
              child: Column(
                children: [
                  Text(t('settings.perAppEmpty'), style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
                  const SizedBox(height: 6),
                  Text(t('settings.perAppEmptyHint'),
                      textAlign: TextAlign.center, style: TextStyle(color: AppColors.muted, fontSize: 13)),
                ],
              ),
            )
          else
            _card([for (final app in shown) _appRow(app)]),
        ],
      ),
    );
  }

  /// Rows in one rounded card, separated by inset hairlines — the same visual
  /// grammar as the settings groups.
  Widget _card(List<Widget> children) {
    return Container(
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: AppColors.card,
        borderRadius: BorderRadius.circular(AppMetrics.radius),
      ),
      child: Column(
        children: [
          for (var i = 0; i < children.length; i++) ...[
            if (i > 0)
              Padding(
                padding: const EdgeInsets.only(left: 60),
                child: Divider(height: 1, color: AppColors.line),
              ),
            children[i],
          ],
        ],
      ),
    );
  }

  Widget _modeRow(String label, PerAppMode mode) {
    final selected = _mode == mode;
    return InkWell(
      onTap: () => setState(() => _mode = mode),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
        child: Row(
          children: [
            Icon(
              selected ? LucideIcons.circleCheck : LucideIcons.circle,
              size: 20,
              color: selected ? AppColors.brand : AppColors.muted,
            ),
            const SizedBox(width: 14),
            Expanded(
              child: Text(
                label,
                style: TextStyle(
                  fontSize: 15,
                  color: selected ? AppColors.brandText : AppColors.ink,
                  fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _switchRow({
    required String title,
    required bool value,
    required ValueChanged<bool> onChanged,
  }) {
    return InkWell(
      onTap: () => onChanged(!value),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        child: Row(
          children: [
            Expanded(
              child: Text(title, style: TextStyle(color: AppColors.ink, fontSize: 15)),
            ),
            const SizedBox(width: 12),
            // Scaled just enough that the control does not dictate the row height.
            SizedBox(
              height: 28,
              child: FittedBox(
                fit: BoxFit.contain,
                child: Switch(value: value, onChanged: onChanged),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _appRow(InstalledApp app) {
    final checked = _selected.contains(app.packageName);
    return InkWell(
      onTap: () => setState(() {
        if (checked) {
          _selected.remove(app.packageName);
        } else {
          _selected.add(app.packageName);
        }
      }),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        child: Row(
          children: [
            _AppIcon(future: _icon(app.packageName)),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(app.label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: AppColors.ink, fontSize: 15)),
                  const SizedBox(height: 2),
                  Text(app.packageName,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: AppColors.muted, fontSize: 12)),
                ],
              ),
            ),
            const SizedBox(width: 12),
            Icon(
              checked ? LucideIcons.squareCheck : LucideIcons.square,
              size: 22,
              color: checked ? AppColors.brand : AppColors.border,
            ),
          ],
        ),
      ),
    );
  }
}

/// 36dp rounded app icon, loaded lazily over the platform channel; falls back
/// to a neutral glyph while loading or when the package has no icon.
class _AppIcon extends StatelessWidget {
  const _AppIcon({required this.future});

  final Future<Uint8List?> future;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: 36,
      height: 36,
      child: FutureBuilder<Uint8List?>(
        future: future,
        builder: (context, snapshot) {
          final bytes = snapshot.data;
          if (bytes == null || bytes.isEmpty) {
            return Container(
              decoration: BoxDecoration(
                color: AppColors.pillBg,
                borderRadius: BorderRadius.circular(AppMetrics.radiusSm),
              ),
              child: Icon(LucideIcons.appWindow, size: 18, color: AppColors.muted),
            );
          }
          return ClipRRect(
            borderRadius: BorderRadius.circular(AppMetrics.radiusSm),
            child: Image.memory(bytes, width: 36, height: 36, gaplessPlayback: true, filterQuality: FilterQuality.medium),
          );
        },
      ),
    );
  }
}

class _SkeletonRow extends StatelessWidget {
  const _SkeletonRow();

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      child: Row(
        children: [
          Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              color: AppColors.line,
              borderRadius: BorderRadius.circular(AppMetrics.radiusSm),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Container(
              height: 14,
              decoration: BoxDecoration(
                color: AppColors.line,
                borderRadius: BorderRadius.circular(4),
              ),
            ),
          ),
          const SizedBox(width: 80),
        ],
      ),
    );
  }
}
