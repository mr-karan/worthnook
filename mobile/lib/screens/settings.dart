import 'package:local_auth/local_auth.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/app_state.dart';
import '../theme.dart';
import '../widgets.dart';
import 'account_sheet.dart';
import 'log_sheet.dart';
import 'places.dart';

class SettingsScreen extends StatelessWidget {
  const SettingsScreen({super.key});

  Future<void> _lock(BuildContext context, bool on, Future<void> Function(bool on) set) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      // Turning it on proves it works. Turning it off proves it is you.
      if (await LocalAuthentication().authenticate(localizedReason: on ? 'Lock Worthnook' : 'Change the lock')) await set(on);
    } on LocalAuthException {
      say(messenger, 'Set up Face ID, a fingerprint or a passcode on this phone first.');
    }
  }

  Future<void> _signOut(BuildContext context, AppState state) async {
    final navigator = Navigator.of(context);
    if (state.waiting.isNotEmpty &&
        !await confirm(
          context,
          title: 'Log out?',
          body: 'Expenses on this phone have not been sent. They stay here until you log in again as ${state.username}.',
          action: 'Log out',
        )) {
      return;
    }
    navigator.popUntil((route) => route.isFirst);
    await state.signOut();
  }

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final ledger = state.ledger;
    if (ledger == null) return const Scaffold();
    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 32),
        children: [
          const SizedBox(height: 8),
          Surface(
            children: [
              ListTile(
                leading: CircleAvatar(
                  backgroundColor: context.tones.goodSoft,
                  child: Text(state.name.characters.first.toUpperCase(), style: text(18, weight: 700, color: context.tones.ink)),
                ),
                title: Text(state.name, style: text(17, weight: 600)),
                subtitle: Text(state.isDemo ? 'Demo · anyone can change it' : state.server!.authority, style: text(14, color: context.tones.quiet)),
              ),
            ],
          ),
          SectionTitle(
            'Accounts',
            trailing: TextButton(onPressed: () => AccountSheet.open(context), child: const Text('Add')),
          ),
          Surface(
            children: ruled([
              for (final account in ledger.accounts)
                ListTile(
                  leading: BrandMark(account.name, icon: accountIcon(account.kind), isAccount: true),
                  title: Text(account.name, style: text(16, weight: 500)),
                  subtitle: account.isCard ? Text(account.balance < 0 ? 'You owe' : 'In credit', style: text(14, color: context.tones.quiet)) : null,
                  trailing: Text(ledger.money.format(account.isCard ? account.balance.abs() : account.balance), style: text(16, weight: 600)),
                  onTap: () => AccountSheet.open(context, editing: account),
                ),
            ]),
          ),
          if (state.notifications != null) ...[const SectionTitle('Reminders'), const _Reminders()],
          const SectionTitle('On this phone'),
          Surface(
            children: ruled([
              SwitchListTile(
                value: state.locks,
                onChanged: (on) => _lock(context, on, state.setLocks),
                title: Text('Ask for Face ID or passcode', style: text(16, weight: 500)),
              ),
              SwitchListTile(
                value: state.keeps,
                onChanged: (on) => _lock(context, on, state.setKeeps),
                title: Text('Offline figures', style: text(16, weight: 500)),
                subtitle: Text(
                  'See your figures and log an expense when your server is out of reach. Needs the lock.',
                  style: text(14, color: context.tones.quiet),
                ),
              ),
              const PlacesSwitch(),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Appearance', style: text(16, weight: 500)),
                    const SizedBox(height: 10),
                    SizedBox(
                      width: double.infinity,
                      child: SegmentedButton<String>(
                        showSelectedIcon: false,
                        segments: const [
                          ButtonSegment(value: 'system', label: Text('Auto')),
                          ButtonSegment(value: 'light', label: Text('Light')),
                          ButtonSegment(value: 'dark', label: Text('Dark')),
                        ],
                        selected: {state.look},
                        onSelectionChanged: (value) => state.setLook(value.first),
                      ),
                    ),
                  ],
                ),
              ),
            ]),
          ),
          const SizedBox(height: 24),
          Surface(
            children: ruled([
              ListTile(
                title: Text('Open on the web', style: text(16, weight: 500)),
                subtitle: Text('Saved reports, imports, household and everything else', style: text(14, color: context.tones.quiet)),
                trailing: const Icon(Icons.open_in_new, size: 20),
                onTap: () => launchUrl(state.server!.replace(path: '/app/'), mode: LaunchMode.externalApplication),
              ),
              ListTile(
                title: Text('Licenses', style: text(16, weight: 500)),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => showLicensePage(context: context, applicationName: 'Worthnook', applicationLegalese: 'AGPL-3.0-only'),
              ),
              ListTile(
                key: const Key('logout'),
                title: Text(state.isDemo ? 'Leave the demo' : 'Log out', style: text(16, weight: 600, color: context.tones.danger)),
                onTap: () => _signOut(context, state),
              ),
            ]),
          ),
        ],
      ),
    );
  }
}

/// Asks the phone for permission, then turns on bill reminders. Returns whether it worked.
Future<void> turnOnReminders(BuildContext context) async {
  final state = AppScope.read(context);
  if (!await _mayNotify(context)) return;
  final first = !state.reminds && state.evening == null;
  await state.setReminds(true);
  if (first) await state.notifications!.sample();
}

Future<bool> _mayNotify(BuildContext context) async {
  final messenger = ScaffoldMessenger.of(context);
  if (await AppScope.read(context).notifications!.allow()) return true;
  say(messenger, 'Worthnook may not send notifications. Allow them in your phone’s Settings.');
  return false;
}

class _Reminders extends StatelessWidget {
  const _Reminders();

  Future<void> _pickTime(BuildContext context, AppState state) async {
    final [hour, minute] = (state.evening ?? '20:30').split(':').map(int.parse).toList();
    final picked = await showTimePicker(
      context: context,
      initialTime: TimeOfDay(hour: hour, minute: minute),
    );
    if (picked != null) await state.setEvening('${'${picked.hour}'.padLeft(2, '0')}:${'${picked.minute}'.padLeft(2, '0')}');
  }

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final [hour, minute] = (state.evening ?? '20:30').split(':').map(int.parse).toList();
    return Surface(
      children: ruled([
        SwitchListTile(
          key: const Key('reminds'),
          value: state.reminds,
          onChanged: (on) => on ? turnOnReminders(context) : state.setReminds(false),
          title: Text('Bills and loose ends', style: text(16, weight: 500)),
          subtitle: Text(
            'Before a bill is due and if it was missed, when an account will run short, and once a week for what is left undone.'
            '${state.locks ? ' The lock keeps amounts out of them.' : ''}',
            style: text(14, color: context.tones.quiet),
          ),
        ),
        SwitchListTile(
          key: const Key('evening'),
          value: state.evening != null,
          onChanged: (on) async {
            if (!on) return state.setEvening(null);
            if (!await _mayNotify(context)) return;
            final first = !state.reminds && state.evening == null;
            await state.setEvening('20:30');
            if (first) await state.notifications!.sample();
          },
          title: Text('Evening check-in', style: text(16, weight: 500)),
          subtitle: Text('On a day when nothing is logged yet.', style: text(14, color: context.tones.quiet)),
        ),
        if (state.evening != null)
          ListTile(
            title: Text('Time', style: text(16, weight: 500)),
            trailing: Text(
              TimeOfDay(hour: hour, minute: minute).format(context),
              style: text(16, weight: 600, color: context.tones.primary),
            ),
            onTap: () => _pickTime(context, state),
          ),
      ]),
    );
  }
}
