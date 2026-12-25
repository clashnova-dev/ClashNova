import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_svg/flutter_svg.dart';
import 'package:url_launcher/url_launcher.dart';

import '../app_state.dart';
import '../core/tun_settings.dart';
import '../env.dart';
import '../i18n.dart';
import '../theme.dart';
import '../widgets.dart';
import 'app_update_page.dart';
import 'chain_page.dart';
import 'help_page.dart';
import 'nodes_page.dart';
import 'per_app_page.dart';
import 'rule_sets_page.dart';
import 'subscriptions_page.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

/// Open an external About-page link (repository, chat group) in the browser.
void _openUrl(String url) {
  final uri = Uri.tryParse(url);
  if (uri != null &&
      const {'https', 'tg'}.contains(uri.scheme) &&
      uri.host.isNotEmpty && uri.userInfo.isEmpty &&
      url.length <= 8192 && !RegExp(r'[\x00-\x1f\x7f]').hasMatch(url)) {
    launchUrl(uri, mode: LaunchMode.externalApplication).ignore();
  }
}

/// A brand mark (GitHub / X / Telegram), tinted to match the other row icons.
Widget _brandIcon(String asset) => SvgPicture.asset(
      asset,
      width: 20,
      height: 20,
      colorFilter: ColorFilter.mode(AppColors.brand, BlendMode.srcIn),
    );

class SettingsPage extends StatelessWidget {
  const SettingsPage({super.key});

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final t = state.t;
    final subCount = state.subscriptions.length + state.externalSubs.length;

    return Scaffold(
      appBar: AppBar(title: Text(t('settings.title'))),
      body: ListView(
        padding: pageScrollPadding(context, top: 8, bottom: 28),
        children: [
          if (AppEnv.enableLogin) ...[
            _Group(label: t('settings.account'), children: [
              _Row(
                icon: LucideIcons.circleUserRound,
                title: t('settings.accountRow'),
                value: state.loggedIn ? state.email : t('settings.localMode'),
                trailing: Pill(state.loggedIn ? t('settings.loggedIn') : t('settings.local'),
                    color: state.loggedIn ? AppColors.good : AppColors.idle),
              ),
              _Row(icon: LucideIcons.server, title: t('settings.controlPanel'), value: state.baseUrl),
            ]),
            const SizedBox(height: 18),
          ],
          _Group(label: t('settings.proxy'), children: [
            _Row(
              icon: LucideIcons.route,
              title: t('settings.routeMode'),
              value: state.modeLabel(state.currentMode),
              onTap: () => _showModePicker(context, state),
            ),
            _Row(
              icon: LucideIcons.layers,
              title: t('settings.node'),
              value: state.activeNodes.isEmpty ? t('common.none') : state.currentNodeLabel,
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const NodesPage()),
              ),
            ),
            _Row(
              icon: LucideIcons.link,
              title: t('chain.title'),
              value: state.chainActive ? state.chainSummary : t('chain.off'),
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const ChainPage()),
              ),
            ),
            _Row(
              icon: LucideIcons.rss,
              title: t('settings.subscription'),
              value: t('settings.subCount', {'n': '$subCount'}),
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const SubscriptionsPage()),
              ),
            ),
            if (defaultTargetPlatform == TargetPlatform.android)
              _Row(
                icon: LucideIcons.appWindow,
                title: t('settings.perApp'),
                value: state.perAppPackages.isEmpty && !state.publicWifi
                    ? t('settings.allApps')
                    : t('settings.perAppCount', {'n': '${state.perAppPackages.length}'}),
                onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const PerAppPage())),
              ),
            _Row(
              icon: LucideIcons.waypoints,
              title: t('settings.network'),
              value: state.tunStack,
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const NetworkPage()),
              ),
            ),
          ]),
          const SizedBox(height: 18),
          _Group(label: t('settings.general'), children: [
            _Row(
              icon: LucideIcons.sunMoon,
              title: t('settings.theme'),
              value: _themeLabel(t, state.themeMode.value),
              onTap: () => _showThemePicker(context, state),
            ),
            _Row(
              icon: LucideIcons.languages,
              title: t('settings.language'),
              value: _langLabel(t, state.language),
              onTap: () => _showLanguagePicker(context, state),
            ),
            if (defaultTargetPlatform == TargetPlatform.android)
              _Row(
                icon: LucideIcons.download,
                title: t('settings.update'),
                value: state.availableUpdate == null
                    ? 'v${AppEnv.appVersion}'
                    : state.t('settings.updateAvailable', {'version': state.availableUpdate!.version}),
                onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const AppUpdatePage())),
              ),
            _Row(
              icon: LucideIcons.info,
              title: t('settings.about'),
              value: 'v${AppEnv.appVersion}',
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const AboutPage()),
              ),
            ),
          ]),
          if (AppEnv.enableLogin) ...[
            const SizedBox(height: 20),
            OutlinedButton.icon(
              onPressed: state.busy ? null : () async {
                if (await state.logout() && context.mounted) {
                  Navigator.of(context).popUntil((r) => r.isFirst);
                }
              },
              style: OutlinedButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
                foregroundColor: AppColors.bad,
                side: BorderSide(color: AppColors.border),
              ),
              icon: const Icon(LucideIcons.logOut),
              label: Text(state.loggedIn ? t('settings.logout') : t('settings.logoutLocal')),
            ),
          ],
        ],
      ),
    );
  }

  String _langLabel(String Function(String, [Map<String, String>?]) t, AppLanguage l) =>
      switch (l) {
        AppLanguage.system => t('lang.system'),
        AppLanguage.zh => t('lang.zh'),
        AppLanguage.en => t('lang.en'),
        AppLanguage.ja => '日本語',
        AppLanguage.ko => '한국어',
        AppLanguage.de => 'Deutsch',
        AppLanguage.fr => 'Français',
        AppLanguage.ru => 'Русский',
      };

  String _themeLabel(String Function(String, [Map<String, String>?]) t, ThemeMode m) =>
      switch (m) {
        ThemeMode.system => t('theme.system'),
        ThemeMode.light => t('theme.light'),
        ThemeMode.dark => t('theme.dark'),
      };

  void _showThemePicker(BuildContext context, AppState state) {
    final t = state.t;
    _showSheet(
      context,
      title: t('theme.title'),
      children: [
        for (final m in ThemeMode.values)
          _PickerOption(
            label: _themeLabel(t, m),
            desc: '',
            selected: state.themeMode.value == m,
            onTap: () {
              state.setThemeMode(m);
              Navigator.of(context).pop();
            },
          ),
      ],
    );
  }

  void _showModePicker(BuildContext context, AppState state) {
    final t = state.t;
    _showSheet(
      context,
      title: t('settings.routeMode'),
      children: [
        for (final mode in AppState.modeOrder)
          _PickerOption(
            label: state.modeLabel(mode),
            desc: t('mode.${mode.toLowerCase()}Desc'),
            selected: state.currentMode == mode,
            onTap: () {
              state.setMode(mode);
              Navigator.of(context).pop();
            },
          ),
      ],
    );
  }

  void _showLanguagePicker(BuildContext context, AppState state) {
    final t = state.t;
    _showSheet(
      context,
      title: t('lang.title'),
      children: [
        for (final l in AppLanguage.values)
          _PickerOption(
            label: _langLabel(t, l),
            desc: '',
            selected: state.language == l,
            onTap: () {
              state.setLanguage(l);
              Navigator.of(context).pop();
            },
          ),
      ],
    );
  }

  void _showSheet(BuildContext context, {required String title, required List<Widget> children}) {
    _showOptionSheet(context, title: title, children: children);
  }
}

