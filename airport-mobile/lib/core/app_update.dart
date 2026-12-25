import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'mobile_http.dart';
import 'security.dart';

const releaseApi = 'https://api.github.com/repos/clashnova-dev/ClashNova-Mobile/releases/latest';
const maxApkBytes = 120 * 1024 * 1024;

class AppUpdateSettings {
  const AppUpdateSettings({
    this.automatic = true,
    this.viaProxy = false,
    this.endpoint = '',
    this.downloadBase = '',
  });

  final bool automatic;
  final bool viaProxy;
  final String endpoint;
  final String downloadBase;

  AppUpdateSettings copyWith({bool? automatic, bool? viaProxy, String? endpoint, String? downloadBase}) =>
      AppUpdateSettings(
        automatic: automatic ?? this.automatic,
        viaProxy: viaProxy ?? this.viaProxy,
        endpoint: endpoint ?? this.endpoint,
        downloadBase: downloadBase ?? this.downloadBase,
      );
}

class ReleaseAsset {
  const ReleaseAsset({required this.name, required this.url, required this.size, this.sha256});

  final String name;
  final Uri url;
  final int size;
  final String? sha256;
}

class UpdateOffer {
  const UpdateOffer({required this.version, required this.asset, required this.sha256});

  final String version;
  final ReleaseAsset asset;
  final String sha256;
}

List<int>? parseVersion(String raw) {
  final match = RegExp(r'(\d+)\.(\d+)\.(\d+)').firstMatch(raw);
  if (match == null) return null;
  return [int.parse(match.group(1)!), int.parse(match.group(2)!), int.parse(match.group(3)!)];
}

/// Positive when [remote] is a newer `major.minor.patch` than [current].
bool isNewerVersion(String remote, String current) {
  final left = parseVersion(remote);
  final right = parseVersion(current);
  if (left == null || right == null) return false;
  for (var i = 0; i < 3; i++) {
    if (left[i] != right[i]) return left[i] > right[i];
  }
  return false;
}

Uri? httpsUrl(String raw) {
  if (raw.isEmpty) return null;
  final uri = Uri.tryParse(raw.trim());
  if (uri == null) return null;
  try {
    return MobileHttp.validateUri(uri, allowDevelopmentHttp: false);
  } on MobileSecurityException {
    return null;
  }
}

/// Point a release file at [downloadBase], keeping only the file name.
Uri downloadUri(Uri original, String downloadBase) {
  final base = httpsUrl(downloadBase);
  if (base == null) return original;
  final name = original.pathSegments.isEmpty ? '' : original.pathSegments.last;
  if (name.isEmpty || name.contains('..')) {
    throw const MobileConfigException('settings.rulesBadUrl');
  }
  final prefix = base.path.endsWith('/') ? base.path : '${base.path}/';
  return Uri(scheme: base.scheme, host: base.host, port: base.hasPort ? base.port : null, path: '$prefix$name');
}

Map<String, String> parseSha256Sums(String text) {
  final sums = <String, String>{};
  for (final line in const LineSplitter().convert(text)) {
    final trimmed = line.trim();
    if (trimmed.isEmpty || trimmed.startsWith('#')) continue;
    final match = RegExp(r'^([a-fA-F0-9]{64})\s+\*?(\S+)$').firstMatch(trimmed);
    if (match == null) continue;
    sums[match.group(2)!] = match.group(1)!.toLowerCase();
  }
  return sums;
}

ReleaseAsset? pickApk(List<ReleaseAsset> assets, List<String> abis, String version) {
  for (final abi in abis) {
    for (final asset in assets) {
      if (asset.name == 'ClashNova-Mobile_${version}_$abi.apk') return asset;
    }
    final loose = assets.where((asset) => asset.name.endsWith('_$abi.apk') || asset.name.endsWith('-$abi.apk'));
    if (loose.length == 1) return loose.first;
  }
  return null;
}

List<ReleaseAsset> parseReleaseAssets(Object? decoded) {
  if (decoded is! Map) throw const MobileConfigException('settings.updateFailed');
  final raw = decoded['assets'];
  if (raw is! List) throw const MobileConfigException('settings.updateFailed');
  final assets = <ReleaseAsset>[];
  for (final item in raw) {
    if (item is! Map) continue;
    final name = item['name'];
    final url = item['browser_download_url'];
    final size = item['size'];
    if (name is! String || url is! String || name.length > 180) continue;
    final parsed = httpsUrl(url);
    if (parsed == null) continue;
    String? digest;
    final rawDigest = item['digest'];
    if (rawDigest is String) {
      final match = RegExp(r'^sha256:([a-fA-F0-9]{64})$').firstMatch(rawDigest.trim());
      if (match != null) digest = match.group(1)!.toLowerCase();
    }
    assets.add(ReleaseAsset(name: name, url: parsed, size: size is int ? size : 0, sha256: digest));
  }
  return assets;
}

String? releaseVersion(Object? decoded) {
  if (decoded is! Map) return null;
  final tag = decoded['tag_name'];
  if (tag is! String) return null;
  final version = parseVersion(tag);
  if (version == null) return null;
  return '${version[0]}.${version[1]}.${version[2]}';
}

