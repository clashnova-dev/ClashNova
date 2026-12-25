import 'dart:async';
import 'dart:collection';

import '../models/log_entry.dart';

/// 有界日志窗口：高频输入只更新队列，按固定间隔复制并通知界面。
/// 暂停订阅时仍消费输入，避免在 StreamSubscription 内堆积无限日志。
Stream<List<SingBoxLogEntry>> bufferedLogs(
  Stream<SingBoxLogEvent> source, {
  required int maxEntries,
  Duration interval = const Duration(milliseconds: 250),
}) {
  if (maxEntries <= 0) throw ArgumentError.value(maxEntries, 'maxEntries');
  if (interval <= Duration.zero) {
    throw ArgumentError.value(interval, 'interval');
  }
  final buffer = ListQueue<SingBoxLogEntry>();
  late StreamController<List<SingBoxLogEntry>> controller;
  StreamSubscription<SingBoxLogEvent>? subscription;
  Timer? timer;
  var dirty = false;
  var finished = false;

  void flush() {
    timer = null;
    if (controller.isPaused || controller.isClosed) return;
    if (dirty) {
      dirty = false;
      controller.add(List<SingBoxLogEntry>.unmodifiable(buffer));
    }
    if (finished) unawaited(controller.close());
  }

  void schedule() {
    if (!controller.isPaused && timer == null) timer = Timer(interval, flush);
  }

  controller = StreamController<List<SingBoxLogEntry>>(
    onListen: () {
      subscription = source.listen(
        (event) {
          switch (event) {
            case SingBoxLogBatch(:final entries, :final reset):
              if (reset) buffer.clear();
              // 超大批次只保留尾部，不先把整批复制进缓存。
              final start = entries.length > maxEntries
                  ? entries.length - maxEntries
                  : 0;
              for (var i = start; i < entries.length; i++) {
                if (buffer.length == maxEntries) buffer.removeFirst();
                buffer.addLast(entries[i]);
              }
            case SingBoxLogCleared():
              buffer.clear();
            case SingBoxLogDefaultLevel():
              return;
          }
          dirty = true;
          schedule();
        },
        onError: controller.addError,
        onDone: () {
          finished = true;
          timer?.cancel();
          flush();
        },
      );
    },
    onPause: () {
      timer?.cancel();
      timer = null;
    },
    onResume: schedule,
    onCancel: () {
      timer?.cancel();
      buffer.clear();
      // 源已经发送 done 时不能再等待它取消，否则会与 close 相互等待。
      return finished ? null : subscription?.cancel();
    },
  );
  return controller.stream;
}