void _showOptionSheet(BuildContext context, {required String title, required List<Widget> children}) {
  showModalBottomSheet<void>(
      context: context,
      backgroundColor: AppColors.sheet,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Center(
                child: Container(
                  width: 36,
                  height: 4,
                  margin: const EdgeInsets.only(bottom: 10),
                  decoration:
                      BoxDecoration(color: AppColors.line, borderRadius: BorderRadius.circular(2)),
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(8, 4, 8, 8),
                child: Text(title,
                    style: TextStyle(
                        fontWeight: FontWeight.w700, fontSize: 17, color: AppColors.ink)),
              ),
              Flexible(
                child: SingleChildScrollView(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: children,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
}

/// 网络设置：协议栈、MTU 和隧道开关。从设置页点「网络」进入。
class NetworkPage extends StatelessWidget {
  const NetworkPage({super.key});

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final t = state.t;
    return Scaffold(
      appBar: AppBar(title: Text(t('settings.network'))),
      body: ListView(
        padding: pageScrollPadding(context, top: 8, bottom: 28),
        children: [
          _GroupBody(children: [
            _Row(
              icon: LucideIcons.waypoints,
              title: t('settings.tunStack'),
              value: state.tunStack,
              onTap: () => _showTunStack(context, state),
            ),
            _Row(
              icon: LucideIcons.gauge,
              title: t('settings.mtu'),
              value: '${state.tunMtu}',
              onTap: () => _editMtu(context, state),
            ),
            _switch(LucideIcons.globe, t('settings.ipv6'), state.tunIpv6, state.setTunIpv6),
            _switch(LucideIcons.shield, t('settings.dnsHijack'), state.dnsHijack, state.setDnsHijack),
            _switch(LucideIcons.refreshCw, t('settings.recoverNetwork'), state.recoverNetwork, state.setRecoverNetwork),
            _switch(LucideIcons.network, t('settings.bypassLan'), state.bypassLan, state.setBypassLan),
            if (defaultTargetPlatform == TargetPlatform.android) _AlwaysOnVpnRow(state: state),
            _Row(
              icon: LucideIcons.listFilter,
              title: t('settings.rules'),
              value: t('settings.subCount', {'n': '${state.ruleSets.length}'}),
              onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const RuleSetsPage())),
            ),
          ]),
        ],
      ),
    );
  }

  Future<void> _editMtu(BuildContext context, AppState state) async {
    final next = await showDialog<int>(
      context: context,
      builder: (context) => _MtuDialog(initial: state.tunMtu),
    );
    if (next != null) await state.setTunMtu(next);
  }

  void _showTunStack(BuildContext context, AppState state) {
    const stacks = ['sing-tun', 'mixed', 'system', 'gvisor'];
    const labels = ['sing-tun', 'Mixed', 'System', 'gVisor'];
    _showOptionSheet(
      context,
      title: state.t('settings.tunStack'),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
          child: Text(state.t('settings.tunStackHelp'), style: TextStyle(color: AppColors.muted, fontSize: 13)),
        ),
        for (var i = 0; i < stacks.length; i++)
          _PickerOption(
            label: labels[i],
            desc: '',
            selected: state.tunStack == stacks[i],
            onTap: () {
              state.setTunStack(stacks[i]);
              Navigator.of(context).pop();
            },
          ),
      ],
    );
  }
}

