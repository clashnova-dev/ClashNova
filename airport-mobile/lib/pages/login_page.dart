import 'package:flutter/material.dart';

import '../adaptive.dart';
import '../app_state.dart';
import '../theme.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

class LoginPage extends StatefulWidget {
  const LoginPage({super.key});

  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  late final TextEditingController _base;
  final _email = TextEditingController();
  final _password = TextEditingController();
  bool _submitting = false;

  @override
  void initState() {
    super.initState();
    _base = TextEditingController(text: AppScope.read(context).baseUrl);
  }

  @override
  void dispose() {
    _base.dispose();
    _email.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _login(AppState state) async {
    setState(() => _submitting = true);
    await state.login(_base.text, _email.text, _password.text);
    if (mounted) setState(() => _submitting = false);
  }

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final split = PaneSplit.resolve(MediaQuery.of(context));
    final form = _LoginForm(
      state: state,
      base: _base,
      email: _email,
      password: _password,
      submitting: _submitting,
      showBrand: split == null,
      onLogin: () => _login(state),
    );
    if (split == null) {
      return Scaffold(body: form);
    }
    // primary: false keeps hinge coordinates in screen space. The keyboard
    // inset is applied only to the form pane, not to the whole split.
    return Scaffold(
      primary: false,
      resizeToAvoidBottomInset: false,
      body: AdaptivePanes(
        split: split,
        leading: _BrandPane(subtitle: state.t('login.subtitle')),
        trailing: Scaffold(body: form),
      ),
    );
  }
}

class _BrandPane extends StatelessWidget {
  const _BrandPane({required this.subtitle});

  final String subtitle;

  @override
  Widget build(BuildContext context) {
    return ColoredBox(
      color: AppColors.card,
      child: LayoutBuilder(
        builder: (context, constraints) {
          final available = constraints.maxHeight.isFinite
              ? constraints.maxHeight
              : 0.0;
          final minHeight = available > 64 ? available - 64 : 0.0;
          return SingleChildScrollView(
            padding: const EdgeInsets.all(32),
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: minHeight),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Container(
                        width: 40,
                        height: 40,
                        decoration: BoxDecoration(
                          color: AppColors.brand,
                          borderRadius: BorderRadius.circular(
                            AppMetrics.radiusSm,
                          ),
                        ),
                        child: Icon(
                          LucideIcons.plane,
                          color: AppColors.onBrand,
                          size: 22,
                        ),
                      ),
                      const SizedBox(width: 12),
                      Flexible(
                        child: Text(
                          'ClashNova',
                          style: TextStyle(
                            fontSize: 26,
                            fontWeight: FontWeight.w700,
                            color: AppColors.ink,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 16),
                  Text(
                    subtitle,
                    style: TextStyle(color: AppColors.muted, height: 1.4),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}

class _LoginForm extends StatelessWidget {
  const _LoginForm({
    required this.state,
    required this.base,
    required this.email,
    required this.password,
    required this.submitting,
    required this.showBrand,
    required this.onLogin,
  });

  final AppState state;
  final TextEditingController base;
  final TextEditingController email;
  final TextEditingController password;
  final bool submitting;
  final bool showBrand;
  final VoidCallback onLogin;

  @override
  Widget build(BuildContext context) {
    final t = state.t;
    return ListView(
      padding: pageScrollPadding(context, left: 28, top: 32, right: 28, bottom: 32),
      children: [
        Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 440),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (showBrand) ...[
                  Row(
                    children: [
                      Container(
                        width: 40,
                        height: 40,
                        decoration: BoxDecoration(
                          color: AppColors.brand,
                          borderRadius: BorderRadius.circular(
                            AppMetrics.radiusSm,
                          ),
                        ),
                        child: Icon(
                          LucideIcons.plane,
                          color: AppColors.onBrand,
                          size: 22,
                        ),
                      ),
                      const SizedBox(width: 12),
                      Flexible(
                        child: Text(
                          'ClashNova',
                          style: TextStyle(
                            fontSize: 26,
                            fontWeight: FontWeight.w700,
                            color: AppColors.ink,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  Text(
                    t('login.subtitle'),
                    style: TextStyle(color: AppColors.muted),
                  ),
                  const SizedBox(height: 28),
                ],
                TextField(
                  controller: base,
                  decoration: InputDecoration(labelText: t('login.baseUrl')),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: email,
                  keyboardType: TextInputType.emailAddress,
                  decoration: InputDecoration(labelText: t('login.email')),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: password,
                  obscureText: true,
                  decoration: InputDecoration(labelText: t('login.password')),
                ),
                const SizedBox(height: 20),
                FilledButton(
                  onPressed: submitting ? null : onLogin,
                  style: FilledButton.styleFrom(
                    minimumSize: const Size.fromHeight(48),
                    backgroundColor: AppColors.brand,
                  ),
                  child: submitting
                      ? SizedBox(
                          width: 20,
                          height: 20,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: AppColors.onBrand,
                          ),
                        )
                      : Text(t('login.signIn')),
                ),
                const SizedBox(height: 10),
                OutlinedButton(
                  onPressed: () => state.enterLocal(base.text),
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size.fromHeight(48),
                  ),
                  child: Text(t('login.useLocal')),
                ),
                const SizedBox(height: 16),
                Text(
                  state.message,
                  style: TextStyle(color: AppColors.muted, fontSize: 13),
                  textAlign: TextAlign.center,
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
