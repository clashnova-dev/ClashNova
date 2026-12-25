import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:sing_box/src/models/log_entry.dart';
import 'package:sing_box/src/utils/log_buffer.dart';

SingBoxLogEntry entry(int i) => SingBoxLogEntry(
  level: SingBoxLogLevel.info,
  message: '$i',
  receivedAt: DateTime(2026),
);

void main() {
  testWidgets('100000 log events produce one bounded immutable snapshot', (
    tester,
  ) async {
    final input = StreamController<SingBoxLogEvent>(sync: true);
    final snapshots = <List<SingBoxLogEntry>>[];
    final sub = bufferedLogs(
      input.stream,
      maxEntries: 500,
    ).listen(snapshots.add);
    for (var i = 0; i < 100000; i++) {
      input.add(SingBoxLogBatch([entry(i)]));
    }
    expect(snapshots, isEmpty);
    await tester.pump(const Duration(milliseconds: 250));
    expect(snapshots, hasLength(1));
    expect(snapshots.single, hasLength(500));
    expect(snapshots.single.first.message, '99500');
    expect(snapshots.single.last.message, '99999');
    expect(() => snapshots.single.clear(), throwsUnsupportedError);
    unawaited(sub.cancel());
    await tester.pump();
    unawaited(input.close());
    await tester.pump();
  });

  testWidgets('reset and clear discard pending old logs; new logs survive', (
    tester,
  ) async {
    final input = StreamController<SingBoxLogEvent>(sync: true);
    final snapshots = <List<SingBoxLogEntry>>[];
    final sub = bufferedLogs(input.stream, maxEntries: 2).listen(snapshots.add);
    input.add(SingBoxLogBatch([entry(1), entry(2)]));
    input.add(SingBoxLogBatch([entry(3)], reset: true));
    await tester.pump(const Duration(milliseconds: 250));
    expect(snapshots.single.map((e) => e.message), ['3']);
    input.add(SingBoxLogBatch([entry(4)]));
    input.add(const SingBoxLogCleared());
    await tester.pump(const Duration(milliseconds: 250));
    expect(snapshots.last, isEmpty);
    input.add(SingBoxLogBatch(List.generate(10000, entry)));
    await tester.pump(const Duration(milliseconds: 250));
    expect(snapshots.last.map((e) => e.message), ['9998', '9999']);
    expect(snapshots.first.single.message, '3');
    unawaited(sub.cancel());
    await tester.pump();
    unawaited(input.close());
    await tester.pump();
  });

  testWidgets('paused consumer retains latest window and receives completion', (
    tester,
  ) async {
    final input = StreamController<SingBoxLogEvent>(sync: true);
    final snapshots = <List<SingBoxLogEntry>>[];
    var done = false;
    final sub = bufferedLogs(
      input.stream,
      maxEntries: 3,
    ).listen(snapshots.add, onDone: () => done = true);
    sub.pause();
    for (var i = 0; i < 10000; i++) {
      input.add(SingBoxLogBatch([entry(i)]));
    }
    unawaited(input.close());
    await tester.pump(const Duration(seconds: 1));
    expect(snapshots, isEmpty);
    sub.resume();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 250));
    expect(snapshots.single.map((e) => e.message), ['9997', '9998', '9999']);
    expect(done, isTrue);
  });

  testWidgets('cancellation cancels source and pending timer', (tester) async {
    var cancelled = false;
    final input = StreamController<SingBoxLogEvent>(
      sync: true,
      onCancel: () => cancelled = true,
    );
    final snapshots = <List<SingBoxLogEntry>>[];
    final sub = bufferedLogs(input.stream, maxEntries: 3).listen(snapshots.add);
    input.add(SingBoxLogBatch([entry(1)]));
    unawaited(sub.cancel());
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    expect(cancelled, isTrue);
    expect(snapshots, isEmpty);
    unawaited(input.close());
    await tester.pump();
  });

  testWidgets('forwards errors and flushes final batch on completion', (
    tester,
  ) async {
    final input = StreamController<SingBoxLogEvent>(sync: true);
    final snapshots = <List<SingBoxLogEntry>>[];
    final errors = <Object>[];
    var done = false;
    bufferedLogs(
      input.stream,
      maxEntries: 3,
    ).listen(snapshots.add, onError: errors.add, onDone: () => done = true);
    input.add(const SingBoxLogDefaultLevel(SingBoxLogLevel.debug));
    await tester.pump(const Duration(seconds: 1));
    expect(snapshots, isEmpty);
    input.addError(StateError('test'));
    input.add(SingBoxLogBatch([entry(1)]));
    unawaited(input.close());
    await tester.pump();
    expect(errors, hasLength(1));
    expect(snapshots.single.single.message, '1');
    expect(done, isTrue);
  });

  test('rejects invalid capacity and interval', () {
    expect(
      () => bufferedLogs(const Stream.empty(), maxEntries: 0),
      throwsArgumentError,
    );
    expect(
      () => bufferedLogs(
        const Stream.empty(),
        maxEntries: 1,
        interval: Duration.zero,
      ),
      throwsArgumentError,
    );
  });
}
