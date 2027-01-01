import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:local_auth/local_auth.dart';
import 'package:material_ui/material_ui.dart';

import 'core/app_state.dart';
import 'core/brands.dart';
import 'core/reminders.dart';
import 'core/vault.dart';
import 'screens/first_budget.dart';
import 'screens/home.dart';
import 'screens/onboarding.dart';
import 'theme.dart';
import 'widgets.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  LicenseRegistry.addLicense(() async* {
    for (final (font, file) in [('Figtree', 'Figtree-OFL.txt'), ('Bricolage Grotesque', 'Bricolage-OFL.txt')]) {
      yield LicenseEntryWithLineBreaks([font], await rootBundle.loadString('assets/fonts/$file'));
    }
    yield LicenseEntryWithLineBreaks(['Logos'], await rootBundle.loadString('assets/brands/NOTICE.md'));
  });
  final state = AppState(PhoneVault(), notifications: Notifications())..brands = await Brands.load();
  runApp(WorthnookApp(state: state..start()));
}

class WorthnookApp extends StatefulWidget {
  const WorthnookApp({super.key, required this.state});
  final AppState state;

  @override
  State<WorthnookApp> createState() => _WorthnookAppState();
}

class _WorthnookAppState extends State<WorthnookApp> with WidgetsBindingObserver {
  final _navigator = GlobalKey<NavigatorState>();

  /// True until the person unlocks the app, when they asked for a lock.
  bool _unlocked = false;
  bool _asking = false;

  /// Hides the figures from the app switcher.
  bool _covered = false;
  Stage _stage = Stage.starting;

  AppState get state => widget.state;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    state.addListener(_changed);
    state.notifications?.tapped.addListener(_backToTabs);
  }

  @override
  void dispose() {
    state.removeListener(_changed);
    state.notifications?.tapped.removeListener(_backToTabs);
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  void _backToTabs() => _navigator.currentState?.popUntil((route) => route.isFirst);

  void _changed() {
    if (state.stage == _stage) return;
    final before = _stage;
    _stage = state.stage;
    if (_stage == Stage.signedIn) {
      // Somebody who just typed their password does not need to prove it again.
      if (before == Stage.signedOut) _unlocked = true;
      state.listen();
      if (!_unlocked && state.locks) _unlock();
    } else if (before == Stage.signedIn) {
      _navigator.currentState?.popUntil((route) => route.isFirst);
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState next) {
    switch (next) {
      case AppLifecycleState.resumed:
        setState(() => _covered = false);
        if (state.stage != Stage.signedIn) return;
        if (state.locks && !_unlocked) _unlock();
        state
          ..refresh()
          ..listen();
      case AppLifecycleState.paused:
        state.pause();
        setState(() {
          _covered = state.locks;
          _unlocked = false;
        });
      case AppLifecycleState.inactive || AppLifecycleState.hidden:
        // The Face ID prompt also makes the app inactive.
        if (!_asking) setState(() => _covered = state.locks);
      case AppLifecycleState.detached:
    }
  }

  Future<void> _unlock() async {
    if (_asking) return;
    _asking = true;
    try {
      final ok = await LocalAuthentication().authenticate(localizedReason: 'Open your budget');
      if (ok && mounted) setState(() => _unlocked = true);
    } on LocalAuthException {
      // The button asks again.
    } finally {
      _asking = false;
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: state,
    builder: (context, _) {
      final locked = state.stage == Stage.signedIn && state.locks && (!_unlocked || _covered);
      return AppScope(
        state: state,
        child: MaterialApp(
          title: 'Worthnook',
          navigatorKey: _navigator,
          debugShowCheckedModeBanner: false,
          theme: themeFor(Tones.light, Brightness.light),
          darkTheme: themeFor(Tones.dark, Brightness.dark),
          themeMode: switch (state.look) {
            'light' => ThemeMode.light,
            'dark' => ThemeMode.dark,
            _ => ThemeMode.system,
          },
          builder: (context, child) => Stack(
            children: [
              ExcludeSemantics(
                excluding: locked,
                child: ExcludeFocus(excluding: locked, child: child!),
              ),
              if (locked) _Locked(onUnlock: _unlock),
            ],
          ),
          home: switch (state.stage) {
            Stage.starting => const Scaffold(body: Center(child: Mark(size: 72))),
            Stage.signedOut => const WelcomeScreen(),
            Stage.signedIn when state.ledger == null => _NoFigures(state),
            Stage.signedIn when state.ledger!.accounts.isEmpty => const FirstBudget(),
            Stage.signedIn => const HomeShell(),
          },
        ),
      );
    },
  );
}

class _Locked extends StatelessWidget {
  const _Locked({required this.onUnlock});
  final VoidCallback onUnlock;

  @override
  Widget build(BuildContext context) => Positioned.fill(
    child: Scaffold(
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Mark(size: 72),
            const SizedBox(height: 24),
            FilledButton(onPressed: onUnlock, child: const Text('Unlock')),
          ],
        ),
      ),
    ),
  );
}

/// Signed in, but the first read has not arrived.
class _NoFigures extends StatelessWidget {
  const _NoFigures(this.state);
  final AppState state;

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: state.offline
              ? Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      'Can’t reach ${state.server!.authority}',
                      textAlign: TextAlign.center,
                      style: display(24, color: context.tones.ink),
                    ),
                    const SizedBox(height: 16),
                    FilledButton(onPressed: state.refresh, child: const Text('Try again')),
                    TextButton(onPressed: state.signOut, child: const Text('Log out')),
                  ],
                )
              : const CircularProgressIndicator(),
        ),
      ),
    ),
  );
}
