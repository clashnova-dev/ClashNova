/// Build-time configuration, injected with `--dart-define-from-file=.env`.
///
/// Example `.env`:
/// ```
/// ENABLE_LOGIN=false
/// BASE_URL=
/// GITHUB_URL=
/// TELEGRAM_URL=https://t.me/clash_nova_x
/// ```
class AppEnv {
  const AppEnv._();

  /// Whether the account / sign-in system is shown. When false the app skips
  /// the login screen and runs as a plain subscription client. Defaults to off:
  /// the app boots straight into local-subscription mode; set ENABLE_LOGIN=true
  /// to build with the account/sign-in flow.
  static const bool enableLogin = bool.fromEnvironment('ENABLE_LOGIN', defaultValue: false);

  /// Version shown in settings and compared with GitHub releases.
  static const String appVersion = String.fromEnvironment('APP_VERSION', defaultValue: '0.1.10');

  /// Control-panel base URL used for account login and plan subscriptions.
  /// Empty when the app is built without a control panel.
  static const String baseUrl = String.fromEnvironment('BASE_URL');

  /// About page: project repository link. Empty hides the row.
  /// Defaults to the project repo so the row shows out of the box; override
  /// via GITHUB_URL (e.g. for white-label builds), or set it empty to hide.
  static const String githubUrl = String.fromEnvironment(
    'GITHUB_URL',
    defaultValue: 'https://github.com/clashnova-dev/ClashNova-Mobile',
  );

  /// About page: Telegram channel. Empty hides the row.
  static const String telegramUrl = String.fromEnvironment(
    'TELEGRAM_URL',
    defaultValue: 'https://t.me/clash_nova_x',
  );
}