/// 独立「关于」页：应用标识 + 帮助 / GitHub 链接 + 构建信息。
class AboutPage extends StatelessWidget {
  const AboutPage({super.key});

  @override
  Widget build(BuildContext context) {
    final t = AppScope.of(context).t;
    return Scaffold(
      appBar: AppBar(title: Text(t('settings.about'))),
      body: ListView(
        padding: pageScrollPadding(context, top: 8, bottom: 28),
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(2, 8, 2, 18),
            child: Row(
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(12),
                  child: Image.asset('assets/icon/icon.png', width: 56, height: 56),
                ),
                const SizedBox(width: 14),
                Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('ClashNova',
                        style: TextStyle(
                            fontSize: 18, fontWeight: FontWeight.w700, color: AppColors.ink)),
                    const SizedBox(height: 3),
                    Text('v${AppEnv.appVersion}',
                        style: TextStyle(fontSize: 13, color: AppColors.muted)),
                  ],
                ),
              ],
            ),
          ),
          _GroupBody(children: [
            if (AppEnv.githubUrl.isNotEmpty)
              _Row(
                leading: _brandIcon('assets/brand/github.svg'),
                title: 'GitHub',
                onTap: () => _openUrl(AppEnv.githubUrl),
              ),
            _Row(
              leading: _brandIcon('assets/brand/x.svg'),
              title: 'X',
              onTap: () => _openUrl('https://x.com/ClashNova2048'),
            ),
            if (AppEnv.telegramUrl.isNotEmpty)
              _Row(
                leading: _brandIcon('assets/brand/telegram.svg'),
                title: 'Telegram',
                onTap: () => _openUrl(AppEnv.telegramUrl),
              ),
            _Row(
              icon: LucideIcons.circleHelp,
              title: t('settings.help'),
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const HelpPage()),
              ),
            ),
            const _Row(
                icon: LucideIcons.info, title: '', value: 'v${AppEnv.appVersion}', titleKey: 'settings.version'),
            const _Row(
                icon: LucideIcons.cpu, title: '', value: 'sing-box · libbox', titleKey: 'settings.kernel'),
            const _Row(
                icon: LucideIcons.fileText, title: '', value: 'GPL-3.0', titleKey: 'settings.license'),
          ]),
        ],
      ),
    );
  }
}

Widget _switch(IconData icon, String title, bool value, ValueChanged<bool> onChanged) {
  return _Row(
    icon: icon,
    title: title,
    // Scaled just enough that the control does not dictate the row height.
    trailing: SizedBox(
      height: 28,
      child: FittedBox(
        fit: BoxFit.contain,
        child: Switch(
          value: value,
          activeThumbColor: AppColors.onBrand,
          activeTrackColor: AppColors.brand,
          onChanged: onChanged,
        ),
      ),
    ),
  );
}

class _MtuDialog extends StatefulWidget {
  const _MtuDialog({required this.initial});
  final int initial;

  @override
  State<_MtuDialog> createState() => _MtuDialogState();
}

class _MtuDialogState extends State<_MtuDialog> {
  late final TextEditingController _controller = TextEditingController(text: '${widget.initial}');
  bool _invalid = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _save() {
    final mtu = parseTunMtu(_controller.text);
    if (mtu == null) {
      setState(() => _invalid = true);
      return;
    }
    Navigator.of(context).pop(mtu);
  }

