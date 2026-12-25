import 'package:flutter/material.dart';
import 'package:sing_box/sing_box.dart';

import '../adaptive.dart';
import '../app_state.dart';
import '../connection.dart';
import '../theme.dart';
import '../widgets.dart';
import 'connections_page.dart';
import 'lan_page.dart';
import 'logs_page.dart';
import 'nodes_page.dart';
import 'settings_page.dart';
import 'subscriptions_page.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

class HomePage extends StatefulWidget {
  const HomePage({super.key});

  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
  final GlobalKey<NavigatorState> _paneKey = GlobalKey<NavigatorState>();

  Color _toneFor(Phase phase) {
    switch (phase) {
      case Phase.connected:
        return AppColors.good;
      case Phase.connecting:
      case Phase.preparing:
      case Phase.reconnecting:
      case Phase.disconnecting:
        return AppColors.fair;
      case Phase.failed:
        return AppColors.bad;
      case Phase.idle:
        return AppColors.idle;
    }
  }

  void _open(BuildContext context, Widget page) {
    final route = MaterialPageRoute<void>(builder: (_) => page);
    final pane = _paneKey.currentState;
    if (pane != null) {
      pane.push(route);
      return;
    }
    Navigator.of(context).push(route);
  }

  List<Widget> _actions(AppState state) {
    return [
      if (state.loggedIn)
        IconButton(
          tooltip: state.t('common.refresh'),
          icon: const Icon(LucideIcons.refreshCw),
          onPressed: () => state.refresh(),
        ),
      IconButton(
        tooltip: state.t('settings.title'),
        icon: const Icon(LucideIcons.settings),
        onPressed: () => _open(context, const SettingsPage()),
      ),
      const SizedBox(width: 4),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final tone = _toneFor(state.phase);
    final split = PaneSplit.resolve(MediaQuery.of(context));
    if (split == null) {
      return _CompactHome(
        state: state,
        tone: tone,
        actions: _actions(state),
        onOpen: (page) => _open(context, page),
      );
    }
    // On a tabletop fold the lower screen is the one under the thumbs, so the
    // section list (and its actions) live there. Side-by-side keeps actions
    // with the connect controls.
    final actionsOnLeading = split.vertical || !split.fromHinge;
    final sections = _SectionNavigator(
      paneKey: _paneKey,
      onOpen: (page) => _open(context, page),
    );
    return AdaptivePanes(
      split: split,
      leading: _OverviewPane(
        state: state,
        tone: tone,
        actions: actionsOnLeading ? _actions(state) : const [],
      ),
      trailing: actionsOnLeading
          ? sections
          : Column(
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: _actions(state),
                ),
                Expanded(child: sections),
              ],
            ),
    );
  }
}

class _CompactHome extends StatelessWidget {
  const _CompactHome({
    required this.state,
    required this.tone,
    required this.actions,
    required this.onOpen,
  });

  final AppState state;
  final Color tone;
  final List<Widget> actions;
  final void Function(Widget page) onOpen;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('ClashNova'), actions: actions),
      body: RefreshIndicator(
        onRefresh: () => state.refreshActive(),
        child: ListView(
          padding: pageScrollPadding(context),
          children: [
            _ConnectHero(state: state, tone: tone),
            const SizedBox(height: AppMetrics.gap),
            _ModeSelector(state: state),
            const SizedBox(height: AppMetrics.gap),
            Divider(color: AppColors.line),
            ..._sectionTiles(state, onOpen),
          ],
        ),
      ),
    );
  }
}

class _OverviewPane extends StatelessWidget {
  const _OverviewPane({
    required this.state,
    required this.tone,
    required this.actions,
  });

  final AppState state;
  final Color tone;
  final List<Widget> actions;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('ClashNova'), actions: actions),
      body: ListView(
        padding: pageScrollPadding(context),
        children: [
          _ConnectHero(state: state, tone: tone),
          const SizedBox(height: AppMetrics.gap),
          _ModeSelector(state: state),
        ],
      ),
    );
  }
}

