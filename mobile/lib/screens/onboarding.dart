import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_timezone/flutter_timezone.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api.dart';
import '../core/server_address.dart';
import '../theme.dart';
import '../widgets.dart';

final demoServer = Uri.parse('https://demo.worthnook.app');

/// Room around a page that is read from top to bottom, with its buttons kept at the foot.
class _Page extends StatelessWidget {
  const _Page({required this.children, this.foot = const [], this.top = true});
  final List<Widget> children;
  final List<Widget> foot;

  /// False when a picture above already fills the space under the status bar.
  final bool top;

  @override
  Widget build(BuildContext context) => SafeArea(
    top: top,
    child: Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 480),
        child: Column(
          children: [
            Expanded(
              child: ListView(padding: const EdgeInsets.fromLTRB(24, 8, 24, 24), children: children),
            ),
            if (foot.isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 8, 24, 16),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: foot),
              ),
          ],
        ),
      ),
    ),
  );
}

class WelcomeScreen extends StatefulWidget {
  const WelcomeScreen({super.key});

  @override
  State<WelcomeScreen> createState() => _WelcomeScreenState();
}

class _WelcomeScreenState extends State<WelcomeScreen> {
  bool _opening = false;
  String? _problem;

  Future<void> _demo() async {
    setState(() {
      _opening = true;
      _problem = null;
    });
    final state = AppScope.read(context);
    final api = state.connect(demoServer);
    try {
      final demo = (await api.get('auth/status'))['demo'] as Json?;
      if (demo == null) throw const ApiException('The demo is not available right now.');
      await state.signIn(demoServer, await api.post('auth/login', {'username': demo['username'], 'password': demo['password']}), demo: true);
    } on ApiException catch (error) {
      if (mounted) setState(() => _problem = error.unreachable ? 'Could not reach the demo. Check your connection.' : error.message);
    } finally {
      api.close();
      if (mounted) setState(() => _opening = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: Column(
      children: [
        SizedBox(
          height: MediaQuery.sizeOf(context).height * 0.38,
          width: double.infinity,
          child: const Valley(alignment: Alignment(0.81, 0)),
        ),
        Expanded(child: _welcome(context)),
      ],
    ),
  );

  Widget _welcome(BuildContext context) => _Page(
    top: false,
    foot: [
      if (_problem case final problem?) Padding(padding: const EdgeInsets.only(bottom: 12), child: Problem(problem)),
      FilledButton(
        onPressed: () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => const ConnectScreen())),
        child: const Text('Connect to my server'),
      ),
      const SizedBox(height: 10),
      OutlinedButton(onPressed: _opening ? null : _demo, child: Text(_opening ? 'Opening the demo…' : 'Try the demo')),
      TextButton(onPressed: () => showSheet<void>(context, const _NoServer()), child: const Text('I don’t have a server yet')),
    ],
    children: [
      const SizedBox(height: 16),
      Row(
        children: [
          const Mark(size: 36),
          const SizedBox(width: 10),
          Text('Worthnook', style: display(22, color: context.tones.ink, weight: 800)),
        ],
      ),
      const SizedBox(height: 18),
      Text('Always know what’s left.', style: display(40, color: context.tones.ink, weight: 800)),
      const SizedBox(height: 14),
      Text(
        'Give your money a job, log what you spend, and see what each category has left. It all stays on your own server.',
        style: text(18, color: context.tones.quiet),
      ),
    ],
  );
}

