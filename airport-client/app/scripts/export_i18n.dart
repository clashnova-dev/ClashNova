// Writes the Flutter app's string tables to mobile/i18n/*.json, so both apps show the same words.
// Run from anywhere: dart airport-client/app/scripts/export_i18n.dart
import 'dart:convert';
import 'dart:io';

import '../../../airport-mobile/lib/i18n.dart';
import '../../../airport-mobile/lib/i18n/de.dart';
import '../../../airport-mobile/lib/i18n/fr.dart';
import '../../../airport-mobile/lib/i18n/ja.dart';
import '../../../airport-mobile/lib/i18n/ko.dart';
import '../../../airport-mobile/lib/i18n/ru.dart';

void main() {
  const tables = {'en': kEn, 'zh': kZh, 'ja': kJa, 'ko': kKo, 'de': kDe, 'fr': kFr, 'ru': kRu};
  final out = Directory.fromUri(Platform.script.resolve('../mobile/i18n/'))..createSync(recursive: true);
  for (final entry in tables.entries) {
    final json = const JsonEncoder.withIndent('  ').convert(entry.value);
    File.fromUri(out.uri.resolve('${entry.key}.json')).writeAsStringSync('$json\n');
    stdout.writeln('${entry.key}: ${entry.value.length} strings');
  }
}