class _SectionNavigator extends StatelessWidget {
  const _SectionNavigator({required this.paneKey, required this.onOpen});

  final GlobalKey<NavigatorState> paneKey;
  final void Function(Widget page) onOpen;

  @override
  Widget build(BuildContext context) {
    return Navigator(
      key: paneKey,
      onGenerateRoute: (settings) {
        return MaterialPageRoute<void>(
          settings: settings,
          builder: (context) => _SectionList(onOpen: onOpen),
        );
      },
    );
  }
}

class _SectionList extends StatelessWidget {
  const _SectionList({required this.onOpen});

  final void Function(Widget page) onOpen;

  @override
  Widget build(BuildContext context) {
    // Read the scope here so this route rebuilds when subscriptions or the
    // connection list change. The pane navigator does not rebuild its base
    // route just because the shell above it did.
    final state = AppScope.of(context);
    return Scaffold(
      body: ListView(
        padding: pageScrollPadding(context),
        children: _sectionTiles(state, onOpen),
      ),
    );
  }
}

List<Widget> _sectionTiles(AppState state, void Function(Widget page) onOpen) {
  final t = state.t;
  return [
    _CurrentNodeCard(state: state, onOpen: onOpen),
    Divider(color: AppColors.line),
    MenuTile(
      icon: LucideIcons.rss,
      title: t('home.subscription'),
      subtitle: t('home.subsSubtitle', {
        'n': '${state.subscriptions.length + state.externalSubs.length}',
      }),
      onTap: () => onOpen(const SubscriptionsPage()),
    ),
    Divider(color: AppColors.line),
    ValueListenableBuilder<List<SingBoxConnection>>(
      valueListenable: state.connections,
      builder: (context, conns, _) => MenuTile(
        icon: LucideIcons.network,
        title: t('home.connections'),
        subtitle: t('home.connSubtitle', {
          'n': '${conns.where((c) => c.closedAt == null).length}',
        }),
        onTap: () => onOpen(const ConnectionsPage()),
      ),
    ),
    Divider(color: AppColors.line),
    MenuTile(
      icon: LucideIcons.scrollText,
      title: t('home.logs'),
      subtitle: t('home.logsSubtitle'),
      onTap: () => onOpen(const LogsPage()),
    ),
    Divider(color: AppColors.line),
    MenuTile(
      icon: LucideIcons.share2,
      title: t('home.lan'),
      subtitle: t('home.lanSubtitle'),
      onTap: () => onOpen(const LanPage()),
    ),
  ];
}

/// Open hero, as on the desktop overview: the state as a large title, one
/// primary pill action, and the connection graphic on the right.
class _ConnectHero extends StatelessWidget {
  const _ConnectHero({required this.state, required this.tone});

  final AppState state;
  final Color tone;

  @override
  Widget build(BuildContext context) {
    final phase = state.phase;
    final isBusy = state.connecting || state.busy;
    final onTap = state.busy ? null : () => state.toggleConnect();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _statusText(phase),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontWeight: FontWeight.w700,
                      fontSize: 32,
                      height: 1.25,
                      letterSpacing: -0.5,
                      color: AppColors.ink,
                    ),
                  ),
                  const SizedBox(height: 2),
                  _SubLine(state: state),
                ],
              ),
            ),
            const SizedBox(width: 12),
            _PowerDial(
              tone: tone,
              active: state.connected && !isBusy,
              busy: isBusy,
              onTap: onTap,
            ),
          ],
        ),
        const SizedBox(height: 28),
        FilledButton(
          onPressed: onTap,
          // The home connect button keeps the pill shape; other filled buttons
          // use the shared small radius (see theme.dart filledButtonTheme).
          style: FilledButton.styleFrom(shape: const StadiumBorder()),
          child: Text(
            state.t(state.connected ? 'home.disconnect' : 'home.connect'),
          ),
        ),
        if (state.connected) ...[
          const SizedBox(height: 16),
          _SpeedRow(state: state),
        ],
      ],
    );
  }

  String _statusText(Phase phase) {
    switch (phase) {
      case Phase.connected:
        return state.t('status.connected');
      case Phase.connecting:
      case Phase.preparing:
      case Phase.reconnecting:
        return state.t('status.connecting');
      case Phase.disconnecting:
        return state.t('status.disconnecting');
      case Phase.failed:
        return state.t('status.failed');
      case Phase.idle:
        return state.t('status.idle');
    }
  }
}

