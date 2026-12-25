import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';

import '../app_state.dart';
import '../core/security.dart';
import '../env.dart';
import '../theme.dart';

class AppUpdatePage extends StatefulWidget {
  const AppUpdatePage({super.key});

  @override
  State<AppUpdatePage> createState() => _AppUpdatePageState();
}

class _AppUpdatePageState extends State<AppUpdatePage> {
  bool _checking = false;
  bool _downloading = false;
  bool _started = false;
  double? _progress;
  String? _status;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    if (AppScope.of(context).updateSettings.automatic) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _check();
      });
    }
  }

  Future<void> _check() async {
    if (_checking) return;
    setState(() {
      _checking = true;
      _status = null;
    });
    final state = AppScope.of(context);
    final t = state.t;
    try {
      final offer = await state.checkForUpdate();
      if (!mounted) return;
      setState(() => _status = offer == null ? t('settings.updateNone') : t('settings.updateAvailable', {'version': offer.version}));
    } catch (error) {
      if (!mounted) return;
      setState(() => _status = _message(AppScope.of(context), error));
    } finally {
      if (mounted) setState(() => _checking = false);
    }
  }

  Future<void> _download() async {
    final state = AppScope.of(context);
    final offer = state.availableUpdate;
    if (offer == null || _downloading) return;
    setState(() {
      _downloading = true;
      _progress = null;
      _status = null;
    });
    File? file;
    var bound = false;
    try {
      if (!state.updateSettings.viaProxy) {
        bound = await state.device.bindDirect(true);
        if (!bound) throw const MobileConfigException('settings.updateFailed', {'error': 'network'});
      }
      final dir = await getTemporaryDirectory();
      file = File('${dir.path}/ClashNova-${offer.version}.apk');
      if (await file.exists()) await file.delete();
      final sink = file.openWrite();
      await state.updates.download(
        offer,
        state.updateSettings,
        sink,
        onProgress: (received, total) {
          if (!mounted) return;
          setState(() => _progress = total == 0 ? null : received / total);
        },
      );
      final digest = (await sha256.bind(file.openRead()).first).toString();
      if (digest != offer.sha256) {
        await file.delete();
        throw const MobileSecurityException('settings.updateHashFailed');
      }
      if (!await state.device.canInstallPackages()) {
        await state.device.openInstallSettings();
        throw const MobileConfigException('settings.updatePermission');
      }
      await state.device.installApk(file.path);
    } catch (error) {
      if (mounted) setState(() => _status = _message(AppScope.of(context), error));
    } finally {
      if (bound) await state.device.bindDirect(false);
      if (mounted) setState(() => _downloading = false);
    }
  }

  String _message(AppState state, Object error) {
    if (error is MobileConfigException) return state.t(error.key, error.params);
    if (error is MobileSecurityException) return state.t(error.key);
    if (error is PlatformException && error.code == 'permission') return state.t('settings.updatePermission');
    return state.t('settings.updateFailed', {'error': '$error'});
  }

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final t = state.t;
    final offer = state.availableUpdate;
    return Scaffold(
      appBar: AppBar(title: Text(t('settings.update'))),
      body: ListView(
        padding: pageScrollPadding(context, top: 8, bottom: 28),
        children: [
          Text(t('settings.updateCurrent', {'version': AppEnv.appVersion}), style: TextStyle(color: AppColors.ink, fontSize: 15)),
          const SizedBox(height: 8),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(t('settings.updateAutomatic'), style: TextStyle(color: AppColors.ink, fontSize: 15)),
            value: state.updateSettings.automatic,
            onChanged: (value) => state.setUpdateSettings(state.updateSettings.copyWith(automatic: value)),
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(t('settings.updateViaProxy'), style: TextStyle(color: AppColors.ink, fontSize: 15)),
            value: state.updateSettings.viaProxy,
            onChanged: (value) => state.setUpdateSettings(state.updateSettings.copyWith(viaProxy: value)),
          ),
          if (_downloading) ...[
            const SizedBox(height: 16),
            LinearProgressIndicator(value: _progress),
            const SizedBox(height: 6),
            Text(
              t('settings.updateDownloading', {'percent': _progress == null ? '…' : '${(_progress! * 100).round()}%'}),
              style: TextStyle(color: AppColors.muted, fontSize: 12),
            ),
          ],
          if (_status != null) ...[
            const SizedBox(height: 12),
            Text(_status!, style: TextStyle(color: AppColors.ink, fontSize: 14)),
          ],
          const SizedBox(height: 16),
          OutlinedButton(onPressed: _checking || _downloading ? null : _check, child: Text(t('settings.updateCheck'))),
          if (offer != null) ...[
            const SizedBox(height: 8),
            FilledButton(onPressed: _downloading ? null : _download, child: Text(t('settings.updateDownload'))),
          ],
        ],
      ),
    );
  }
}
