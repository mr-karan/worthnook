import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/dates.dart';
import '../core/ledger.dart';
import '../theme.dart';
import '../widgets.dart';

enum Flow { spent, received, transfer }

/// One form to log an entry, and to correct one.
class LogSheet extends StatefulWidget {
  const LogSheet({super.key, this.editing, this.categoryId, required this.messenger});
  final Entry? editing;
  final String? categoryId;
  final ScaffoldMessengerState messenger;

  static Future<void> open(BuildContext context, {Entry? editing, String? categoryId}) =>
      showSheet<void>(context, LogSheet(editing: editing, categoryId: categoryId, messenger: ScaffoldMessenger.of(context)), scrolls: false);

  @override
  State<LogSheet> createState() => _LogSheetState();
}

class _LogSheetState extends State<LogSheet> {
  late final Ledger _ledger = AppScope.read(context).ledger!;
  late final _amount = TextEditingController(text: widget.editing == null ? '' : _ledger.money.input(widget.editing!.amount));
  late final _payee = TextEditingController(text: widget.editing?.payee ?? '');
  late final _notes = TextEditingController(text: widget.editing?.notes ?? '');
  late Flow _flow = (widget.editing?.amount ?? -1) < 0 ? Flow.spent : Flow.received;
  late String _accountId = widget.editing?.accountId ?? _usualAccount();
  String? _toAccountId;
  late String? _categoryId = widget.editing?.categoryId ?? widget.categoryId;
  late bool _chose = _categoryId != null;
  late String _date = widget.editing?.date ?? _ledger.today;
  late bool _showNotes = _notes.text.isNotEmpty;
  // The same ID each time Save is pressed, so a lost answer cannot save it twice.
  final _id = newId();
  List<Json> _suggestions = const [];
  Timer? _settle;
  bool _busy = false, _unreachable = false;
  String? _problem;

  @override
  void initState() {
    super.initState();
    if (widget.editing == null) unawaited(_suggest());
  }

  @override
  void dispose() {
    _settle?.cancel();
    _amount.dispose();
    _payee.dispose();
    _notes.dispose();
    super.dispose();
  }

  String _usualAccount() {
    for (final entry in _ledger.transactions) {
      if (entry.amount < 0 && entry.transferGroup == null && _ledger.accountById.containsKey(entry.accountId)) return entry.accountId;
    }
    return _ledger.accounts.first.id;
  }

  Future<void> _suggest() async {
    try {
      final reply = await AppScope.read(context).api.get('payees/suggestions');
      if (mounted) setState(() => _suggestions = (reply['suggestions'] as List).cast<Json>());
    } on ApiException {
      // Suggestions only save typing.
    }
  }

  void _payeeChanged() {
    _settle?.cancel();
    setState(() {});
    if (_payee.text.trim().isEmpty || _chose || _flow == Flow.transfer) return;
    _settle = Timer(const Duration(milliseconds: 250), _recall);
  }

  /// The server remembers the category each payee was last filed under.
  Future<void> _recall() async {
    final payee = _payee.text.trim(), flow = _flow;
    try {
      final reply = await AppScope.read(context).api.get('payees/category', {'payee': payee, if (flow == Flow.received) 'direction': 'in'});
      if (!mounted || _chose || _payee.text.trim() != payee || _flow != flow) return;
      setState(() => _categoryId = reply['categoryId'] as String?);
    } on ApiException {
      // They can still choose one.
    }
  }

  void _use(Json suggestion) {
    _payee.text = suggestion['payeeName'] as String;
    if (_ledger.accountById.containsKey(suggestion['accountId'])) _accountId = suggestion['accountId'] as String;
    _payeeChanged();
  }

