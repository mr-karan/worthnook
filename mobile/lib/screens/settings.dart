import 'package:local_auth/local_auth.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/ledger.dart';
import '../theme.dart';
import '../widgets.dart';
import 'log_sheet.dart';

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
            trailing: TextButton(
              onPressed: () => showSheet<void>(context, AccountSheet(messenger: ScaffoldMessenger.of(context))),
              child: const Text('Add'),
            ),
          ),
          Surface(
            children: ruled([
              for (final account in ledger.accounts)
                ListTile(
                  leading: RoundIcon(accountIcon(account.kind)),
                  title: Text(account.name, style: text(16, weight: 500)),
                  subtitle: account.isCard ? Text(account.balance < 0 ? 'You owe' : 'In credit', style: text(14, color: context.tones.quiet)) : null,
                  trailing: Text(ledger.money.format(account.isCard ? account.balance.abs() : account.balance), style: text(16, weight: 600)),
                ),
            ]),
          ),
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
                subtitle: Text('Reports, goals, household and everything else', style: text(14, color: context.tones.quiet)),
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

class AccountSheet extends StatefulWidget {
  const AccountSheet({super.key, required this.messenger});
  final ScaffoldMessengerState messenger;

  @override
  State<AccountSheet> createState() => _AccountSheetState();
}

class _AccountSheetState extends State<AccountSheet> {
  final _name = TextEditingController(), _balance = TextEditingController();
  final _id = newId();
  String _kind = 'savings';
  bool _busy = false;
  String? _problem;

  @override
  void dispose() {
    _name.dispose();
    _balance.dispose();
    super.dispose();
  }

  Future<void> _save(Ledger ledger) async {
    final cents = _balance.text.isEmpty ? 0 : ledger.money.parse(_balance.text);
    if (_name.text.trim().isEmpty || cents == null) return setState(() => _problem = 'Give it a name.');
    final state = AppScope.read(context);
    final navigator = Navigator.of(context);
    setState(() {
      _busy = true;
      _problem = null;
    });
    try {
      await state.change(
        (api) => api.post('accounts', {'id': _id, 'name': _name.text.trim(), 'kind': _kind, 'openingBalanceCents': _kind == 'credit_card' ? -cents : cents}),
      );
      navigator.pop();
      say(widget.messenger, 'Added ${_name.text.trim()}.');
    } on ApiException catch (error) {
      if (mounted) setState(() => _problem = error.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ledger = AppScope.of(context).ledger!;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text('Add an account', style: display(24, color: context.tones.ink)),
        const SizedBox(height: 16),
        SegmentedButton<String>(
          showSelectedIcon: false,
          segments: const [
            ButtonSegment(value: 'savings', label: Text('Bank')),
            ButtonSegment(value: 'credit_card', label: Text('Card')),
            ButtonSegment(value: 'cash', label: Text('Cash')),
          ],
          selected: {_kind},
          onSelectionChanged: (value) => setState(() => _kind = value.first),
        ),
        const SizedBox(height: 14),
        TextField(
          controller: _name,
          autofocus: true,
          textCapitalization: TextCapitalization.words,
          textInputAction: TextInputAction.next,
          decoration: const InputDecoration(labelText: 'Name'),
        ),
        const SizedBox(height: 14),
        AmountField(money: ledger.money, controller: _balance, label: _kind == 'credit_card' ? 'What you owe today' : 'Balance today'),
        if (_problem case final problem?) Padding(padding: const EdgeInsets.only(top: 12), child: Problem(problem)),
        const SizedBox(height: 16),
        BusyButton(label: 'Add account', busy: _busy, onPressed: () => _save(ledger)),
      ],
    );
  }
}
