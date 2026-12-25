import 'package:sing_box/sing_box.dart';

const minTunMtu = 1280;
const maxTunMtu = 9000;
const defaultTunMtu = 1500;

/// Private and link-local ranges kept off the tunnel when LAN bypass is on.
const lanBypassPrefixes = <String>[
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  'fc00::/7',
  'fe80::/10',
];

int? parseTunMtu(String text) {
  final mtu = int.tryParse(text.trim());
  if (mtu == null || mtu < minTunMtu || mtu > maxTunMtu) return null;
  return mtu;
}

/// [enabled] sends private addresses direct and excludes them from the tunnel route.
SingBoxRoutingRules applyLanBypass(SingBoxRoutingRules rules, {required bool enabled}) {
  if (!enabled) return rules.copyWith(bypassLan: false);
  final existing = rules.bypassSubnets.toSet();
  return rules.copyWith(
    bypassLan: true,
    bypassSubnets: [
      ...rules.bypassSubnets,
      for (final prefix in lanBypassPrefixes)
        if (!existing.contains(prefix)) prefix,
    ],
  );
}