class _NoServer extends StatelessWidget {
  const _NoServer();
  static const _prompt = 'Install Worthnook on this machine and set up my budget with me. Follow https://worthnook.app/install.md';

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Text('Get a server', style: display(24, color: context.tones.ink)),
      const SizedBox(height: 10),
      Text(
        'Worthnook runs on a computer or server of your own, with Docker. Send this to your coding agent on that machine, or follow the guide.',
        style: text(16, color: context.tones.quiet),
      ),
      const SizedBox(height: 16),
      Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: context.tones.muted, borderRadius: BorderRadius.circular(14)),
        child: Text(_prompt, style: text(15)),
      ),
      const SizedBox(height: 16),
      FilledButton(
        onPressed: () async {
          final messenger = ScaffoldMessenger.of(context);
          await Clipboard.setData(const ClipboardData(text: _prompt));
          if (context.mounted) Navigator.pop(context);
          say(messenger, 'Copied. Paste it into your agent.');
        },
        child: const Text('Copy for my agent'),
      ),
      const SizedBox(height: 10),
      OutlinedButton(
        onPressed: () => launchUrl(Uri.parse('https://worthnook.app/docs/self-hosting/'), mode: LaunchMode.externalApplication),
        child: const Text('Open the install guide'),
      ),
    ],
  );
}

class ConnectScreen extends StatefulWidget {
  const ConnectScreen({super.key});

  @override
  State<ConnectScreen> createState() => _ConnectScreenState();
}

class _ConnectScreenState extends State<ConnectScreen> {
  final _address = TextEditingController();
  bool _looking = false;
  String? _problem;

  @override
  void dispose() {
    _address.dispose();
    super.dispose();
  }

  Future<void> _connect() async {
    if (_looking) return;
    final List<Uri> candidates;
    try {
      candidates = addressesToTry(_address.text);
    } on FormatException catch (error) {
      return setState(() => _problem = error.message);
    }
    setState(() {
      _looking = true;
      _problem = null;
    });
    final state = AppScope.read(context);
    ApiException? failure;
    for (final server in candidates) {
      final api = state.connect(server);
      try {
        final status = await api.get('auth/status');
        if (status['setupRequired'] is! bool) throw const ApiException('This address answered, but not as a Worthnook server.', status: 200);
        if (!mounted) return;
        setState(() => _looking = false);
        await Navigator.push(
          context,
          MaterialPageRoute<void>(
            builder: (_) => status['setupRequired'] == true ? SetupScreen(server: server, status: status) : SignInScreen(server: server),
          ),
        );
        return;
      } on ApiException catch (error) {
        // The first address is the one they typed, so its answer says more.
        if (failure == null || failure.unreachable) failure = error;
      } finally {
        api.close();
      }
    }
    if (!mounted) return;
    final home = isHomeNetwork(candidates.first.host);
    setState(() {
      _looking = false;
      _problem = failure!.unreachable
          ? '${failure.message} ${home ? 'Check that this phone is on the same network, or connected to your VPN.' : 'Check the address, and that it opens in your browser.'}'
          : failure.message;
    });
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(),
    body: _Page(
      foot: [BusyButton(label: 'Continue', busy: _looking, onPressed: _connect)],
      children: [
        Text('Where is your Worthnook?', style: display(30, color: context.tones.ink, weight: 800)),
        const SizedBox(height: 10),
        Text('Enter the address you open it at in a browser.', style: text(16, color: context.tones.quiet)),
        const SizedBox(height: 24),
        TextField(
          controller: _address,
          autofocus: true,
          autocorrect: false,
          enableSuggestions: false,
          keyboardType: TextInputType.url,
          textInputAction: TextInputAction.go,
          autofillHints: const [AutofillHints.url],
          onSubmitted: (_) => _connect(),
          decoration: const InputDecoration(labelText: 'Server address', hintText: 'budget.example.com'),
        ),
        if (_problem case final problem?) Padding(padding: const EdgeInsets.only(top: 16), child: Problem(problem)),
      ],
    ),
  );
}

class SignInScreen extends StatefulWidget {
  const SignInScreen({super.key, required this.server, this.username = ''});
  final Uri server;
  final String username;

