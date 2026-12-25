// Compiles the Flutter app's own core (airport-mobile/lib/core) to JavaScript for the phone
// interface, so both parse subscriptions and build configs with the same code. Run
// `flutter pub get` in airport-mobile once, then, from anywhere:
//
//   dart airport-client/app/scripts/build_core.dart
import 'dart:convert';
import 'dart:io';

Future<void> main() async {
  final app = Platform.script.resolve('../');
  final root = app.resolve('../../airport-mobile/');
  final original = root.resolve('.dart_tool/package_config.json');
  final config = jsonDecode(File.fromUri(original).readAsStringSync()) as Map<String, dynamic>;
  // package:sing_box pulls in Flutter for its platform channel. lib/core only needs the plugin's
  // config and share-link code, which is plain Dart, so a stand-in package exports just that.
  final stand = app.resolve('.nsh/core_sing_box/');
  final plugin = root.resolve('third_party/sing_box/lib/src/');
  File.fromUri(stand.resolve('lib/sing_box.dart'))
    ..createSync(recursive: true)
    ..writeAsStringSync('''
export '${plugin.resolve('config/config.dart')}';
export '${plugin.resolve('models/settings.dart')}';
export '${plugin.resolve('options.dart')}';

class SingBoxConfigException implements Exception {
  const SingBoxConfigException(this.message);
  final String message;
}
''');
  // lib/core/mobile_http.dart takes kDebugMode from Flutter; the compiled core is a release.
  final flutter = app.resolve('.nsh/core_flutter/');
  File.fromUri(flutter.resolve('lib/foundation.dart'))
    ..createSync(recursive: true)
    ..writeAsStringSync('const kDebugMode = false;\n');
  for (final package in (config['packages'] as List).cast<Map<String, dynamic>>()) {
    final uri = switch (package['name']) {
      'sing_box' => stand,
      'flutter' => flutter,
      _ => original.resolve('${package['rootUri']}/'),
    };
    package['rootUri'] = '$uri';
  }
  final packages = File.fromUri(app.resolve('.nsh/core_packages.json'))
    ..createSync(recursive: true)
    ..writeAsStringSync(jsonEncode(config));
  Directory.fromUri(app.resolve('mobile/core/')).createSync(recursive: true);
  final output = File.fromUri(app.resolve('mobile/core/core.gen.js'));
  final process = await Process.start(
    Platform.resolvedExecutable,
    [
      'compile',
      'js',
      '-O2',
      '--no-source-maps',
      '--packages=${packages.path}',
      '-o',
      output.path,
      app.resolve('mobile/dart/entry.dart').toFilePath(),
    ],
    mode: ProcessStartMode.inheritStdio,
  );
  final code = await process.exitCode;
  if (code != 0) exit(code);
  var js = output.readAsStringSync();
  // NSH freezes the built-in prototypes, so dart2js cannot install its fallback for calling a plain
  // JavaScript function as a Dart closure. Nothing here does that: entry.dart reaches JavaScript
  // functions only through js_interop. mobile/tests/subscriptions.test.tsx runs the result in NSH.
  final stubs = RegExp(
    r'^Function\.prototype\.[$\w]+=function\([^)]*\)\{return this\([^)]*\)\}\n',
    multiLine: true,
  );
  js = js.replaceAll(stubs, '');
  if (js.contains('Function.prototype.')) {
    stderr.writeln('core.gen.js still writes to Function.prototype, which NSH does not allow.');
    exit(1);
  }
  // dart2js expects a browser: it looks up its scheduler on `self`, which NSH lacks.
  output.writeAsStringSync('globalThis.self ??= globalThis;\n$js');
  File('${output.path}.deps').deleteSync();
}