/// Choose the APK for [abis] and the checksum it must match.
/// A checksum from the release listing that disagrees with SHA256SUMS is refused.
UpdateOffer? resolveOffer({
  required Object? release,
  required String sumsText,
  required String current,
  required List<String> abis,
}) {
  final version = releaseVersion(release);
  if (version == null || !isNewerVersion(version, current)) return null;
  final asset = pickApk(parseReleaseAssets(release), abis, version);
  if (asset == null) return null;
  final listed = parseSha256Sums(sumsText)[asset.name];
  final digest = asset.sha256;
  if (listed != null && digest != null && listed != digest) {
    throw const MobileSecurityException('settings.updateHashFailed');
  }
  final expected = listed ?? digest;
  if (expected == null) throw const MobileSecurityException('settings.updateHashFailed');
  return UpdateOffer(version: version, asset: asset, sha256: expected);
}

class AppUpdateClient {
  AppUpdateClient({http.Client Function()? clientFactory}) : _clientFactory = clientFactory ?? http.Client.new;

  final http.Client Function() _clientFactory;

  Future<UpdateOffer?> check({
    required String current,
    required List<String> abis,
    required AppUpdateSettings settings,
  }) async {
    if (abis.isEmpty) return null;
    final endpoint = settings.endpoint.isEmpty ? Uri.parse(releaseApi) : httpsUrl(settings.endpoint);
    if (endpoint == null) throw const MobileConfigException('settings.rulesBadUrl');
    final release = jsonDecode(await _get(endpoint, maxBytes: 1024 * 1024));
    final version = releaseVersion(release);
    if (version == null || !isNewerVersion(version, current)) return null;
    final sumsAsset = parseReleaseAssets(release).where((asset) => asset.name == 'SHA256SUMS');
    if (sumsAsset.isEmpty) throw const MobileSecurityException('settings.updateHashFailed');
    final sumsUrl = downloadUri(sumsAsset.first.url, settings.downloadBase);
    final sums = await _get(sumsUrl, maxBytes: 64 * 1024);
    return resolveOffer(release: release, sumsText: sums, current: current, abis: abis);
  }

  Future<void> download(
    UpdateOffer offer,
    AppUpdateSettings settings,
    Sink<List<int>> sink, {
    void Function(int received, int total)? onProgress,
  }) async {
    final uri = downloadUri(offer.asset.url, settings.downloadBase);
    final client = _clientFactory();
    try {
      await _send(client, uri, maxBytes: maxApkBytes, onProgress: onProgress, sink: sink);
    } finally {
      client.close();
    }
  }

  Future<List<int>> fetchBytes(Uri uri, {required int maxBytes}) async {
    final client = _clientFactory();
    final collected = _Bytes();
    try {
      await _send(client, uri, maxBytes: maxBytes, sink: collected);
      return collected.bytes;
    } finally {
      client.close();
    }
  }

  Future<String> _get(Uri uri, {required int maxBytes}) async =>
      utf8.decode(await fetchBytes(uri, maxBytes: maxBytes));

  Future<void> _send(
    http.Client client,
    Uri uri, {
    required int maxBytes,
    required Sink<List<int>> sink,
    void Function(int received, int total)? onProgress,
  }) async {
    var current = MobileHttp.validateUri(uri, allowDevelopmentHttp: false);
    final initial = current;
    for (var redirects = 0; ; redirects++) {
      final request = http.Request('GET', current)
        ..followRedirects = false
        ..headers['user-agent'] = 'ClashNova-Mobile';
      if (current.host == 'api.github.com') {
        request.headers['accept'] = 'application/vnd.github+json';
      }
      final response = await client.send(request).timeout(const Duration(seconds: 30));
      if (const {301, 302, 303, 307, 308}.contains(response.statusCode)) {
        if (redirects >= 3) throw const MobileSecurityException('msg.redirectRejected');
        final location = response.headers['location'];
        if (location == null) throw const MobileSecurityException('msg.redirectRejected');
        final next = MobileHttp.validateUri(current.resolve(location), allowDevelopmentHttp: false);
        if (!MobileHttp.redirectAllowed(initial, next)) {
          throw const MobileSecurityException('msg.redirectRejected');
        }
        await response.stream.drain<void>();
        current = next;
        continue;
      }
      if (response.statusCode != 200) {
        await response.stream.drain<void>();
        throw MobileConfigException('settings.updateFailed', {'error': '${response.statusCode}'});
      }
      final total = offerLength(response.contentLength, maxBytes);
      var received = 0;
      try {
        await for (final chunk in response.stream.timeout(const Duration(seconds: 30))) {
          received += chunk.length;
          if (received > maxBytes) throw const MobileSecurityException('settings.rulesTooLarge');
          sink.add(chunk);
          onProgress?.call(received, total);
        }
      } finally {
        sink.close();
      }
      return;
    }
  }
}

int offerLength(int? contentLength, int maxBytes) {
  if (contentLength == null || contentLength <= 0 || contentLength > maxBytes) return 0;
  return contentLength;
}

class _Bytes implements Sink<List<int>> {
  final _builder = BytesBuilder(copy: false);

  List<int> get bytes => _builder.takeBytes();

  @override
  void add(List<int> data) => _builder.add(data);

  @override
  void close() {}
}