  Json? _draft() {
    final cents = _ledger.money.parse(_amount.text);
    final problem = cents == null || cents == 0
        ? 'Enter an amount.'
        : _flow == Flow.transfer && (_toAccountId == null || _toAccountId == _accountId)
        ? 'Choose the account the money went to.'
        : null;
    setState(() => _problem = problem);
    if (problem != null) return null;
    final payee = _payee.text.trim(), notes = _notes.text.trim();
    return {
      'accountId': _accountId,
      'amountCents': _flow == Flow.received ? cents : -cents!,
      'date': _date,
      'categoryId': _flow == Flow.transfer ? null : _categoryId,
      'payeeName': payee.isEmpty || _flow == Flow.transfer ? null : payee,
      'notes': notes.isEmpty ? null : notes,
      if (_flow == Flow.transfer) 'transferAccountId': _toAccountId,
    };
  }

  Future<void> _save({bool changeReconciled = false}) async {
    if (_busy) return;
    final draft = _draft();
    if (draft == null) return;
    setState(() {
      _busy = true;
      _unreachable = false;
    });
    final state = AppScope.read(context);
    final navigator = Navigator.of(context);
    try {
      final reply = await state.change(
        (api) => widget.editing == null
            ? AppState.createOnce(api, {'id': _id, ...draft})
            : api.patch('transactions/${widget.editing!.id}', {
                ...draft,
                'expectedUpdatedAt': widget.editing!.updatedAt,
                if (changeReconciled) 'changeReconciled': true,
              }),
      );
      final changeId = widget.editing == null ? reply['changeId'] : await state.lastChange('update_transaction');
      unawaited(HapticFeedback.lightImpact());
      navigator.pop();
      sayWithUndo(widget.messenger, state, _saved(state, draft), changeId);
    } on SignedOut {
      navigator.pop();
    } on ApiException catch (error) {
      if (!mounted) return;
      if (error.code == 'entry_reconciled') {
        setState(() => _busy = false);
        if (await confirm(
          context,
          title: 'Change a checked entry?',
          body: 'This entry is part of a balance you matched to your statement. Changing it can make that balance wrong.',
          action: 'Change it',
        )) {
          await _save(changeReconciled: true);
        }
        return;
      }
      setState(() {
        _unreachable = error.unreachable && widget.editing == null && _flow == Flow.spent && state.keeps;
        _problem = error.unreachable ? '${error.message} This is not saved.' : error.message;
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// What was saved, and what the category has left because of it.
  String _saved(AppState state, Json draft) {
    final now = state.ledger ?? _ledger;
    final amount = now.money.format((draft['amountCents'] as int).abs());
    final what = draft['payeeName'] == null ? 'Saved $amount.' : 'Saved $amount at ${draft['payeeName']}.';
    final row = now.rowById[draft['categoryId']];
    if (row == null || _flow != Flow.spent || state.offline) return what;
    return row.available < 0
        ? '$what ${row.name} is over by ${now.money.format(-row.available)}.'
        : '$what ${row.name} has ${now.money.format(row.available)} left.';
  }

  Future<void> _keep() async {
    final draft = _draft();
    if (draft == null) return;
    final navigator = Navigator.of(context);
    await AppScope.read(context).keepExpense({'id': _id, ...draft});
    navigator.pop();
    say(widget.messenger, 'Kept on this phone. It will be sent when your server answers.');
  }

  Future<void> _pickDate() async {
    final today = parseDay(_ledger.today);
    final picked = await showDatePicker(
      context: context,
      initialDate: parseDay(_date),
      firstDate: DateTime.utc(2000),
      lastDate: today.add(const Duration(days: 366)),
      currentDate: today,
    );
    if (picked != null) setState(() => _date = formatDay(picked));
  }

  Future<String?> _pick(String title, List<Choice> choices, String? selected) =>
      showSheet<String>(context, Picker(title: title, choices: choices, selected: selected));

  Future<void> _pickCategory() async {
    final choices = _flow == Flow.received
        ? [for (final (id, name) in _ledger.income) Choice(id, name, iconFor(name)), ..._spendingChoices()]
        : _spendingChoices();
    final picked = await _pick('Category', choices, _categoryId);
    if (picked != null) {
      setState(() {
        _categoryId = picked;
        _chose = true;
      });
    }
  }

  List<Choice> _spendingChoices() => [
    for (final row in _ledger.spending) Choice(row.id, row.name, iconFor(row.name), '${_ledger.money.format(row.available)} left', row.available < 0),
  ];

  Future<void> _pickAccount({bool to = false}) async {
    final picked = await _pick(
      to
          ? 'To'
          : _flow == Flow.received
          ? 'Into'
          : 'Paid from',
      [for (final account in _ledger.accounts) Choice(account.id, account.name, accountIcon(account.kind), _ledger.money.format(account.balance))],
      to ? _toAccountId : _accountId,
    );
    if (picked != null) setState(() => to ? _toAccountId = picked : _accountId = picked);
  }

  @override
  Widget build(BuildContext context) {
    final money = _ledger.money;
    final typed = _payee.text.trim().toLowerCase();
    final chips = _suggestions
        .where((item) => (item['payeeName'] as String).toLowerCase() != typed && (item['payeeName'] as String).toLowerCase().contains(typed))
        .take(6)
        .toList();
    final form = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (widget.editing == null)
          SegmentedButton<Flow>(
            showSelectedIcon: false,
            segments: [
              const ButtonSegment(value: Flow.spent, label: Text('Spent')),
              const ButtonSegment(value: Flow.received, label: Text('Received')),
              if (_ledger.accounts.length > 1) const ButtonSegment(value: Flow.transfer, label: Text('Transfer')),
            ],
            selected: {_flow},
            onSelectionChanged: (value) => setState(() {
              _flow = value.first;
              if (!_chose || _flow == Flow.transfer) _categoryId = widget.categoryId;
              _problem = null;
            }),
          )
        else
          Text('Edit entry', style: display(24, color: context.tones.ink)),
        const SizedBox(height: 8),
        Center(
          child: IntrinsicWidth(
            child: TextField(
              key: const Key('amount'),
              controller: _amount,
              autofocus: widget.editing == null,
              textAlign: TextAlign.center,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              inputFormatters: [AmountFormatter(money)],
              style: display(56, color: context.tones.ink, weight: 650),
              onChanged: (_) {
                if (_problem != null) setState(() => _problem = null);
              },
              decoration: InputDecoration(
                filled: false,
                border: InputBorder.none,
                enabledBorder: InputBorder.none,
                focusedBorder: InputBorder.none,
                hintText: '0',
                hintStyle: display(56, color: context.tones.edge, weight: 650),
                prefixText: '${money.symbol} ',
                prefixStyle: display(32, color: context.tones.quiet),
              ),
            ),
          ),
        ),
        const SizedBox(height: 8),
        if (_flow != Flow.transfer) ...[
          TextField(
            key: const Key('payee'),
            controller: _payee,
            textCapitalization: TextCapitalization.words,
            textInputAction: TextInputAction.done,
            onChanged: (_) => _payeeChanged(),
            decoration: InputDecoration(labelText: _flow == Flow.spent ? 'Where?' : 'From whom?'),
          ),
          if (chips.isNotEmpty && _flow == Flow.spent)
            SizedBox(
              height: 56,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: chips.length,
                separatorBuilder: (_, _) => const SizedBox(width: 8),
                itemBuilder: (_, index) => Center(
                  child: ActionChip(label: Text(chips[index]['payeeName'] as String), onPressed: () => setState(() => _use(chips[index]))),
                ),
              ),
            ),
        ],
        const SizedBox(height: 12),
        Surface(
          children: ruled([
            if (_flow != Flow.transfer)
              _Choose(
                icon: _categoryId == null ? Icons.sell_outlined : iconFor(_ledger.categoryName(_categoryId)),
                label: 'Category',
                value: _categoryId == null ? 'Choose' : _ledger.categoryName(_categoryId),
                onTap: _pickCategory,
              ),
            _Choose(
              icon: accountIcon(_ledger.accountById[_accountId]?.kind),
              label: switch (_flow) {
                Flow.spent => 'Paid from',
                Flow.received => 'Into',
                Flow.transfer => 'From',
              },
              value: _ledger.accountName(_accountId),
              onTap: _pickAccount,
            ),
            if (_flow == Flow.transfer)
              _Choose(
                icon: accountIcon(_ledger.accountById[_toAccountId]?.kind),
                label: 'To',
                value: _toAccountId == null ? 'Choose' : _ledger.accountName(_toAccountId!),
                onTap: () => _pickAccount(to: true),
              ),
            _Choose(icon: Icons.calendar_today_outlined, label: 'Date', value: humanDay(_date, _ledger.today), onTap: _pickDate),
          ]),
        ),
        if (_showNotes)
          Padding(
            padding: const EdgeInsets.only(top: 12),
            child: TextField(
              controller: _notes,
              maxLines: null,
              maxLength: 2000,
              textCapitalization: TextCapitalization.sentences,
              decoration: const InputDecoration(labelText: 'Note', counterText: ''),
            ),
          )
        else
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton(onPressed: () => setState(() => _showNotes = true), child: const Text('Add a note')),
          ),
      ],
    );
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Flexible(
          child: SingleChildScrollView(padding: const EdgeInsets.symmetric(horizontal: 20), child: form),
        ),
        // Always in sight, above the keyboard.
        Padding(
          padding: EdgeInsets.fromLTRB(20, 8, 20, 12 + MediaQuery.paddingOf(context).bottom),
          child: Column(
            children: [
              if (_problem case final problem?)
                Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Problem(
                    problem,
                    action: _unreachable ? TextButton(onPressed: _keep, child: const Text('Keep it on this phone and send it later')) : null,
                  ),
                ),
              BusyButton(label: 'Save', busy: _busy, onPressed: _save),
            ],
          ),
        ),
      ],
    );
  }
}