  @override
  Widget build(BuildContext context) {
    final t = AppScope.of(context).t;
    return AlertDialog(
      backgroundColor: AppColors.sheet,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppMetrics.radiusSm)),
      title: Text(t('settings.mtu'), style: TextStyle(color: AppColors.ink, fontSize: 17)),
      content: TextField(
        controller: _controller,
        autofocus: true,
        keyboardType: TextInputType.number,
        style: TextStyle(color: AppColors.ink),
        decoration: InputDecoration(
          errorText: _invalid ? t('settings.mtuInvalid') : null,
        ),
        onSubmitted: (_) => _save(),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(t('common.cancel'))),
        TextButton(onPressed: _save, child: Text(t('common.save'))),
      ],
    );
  }
}

class _AlwaysOnVpnRow extends StatefulWidget {
  const _AlwaysOnVpnRow({required this.state});
  final AppState state;

  @override
  State<_AlwaysOnVpnRow> createState() => _AlwaysOnVpnRowState();
}

class _AlwaysOnVpnRowState extends State<_AlwaysOnVpnRow> with WidgetsBindingObserver {
  bool _on = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _refresh();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _refresh();
  }

  Future<void> _refresh() async {
    final on = await widget.state.device.alwaysOnVpn();
    if (mounted) setState(() => _on = on);
  }

  @override
  Widget build(BuildContext context) {
    return _switch(
      LucideIcons.power,
      widget.state.t('settings.alwaysOnVpn'),
      _on,
      (_) => widget.state.device.openVpnSettings(),
    );
  }
}

class _Group extends StatelessWidget {
  const _Group({required this.label, required this.children});
  final String label;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(left: 6, bottom: 8),
          child: Text(label,
              style: TextStyle(color: AppColors.muted, fontSize: 13, fontWeight: FontWeight.w600)),
        ),
        _GroupBody(children: children),
      ],
    );
  }
}

/// The card body of a settings group (rows separated by hairlines), without the
/// section label — used on its own when a header sits between the label and the card.
class _GroupBody extends StatelessWidget {
  const _GroupBody({required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(AppMetrics.radius),
      ),
      child: Column(
        children: [
          for (var i = 0; i < children.length; i++) ...[
            if (i > 0)
              Padding(
                padding: const EdgeInsets.only(left: 52),
                child: Divider(height: 1, color: AppColors.line),
              ),
            children[i],
          ],
        ],
      ),
    );
  }
}

class _Row extends StatelessWidget {
  const _Row({
    this.icon,
    this.leading,
    required this.title,
    this.titleKey,
    this.value,
    this.trailing,
    this.onTap,
  }) : assert(icon != null || leading != null, 'row needs an icon or a leading widget');
  final IconData? icon;
  final Widget? leading;
  final String title;
  final String? titleKey;
  final String? value;
  final Widget? trailing;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final t = trailing;
    final label = titleKey != null ? AppScope.of(context).t(titleKey!) : title;
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
        child: LayoutBuilder(
          builder: (context, constraints) {
            // Cap the value so a long node name ellipsizes. The title takes
            // whatever is left, so every chevron and switch shares one right edge.
            final valueMax = constraints.maxWidth * 0.46;
            return Row(
              children: [
                SizedBox(
                  width: 20,
                  height: 20,
                  child: Center(
                    child: leading ?? Icon(icon, size: 20, color: AppColors.strong),
                  ),
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Text(
                    label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 15, color: AppColors.ink),
                  ),
                ),
                if (t != null) ...[
                  const SizedBox(width: 12),
                  t,
                ] else if ((value ?? '').isNotEmpty) ...[
                  const SizedBox(width: 12),
                  ConstrainedBox(
                    constraints: BoxConstraints(maxWidth: valueMax),
                    child: Text(
                      value!,
                      textAlign: TextAlign.right,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 14, color: AppColors.muted),
                    ),
                  ),
                ],
                if (onTap != null) ...[
                  const SizedBox(width: 4),
                  Icon(LucideIcons.chevronRight, size: 20, color: AppColors.muted),
                ],
              ],
            );
          },
        ),
      ),
    );
  }
}

class _PickerOption extends StatelessWidget {
  const _PickerOption({
    required this.label,
    required this.desc,
    required this.selected,
    required this.onTap,
  });
  final String label;
  final String desc;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      borderRadius: BorderRadius.circular(AppMetrics.radiusSm),
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 14),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(label,
                      style: TextStyle(
                          fontSize: 15,
                          fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                          color: selected ? AppColors.brandText : AppColors.ink)),
                  if (desc.isNotEmpty) ...[
                    const SizedBox(height: 2),
                    Text(desc, style: TextStyle(fontSize: 12, color: AppColors.muted)),
                  ],
                ],
              ),
            ),
            if (selected) Icon(LucideIcons.circleCheck, size: 20, color: AppColors.brand),
          ],
        ),
      ),
    );
  }
}