  @override
  State<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends State<SignInScreen> {
  late final _username = TextEditingController(text: widget.username);
  final _secret = TextEditingController();
  bool _withCode = false, _busy = false, _show = false;
  String? _problem;

  @override
  void dispose() {
    _username.dispose();
    _secret.dispose();
    super.dispose();
  }

  Future<void> _signIn() async {
    if (_busy) return;
    if (_username.text.trim().isEmpty || _secret.text.isEmpty) {
      return setState(() => _problem = _withCode ? 'Enter your username and a recovery code.' : 'Enter your username and password.');
    }
    setState(() {
      _busy = true;
      _problem = null;
    });
    final state = AppScope.read(context);
    final navigator = Navigator.of(context);
    final api = state.connect(widget.server);
    final username = _username.text.trim().toLowerCase();
    try {
      final reply = _withCode
          ? await api.post('auth/recovery/login', {'username': username, 'code': _secret.text.trim()})
          : await api.post('auth/login', {'username': username, 'password': _secret.text});
      TextInput.finishAutofillContext();
      await state.signIn(widget.server, reply);
      navigator.popUntil((route) => route.isFirst);
    } on ApiException catch (error) {
      if (mounted) setState(() => _problem = error.message);
    } finally {
      api.close();
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(),
    body: _Page(
      foot: [BusyButton(label: 'Log in', busy: _busy, onPressed: _signIn)],
      children: [
        Text('Log in', style: display(30, color: context.tones.ink, weight: 800)),
        const SizedBox(height: 10),
        Text(widget.server.authority, style: text(16, color: context.tones.quiet)),
        const SizedBox(height: 24),
        AutofillGroup(
          child: Column(
            children: [
              TextField(
                controller: _username,
                autofocus: widget.username.isEmpty,
                autocorrect: false,
                enableSuggestions: false,
                textInputAction: TextInputAction.next,
                autofillHints: const [AutofillHints.username],
                decoration: const InputDecoration(labelText: 'Username'),
              ),
              const SizedBox(height: 14),
              TextField(
                key: ValueKey(_withCode),
                controller: _secret,
                obscureText: !_withCode && !_show,
                autocorrect: false,
                enableSuggestions: false,
                textCapitalization: _withCode ? TextCapitalization.characters : TextCapitalization.none,
                textInputAction: TextInputAction.go,
                autofillHints: _withCode ? null : const [AutofillHints.password],
                onSubmitted: (_) => _signIn(),
                decoration: InputDecoration(
                  labelText: _withCode ? 'Recovery code' : 'Password',
                  suffixIcon: _withCode
                      ? null
                      : IconButton(
                          tooltip: _show ? 'Hide password' : 'Show password',
                          icon: Icon(_show ? Icons.visibility_off_outlined : Icons.visibility_outlined),
                          onPressed: () => setState(() => _show = !_show),
                        ),
                ),
              ),
            ],
          ),
        ),
        if (_problem case final problem?) Padding(padding: const EdgeInsets.only(top: 16), child: Problem(problem)),
        const SizedBox(height: 8),
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton(
            onPressed: () => setState(() {
              _withCode = !_withCode;
              _secret.clear();
              _problem = null;
            }),
            child: Text(_withCode ? 'Use my password' : 'Use a recovery code'),
          ),
        ),
        if (!_withCode)
          Padding(
            padding: const EdgeInsets.only(left: 12),
            child: Text('Only have a passkey? Log in on the web and add a password in Settings.', style: text(14, color: context.tones.quiet)),
          ),
      ],
    ),
  );
}

const currencies = [
  'INR',
  'USD',
  'EUR',
  'GBP',
  'AED',
  'AUD',
  'BDT',
  'BRL',
  'CAD',
  'CHF',
  'CNY',
  'DKK',
  'HKD',
  'IDR',
  'JPY',
  'KRW',
  'KWD',
  'LKR',
  'MXN',
  'MYR',
  'NOK',
  'NPR',
  'NZD',
  'PHP',
  'PLN',
  'SAR',
  'SEK',
  'SGD',
  'THB',
  'TRY',
  'VND',
  'ZAR',
];

/// The first person on a new server makes the owner's login.
class SetupScreen extends StatefulWidget {
  const SetupScreen({super.key, required this.server, required this.status});
  final Uri server;
  final Json status;