IconData accountIcon(String? kind) => switch (kind) {
  'credit_card' => Icons.credit_card_outlined,
  'cash' => Icons.payments_outlined,
  _ => Icons.account_balance_outlined,
};

class _Choose extends StatelessWidget {
  const _Choose({required this.icon, required this.label, required this.value, required this.onTap});
  final IconData icon;
  final String label, value;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => InkWell(
    onTap: onTap,
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      child: Row(
        children: [
          Icon(icon, size: 22, color: context.tones.primary),
          const SizedBox(width: 12),
          Text(label, style: text(15, color: context.tones.quiet)),
          const SizedBox(width: 12),
          Expanded(
            child: Text(value, textAlign: TextAlign.end, style: text(16, weight: 600)),
          ),
          const SizedBox(width: 4),
          Icon(Icons.chevron_right, size: 20, color: context.tones.quiet),
        ],
      ),
    ),
  );
}

class Choice {
  const Choice(this.id, this.name, this.icon, [this.detail, this.bad = false]);
  final String id, name;
  final IconData icon;
  final String? detail;
  final bool bad;
}

class Picker extends StatefulWidget {
  const Picker({super.key, required this.title, required this.choices, this.selected});
  final String title;
  final List<Choice> choices;
  final String? selected;

  @override
  State<Picker> createState() => _PickerState();
}

class _PickerState extends State<Picker> {
  String _search = '';

  @override
  Widget build(BuildContext context) {
    final found = widget.choices.where((choice) => choice.name.toLowerCase().contains(_search.toLowerCase())).toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(widget.title, style: display(24, color: context.tones.ink)),
        const SizedBox(height: 14),
        if (widget.choices.length > 8)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: TextField(
              autocorrect: false,
              onChanged: (value) => setState(() => _search = value.trim()),
              decoration: const InputDecoration(hintText: 'Search', prefixIcon: Icon(Icons.search)),
            ),
          ),
        Surface(
          children: ruled([
            for (final choice in found)
              ListTile(
                leading: RoundIcon(choice.icon),
                title: Text(choice.name, style: text(16, weight: choice.id == widget.selected ? 700 : 500)),
                trailing: choice.detail == null ? null : Text(choice.detail!, style: text(14, color: choice.bad ? context.tones.danger : context.tones.quiet)),
                selected: choice.id == widget.selected,
                onTap: () => Navigator.pop(context, choice.id),
              ),
            if (found.isEmpty) const Padding(padding: EdgeInsets.all(20), child: Text('Nothing matches.')),
          ]),
        ),
      ],
    );
  }
}