/// Current node name + live uptime when connected, otherwise the status message.
class _SubLine extends StatelessWidget {
  const _SubLine({required this.state});
  final AppState state;

  @override
  Widget build(BuildContext context) {
    if (!state.connected) {
      return Text(
        state.message,
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(color: AppColors.muted, fontSize: 13),
      );
    }
    final label = state.chainActive
        ? state.chainSummary
        : state.currentNodeLabel;
    return ValueListenableBuilder<Duration>(
      valueListenable: state.uptime,
      builder: (context, d, _) => Text(
        '$label · ${_fmt(d)}',
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(color: AppColors.muted, fontSize: 13),
      ),
    );
  }

  static String _fmt(Duration d) {
    String two(int n) => n.toString().padLeft(2, '0');
    final h = d.inHours;
    final m = d.inMinutes % 60;
    final s = d.inSeconds % 60;
    return h > 0 ? '${two(h)}:${two(m)}:${two(s)}' : '${two(m)}:${two(s)}';
  }
}

/// Routing-mode segmented control: 规则 / 全局.
class _ModeSelector extends StatelessWidget {
  const _ModeSelector({required this.state});
  final AppState state;

  @override
  Widget build(BuildContext context) {
    final current = state.currentMode;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(left: 2, bottom: 8),
          child: Text(
            state.t('home.routeMode'),
            style: TextStyle(color: AppColors.muted, fontSize: 12),
          ),
        ),
        Container(
          padding: const EdgeInsets.all(3),
          decoration: BoxDecoration(
            color: AppColors.pillBg,
            borderRadius: BorderRadius.circular(AppMetrics.radiusSm),
          ),
          child: Row(
            children: [
              for (final mode in AppState.modeOrder)
                Expanded(
                  child: _Segment(
                    label: state.modeLabel(mode),
                    selected: current == mode,
                    onTap: () => state.setMode(mode),
                  ),
                ),
            ],
          ),
        ),
      ],
    );
  }
}

class _Segment extends StatelessWidget {
  const _Segment({
    required this.label,
    required this.selected,
    required this.onTap,
  });
  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 150),
        padding: const EdgeInsets.symmetric(vertical: 10),
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: selected ? AppColors.raised : Colors.transparent,
          borderRadius: BorderRadius.circular(6),
        ),
        child: Text(
          label,
          style: TextStyle(
            fontSize: 13,
            fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
            color: selected ? AppColors.ink : AppColors.muted,
          ),
        ),
      ),
    );
  }
}

/// The current node row, tapping opens the node list.
class _CurrentNodeCard extends StatelessWidget {
  const _CurrentNodeCard({required this.state, required this.onOpen});
  final AppState state;
  final void Function(Widget page) onOpen;