  @override
  State<SetupScreen> createState() => _SetupScreenState();
}

class _SetupScreenState extends State<SetupScreen> {
  final _name = TextEditingController(), _username = TextEditingController(), _password = TextEditingController();
  late String _currency = widget.status['currencyCode'] as String;
  bool _busy = false, _show = false, _tried = false;
  String? _problem;

  @override
  void dispose() {
    _name.dispose();
    _username.dispose();
    _password.dispose();
    super.dispose();
  }

  String? get _usernameProblem =>
      RegExp(r'^[a-z0-9][a-z0-9._-]{1,31}$').hasMatch(_username.text.trim().toLowerCase()) ? null : 'Use 2 to 32 letters, digits, dots, dashes or underscores.';
  String? get _passwordProblem => _password.text.length >= 8 ? null : 'Use at least 8 characters.';

  Future<void> _create() async {
    setState(() {
      _tried = true;
      _problem = null;
    });
    if (_busy || _usernameProblem != null || _passwordProblem != null) return;
    setState(() => _busy = true);
    final state = AppScope.read(context);
    final navigator = Navigator.of(context);
    final api = state.connect(widget.server);
    final username = _username.text.trim().toLowerCase();
    try {
      final reply = await api.post('auth/setup', {
        'username': username,
        'password': _password.text,
        if (_name.text.trim().isNotEmpty) 'name': _name.text.trim(),
      });
      TextInput.finishAutofillContext();
      final signedIn = state.connect(widget.server, token: reply['token'] as String);
      var currencyFailed = false;
      try {
        await signedIn.patch('settings', {
          if (_currency != widget.status['currencyCode']) 'currencyCode': _currency,
          'timezone': (await FlutterTimezone.getLocalTimezone()).identifier,
        });
      } on ApiException {
        currencyFailed = _currency != widget.status['currencyCode'];
      } finally {
        signedIn.close();
      }
      if (!mounted) return;
      await navigator.pushReplacement(
        MaterialPageRoute<void>(
          builder: (_) => RecoveryCodesScreen(
            codes: (reply['recoveryCodes'] as List).cast<String>(),
            currencyFailed: currencyFailed,
            onDone: () async {
              await state.signIn(widget.server, reply);
              navigator.popUntil((route) => route.isFirst);
            },
          ),
        ),
      );
    } on ApiException catch (error) {
      if (!mounted) return;
      if (error.code == 'already_setup' || error.unreachable) {
        // A lost answer may hide a login that was made, so asking again could only fail.
        setState(
          () => _problem = error.unreachable
              ? 'The server did not answer. Your login may have been made. Go back and connect again to find out.'
              : 'This server already has an owner. Go back and log in.',
        );
      } else {
        setState(() => _problem = error.message);
      }
    } finally {
      api.close();
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(),
    body: _Page(
      foot: [BusyButton(label: 'Create my login', busy: _busy, onPressed: _create)],
      children: [
        Text('You’re the first one here', style: display(30, color: context.tones.ink, weight: 800)),
        const SizedBox(height: 10),
        Text('Create the owner login for ${widget.server.authority}. You can invite your household later.', style: text(16, color: context.tones.quiet)),
        const SizedBox(height: 24),
        AutofillGroup(
          child: Column(
            children: [
              TextField(
                controller: _name,
                autofocus: true,
                textCapitalization: TextCapitalization.words,
                textInputAction: TextInputAction.next,
                autofillHints: const [AutofillHints.name],
                decoration: const InputDecoration(labelText: 'Your name (optional)'),
              ),
              const SizedBox(height: 14),
              TextField(
                controller: _username,
                autocorrect: false,
                enableSuggestions: false,
                textInputAction: TextInputAction.next,
                autofillHints: const [AutofillHints.newUsername],
                onChanged: (_) => setState(() {}),
                decoration: InputDecoration(labelText: 'Username', errorText: _tried ? _usernameProblem : null),
              ),
              const SizedBox(height: 14),
              TextField(
                controller: _password,
                obscureText: !_show,
                autocorrect: false,
                enableSuggestions: false,
                autofillHints: const [AutofillHints.newPassword],
                onChanged: (_) => setState(() {}),
                decoration: InputDecoration(
                  labelText: 'Password',
                  helperText: 'At least 8 characters',
                  errorText: _tried ? _passwordProblem : null,
                  suffixIcon: IconButton(
                    tooltip: _show ? 'Hide password' : 'Show password',
                    icon: Icon(_show ? Icons.visibility_off_outlined : Icons.visibility_outlined),
                    onPressed: () => setState(() => _show = !_show),
                  ),
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 14),
        if (widget.status['currencyLocked'] == false)
          DropdownButtonFormField<String>(
            initialValue: _currency,
            decoration: const InputDecoration(labelText: 'Currency', helperText: 'You can’t change this after you add an account.'),
            items: [
              for (final code in {_currency, ...currencies}) DropdownMenuItem(value: code, child: Text(code)),
            ],
            onChanged: (code) => setState(() => _currency = code!),
          ),
        if (_problem case final problem?) Padding(padding: const EdgeInsets.only(top: 16), child: Problem(problem)),
      ],
    ),
  );
}

class RecoveryCodesScreen extends StatefulWidget {
  const RecoveryCodesScreen({super.key, required this.codes, required this.onDone, this.currencyFailed = false});
  final List<String> codes;
  final Future<void> Function() onDone;
  final bool currencyFailed;

  @override
  State<RecoveryCodesScreen> createState() => _RecoveryCodesScreenState();
}

class _RecoveryCodesScreenState extends State<RecoveryCodesScreen> {
  bool _saved = false, _busy = false;

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: false,
    child: Scaffold(
      body: _Page(
        foot: [
          CheckboxListTile(
            value: _saved,
            onChanged: (value) => setState(() => _saved = value!),
            contentPadding: EdgeInsets.zero,
            controlAffinity: ListTileControlAffinity.leading,
            title: const Text('I saved these codes'),
          ),
          const SizedBox(height: 8),
          BusyButton(
            label: 'Continue',
            busy: _busy,
            onPressed: !_saved
                ? null
                : () async {
                    setState(() => _busy = true);
                    await widget.onDone();
                  },
          ),
        ],
        children: [
          const SizedBox(height: 24),
          Text('Save your recovery codes', style: display(30, color: context.tones.ink, weight: 800)),
          const SizedBox(height: 10),
          Text(
            'If you forget your password, one of these logs you in. Each works once, and they are shown only now.',
            style: text(16, color: context.tones.quiet),
          ),
          const SizedBox(height: 20),
          Surface(
            padding: const EdgeInsets.all(16),
            children: [
              for (final code in widget.codes)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 3),
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    alignment: Alignment.centerLeft,
                    child: Text(
                      code,
                      style: const TextStyle(fontFamily: 'Menlo', fontFamilyFallback: ['monospace'], fontSize: 13),
                    ),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            icon: const Icon(Icons.copy_outlined, size: 20),
            label: const Text('Copy all'),
            onPressed: () async {
              final messenger = ScaffoldMessenger.of(context);
              await Clipboard.setData(ClipboardData(text: widget.codes.join('\n')));
              say(messenger, 'Copied. Paste them into your password manager.');
            },
          ),
          if (widget.currencyFailed)
            const Padding(
              padding: EdgeInsets.only(top: 16),
              child: Problem('Could not set the currency. Choose it in Settings on the web before you add an account.'),
            ),
        ],
      ),
    ),
  );
}
