import 'dart:async';

import 'package:airport_mobile/app_state.dart';
import 'package:airport_mobile/core/sing_box_core.dart';
import 'package:airport_mobile/core/latency.dart';
import 'package:flutter_test/flutter_test.dart';

LatencyTarget _target(String id, String? type, {bool testable = true}) =>
    LatencyTarget(id: id, tag: 'tag-$id', type: type, testable: testable);

class ProbeCore extends SingBoxCore {
  final answer = Completer<int>();
  final tags = <String>[];
  @override
  bool get isConnected => true;
  @override
  Future<int> measureNodeDelay(String tag) {
    tags.add(tag);
    return answer.future;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('只有整批隧道探测失败才提示检查订阅', () async {
    for (final delay in [latencyTimeout, latencyFailed, 26]) {
      final core = ProbeCore()..answer.complete(delay);
      final state = AppState(core: core);
      addTearDown(state.dispose);
      final sub = ExternalSub(
        name: 'fixture',
        url: 'https://example.invalid/sub',
        outbounds: [
          for (var i = 0; i < 56; i++)
            {
              'type': 'vmess',
              'server': 'fixture.invalid',
              'server_port': 443,
              'tag': 'n$i',
            },
        ],
      );
      state.externalSubs = [sub];
      state.activeSubKey = sub.key;
      await state.testLatencies();
      expect(core.tags.length, 56);
      expect(state.probeAllFailed, delay < 0);
      if (delay < 0) expect(state.message, contains('56'));
      state.activeSubKey = null;
      expect(state.probeAllFailed, isFalse);
    }
  });

  test(
    'switching subscriptions clears old results and ignores late replies for the same tag',
    () async {
      final core = ProbeCore();
      final state = AppState(core: core);
      addTearDown(state.dispose);
      final subs = [
        for (final id in ['a', 'b'])
          ExternalSub(
            name: id,
            url: 'https://example.invalid/$id',
            outbounds: [
              {
                'type': 'hysteria2',
                'server': '$id.invalid',
                'server_port': 443,
                'tag': 'same',
              },
            ],
          ),
      ];
      state.externalSubs = subs;
      state.activeSubKey = subs.first.key;
      state.latencies['same'] = 42;
      final run = state.testLatencies();
      expect(core.tags, ['same']);
      state.activeSubKey = subs.last.key;
      core.answer.complete(50);
      await run;
      expect(state.latencies, isEmpty);
      expect(state.testing, isFalse);
    },
  );

  test('udp protocols are not measured with a tcp handshake', () {
    expect(nodeUsesUdp('hysteria2'), isTrue);
    expect(nodeUsesUdp('HY2'), isTrue);
    expect(nodeUsesUdp('hysteria'), isTrue);
    expect(nodeUsesUdp('tuic'), isTrue);
    expect(nodeUsesUdp('wireguard'), isTrue);
    expect(nodeUsesUdp('vmess'), isFalse);
    expect(nodeUsesUdp('trojan'), isFalse);
    expect(nodeUsesUdp(null), isFalse);
  });

  group('planLatency', () {
    final nodes = [
      _target('a', 'vmess'),
      _target('b', 'hysteria2'),
      _target('c', 'tuic'),
      _target('d', 'trojan'),
      _target('e', 'vless', testable: false),
    ];

    test(
      'connected measures every testable node, including UDP, through the tunnel',
      () {
        final plan = planLatency(nodes, connected: true);
        expect(plan.throughTunnel, isTrue);
        expect(plan.measure.map((n) => n.id), ['a', 'b', 'c', 'd']);
        expect(plan.skippedUdp, isEmpty);
      },
    );

    test('disconnected handshakes TCP nodes and skips UDP-only ones', () {
      final plan = planLatency(nodes, connected: false);
      expect(plan.throughTunnel, isFalse);
      expect(plan.measure.map((n) => n.id), ['a', 'd']);
      expect(plan.skippedUdp.map((n) => n.id), ['b', 'c']);
    });

    test('untestable nodes are never measured', () {
      expect(
        planLatency(nodes, connected: true).measure.any((n) => n.id == 'e'),
        isFalse,
      );
    });
  });

  testWidgets('21 nodes finish over 24 seconds without a group deadline', (
    tester,
  ) async {
    var busy = 0;
    var peak = 0;
    final results = <String, int>{};
    final run = runLatencyTests(
      List.generate(21, (i) => _target('$i', 'hysteria2')),
      measure: (target) async {
        busy++;
        if (busy > peak) peak = busy;
        await Future<void>.delayed(const Duration(seconds: 8));
        busy--;
        return 8000;
      },
      cancelled: () => false,
      onResult: (node, ms) => results[node.id] = ms,
    );
    await tester.pump(const Duration(seconds: 8));
    expect(results.length, 8);
    await tester.pump(const Duration(seconds: 12));
    expect(results.length, 16);
    await tester.pump(const Duration(seconds: 4));
    await run;
    expect(peak, 8);
    expect(results.length, 21);
    expect(results.values, everyElement(8000));
  });

  testWidgets('slow, failed and successful nodes are independent', (
    tester,
  ) async {
    final results = <String, int>{};
    final run = runLatencyTests(
      ['slow', 'error', 'ok'].map((id) => _target(id, 'trojan')).toList(),
      measure: (node) async {
        if (node.id == 'slow') {
          await Future<void>.delayed(const Duration(seconds: 2));
        }
        if (node.id == 'error') throw Exception('connection refused');
        return 35;
      },
      timeout: const Duration(seconds: 1),
      cancelled: () => false,
      onResult: (node, ms) => results[node.id] = ms,
    );
    await tester.pump(const Duration(seconds: 1));
    await run;
    await tester.pump(const Duration(seconds: 1));
    expect(results, {'slow': latencyTimeout, 'error': latencyFailed, 'ok': 35});
  });

  test('cancellation ignores in-flight results and stops dispatch', () async {
    var cancelled = false;
    var started = 0;
    await runLatencyTests(
      List.generate(40, (i) => _target('$i', 'vless')),
      measure: (target) async {
        started++;
        return 20;
      },
      cancelled: () => cancelled,
      onResult: (node, ms) {
        expect(cancelled, isFalse);
        cancelled = true;
      },
    );
    expect(started, 8);
  });
}