  @override
  Widget build(BuildContext _) {
    final chain = state.chainActive;
    final node = state.currentNode;
    final empty = state.activeNodes.isEmpty;
    final ms = (chain || node == null) ? null : state.latencies[node.id];

    final title = chain
        ? state.t('chain.title')
        : (node?.name.isNotEmpty == true
              ? node!.name
              : state.t('home.autoSelect'));
    final subtitle = chain
        ? state.chainSummary
        : (empty
              ? state.t('home.noNodeHint')
              : (node == null
                    ? state.t('home.autoDesc')
                    : state.t('home.currentNode', {'detail': node.detail})));

    // Flat row like the tiles below, using the same layers icon as the "节点"
    // entry / desktop nav (not a region chip).
    return MenuTile(
      icon: LucideIcons.layers,
      title: title,
      subtitle: subtitle,
      trailing: (ms != null && ms >= 0)
          ? Pill(
              '$ms ms',
              color: ms <= 100
                  ? AppColors.good
                  : (ms <= 300 ? AppColors.fair : AppColors.bad),
            )
          : null,
      onTap: () => onOpen(const NodesPage()),
    );
  }
}

/// Live rates as two open metrics above a hairline, download first.
class _SpeedRow extends StatelessWidget {
  const _SpeedRow({required this.state});
  final AppState state;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<SingBoxConnectionStats?>(
      valueListenable: state.stats,
      builder: (context, s, _) {
        final up = s?.uploadSpeed ?? 0;
        final down = s?.downloadSpeed ?? 0;
        return Container(
          padding: const EdgeInsets.only(top: 14),
          decoration: BoxDecoration(
            border: Border(top: BorderSide(color: AppColors.line)),
          ),
          child: Row(
            children: [
              Expanded(
                child: _SpeedMetric(
                  icon: LucideIcons.arrowDown,
                  tone: AppColors.download,
                  label: state.t('home.down'),
                  value: formatRate(down),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: _SpeedMetric(
                  icon: LucideIcons.arrowUp,
                  tone: AppColors.upload,
                  label: state.t('home.up'),
                  value: formatRate(up),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _SpeedMetric extends StatelessWidget {
  const _SpeedMetric({
    required this.icon,
    required this.tone,
    required this.label,
    required this.value,
  });
  final IconData icon;
  final Color tone;
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          value,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(
            fontWeight: FontWeight.w700,
            fontSize: 22,
            letterSpacing: -0.3,
            color: AppColors.ink,
            fontFeatures: const [FontFeature.tabularFigures()],
          ),
        ),
        const SizedBox(height: 2),
        Row(
          children: [
            Icon(icon, size: 14, color: tone),
            const SizedBox(width: 4),
            Text(label, style: TextStyle(color: AppColors.muted, fontSize: 12)),
          ],
        ),
      ],
    );
  }
}

/// Connection graphic: quiet rings around a disc, with a status dot. The disc
/// fills with the accent once connected; the dot carries the state tone.
class _PowerDial extends StatelessWidget {
  const _PowerDial({
    required this.tone,
    required this.active,
    required this.busy,
    this.onTap,
  });
  final Color tone;
  final bool active;
  final bool busy;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final filled = active || busy;
    final fg = filled ? AppColors.onBrand : AppColors.muted;
    return ExcludeSemantics(
      child: GestureDetector(
        onTap: onTap,
        child: SizedBox(
          width: 104,
          height: 104,
          child: Stack(
            alignment: Alignment.center,
            children: [
              Container(
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: AppColors.card,
                ),
              ),
              Container(
                width: 84,
                height: 84,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.all(color: AppColors.line),
                ),
              ),
              AnimatedContainer(
                duration: const Duration(milliseconds: 160),
                width: 62,
                height: 62,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: filled ? AppColors.brand : AppColors.paper,
                  border: Border.all(
                    color: filled ? Colors.transparent : AppColors.border,
                  ),
                ),
                child: Center(
                  child: busy
                      ? SizedBox(
                          width: 26,
                          height: 26,
                          child: CircularProgressIndicator(
                            strokeWidth: 2.5,
                            color: fg,
                          ),
                        )
                      : Icon(LucideIcons.power, size: 28, color: fg),
                ),
              ),
              Positioned(
                right: 12,
                bottom: 12,
                child: Container(
                  width: 12,
                  height: 12,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: tone,
                    border: Border.all(color: AppColors.card, width: 2),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
