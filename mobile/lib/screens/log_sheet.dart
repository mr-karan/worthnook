import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/dates.dart';
import '../core/ledger.dart';
import '../core/place.dart';
import '../core/receipt.dart';
import '../theme.dart';
import '../widgets.dart';
import 'places.dart';
import 'tag_picker.dart';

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
  late List<String> _tags = widget.editing?.tags ?? const [];
  bool _changedTags = false;
  // The same ID each time Save is pressed, so a lost answer cannot save it twice.
  final _id = newId();
  List<Json> _suggestions = const [];
  Timer? _settle;
  bool _busy = false, _unreachable = false, _reading = false, _fromReceipt = false;
  // Where the phone is, and what they chose on the map instead.
  Future<void>? _finding;
  Place? _here;
  PlaceChoice? _chosenPlace;
  String? _problem;

  @override
  void initState() {
    super.initState();
    if (widget.editing != null) return;
    unawaited(_suggest());
    if (AppScope.read(context).places) _finding = _find();
  }

  Future<void> _find() async {
    final here = await findPlace();
    if (!mounted) return;
    setState(() {
      _here = here;
      _finding = null;
    });
  }

  /// The phone is where the money is spent only while they log it that day.
  bool get _isHere => widget.editing == null && _flow == Flow.spent && _date == _ledger.today;

  Place? get _place => _flow == Flow.transfer
      ? null
      : _chosenPlace != null
      ? _chosenPlace!.place
      : widget.editing?.place ?? (_isHere ? _here : null);

  bool get _showsPlace => _flow != Flow.transfer && (_place != null || AppScope.read(context).places && (widget.editing?.hasPlaces ?? true));

  Future<void> _pickPlace() async {
    final near = _here ?? _ledger.transactions.map((entry) => entry.place).nonNulls.firstOrNull;
    final chosen = await PlacePicker.open(context, place: _place, near: near);
    if (chosen != null) setState(() => _chosenPlace = chosen);
  }

  Future<void> _scan() async {
    final camera = await Receipt.hasCamera();
    if (!mounted) return;
    FocusScope.of(context).unfocus();
    final how = camera
        ? await Picker.open(context, 'Scan a receipt', const [
            Choice('scan', 'Take a photo', Icons.photo_camera_outlined),
            Choice('choose', 'Choose a photo or screenshot', Icons.photo_outlined),
          ], null)
        : 'choose';
    if (how == null || !mounted) return;
    final api = AppScope.read(context).api;
    setState(() => _problem = null);
    try {
      final words = how == 'scan' ? await Receipt.scan() : await Receipt.choose();
      if (words == null || !mounted) return;
      setState(() => _reading = true);
      // The assistant may help the server with it, which takes longer than a save.
      final draft = await api.post('receipts/read', {'text': words}, patience: const Duration(seconds: 60));
      if (mounted) setState(() => _fill(draft));
    } on ApiException catch (error) {
      if (mounted) setState(() => _problem = error.message);
    } finally {
      if (mounted) setState(() => _reading = false);
    }
  }

  void _fill(Json draft) {
    _fromReceipt = true;
    final cents = draft['amountCents'] as int?;
    if (cents == null) {
      _problem = 'The total is hard to read. Enter it yourself.';
    } else {
      _amount.text = _ledger.money.input(cents);
    }
    _payee.text = draft['payeeName'] as String? ?? _payee.text;
    if (!_chose) _categoryId = draft['categoryId'] as String? ?? _categoryId;
    if (_ledger.accountById.containsKey(draft['accountId'])) _accountId = draft['accountId'] as String;
    _date = draft['date'] as String? ?? _date;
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
      final known = reply['categoryId'] as String?;
      // Correcting a receipt's shop name keeps the category that came with it.
      if (known != null || !_fromReceipt) setState(() => _categoryId = known);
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
      if (_changedTags) 'tags': _tags,
      if (widget.editing == null ? _place != null : _chosenPlace != null) 'location': _place?.json,
    };
  }

  Future<void> _save({bool changeReconciled = false}) async {
    if (_busy || _draft() == null) return;
    setState(() {
      _busy = true;
      _unreachable = false;
    });
    if (_isHere && _chosenPlace == null) await _finding?.timeout(const Duration(seconds: 4), onTimeout: () {});
    if (!mounted) return;
    final draft = _draft()!;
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

  Future<void> _pickTags() async {
    final picked = await TagPicker.open(context, _tags);
    if (picked != null) {
      setState(() {
        _tags = picked;
        _changedTags = true;
      });
    }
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

  Future<void> _pickCategory() async {
    final choices = _flow == Flow.received
        ? [for (final (id, name) in _ledger.income) Choice(id, name, iconFor(name)), ...spendingChoices(_ledger)]
        : spendingChoices(_ledger);
    final picked = await Picker.open(context, 'Category', choices, _categoryId);
    if (picked != null) {
      setState(() {
        _categoryId = picked;
        _chose = true;
      });
    }
  }

  Future<void> _pickAccount({bool to = false}) async {
    final picked = await Picker.open(
      context,
      to
          ? 'To'
          : _flow == Flow.received
          ? 'Into'
          : 'Paid from',
      accountChoices(_ledger),
      to ? _toAccountId : _accountId,
    );
    if (picked != null) setState(() => to ? _toAccountId = picked : _accountId = picked);
  }

  Widget _accountMark(String? id) {
    final account = _ledger.accountById[id];
    return BrandMark(account?.name, icon: accountIcon(account?.kind), isAccount: true, size: Choose.markSize);
  }

  Widget _payeeChip(Json suggestion) {
    final name = suggestion['payeeName'] as String;
    final logo = AppScope.of(context).brands?.logo(name);
    return ActionChip(
      avatar: logo == null ? null : BrandMark(name, icon: Icons.storefront_outlined, size: 24),
      label: Text(name),
      onPressed: () => setState(() => _use(suggestion)),
    );
  }

  @override
  Widget build(BuildContext context) {
    final money = _ledger.money;
    final typed = _payee.text.trim().toLowerCase();
    final chips = _suggestions
        .where((item) => (item['payeeName'] as String).toLowerCase() != typed && (item['payeeName'] as String).toLowerCase().contains(typed))
        .take(6)
        .toList();
    return FormSheet(
      problem: _problem,
      problemAction: _unreachable ? TextButton(onPressed: _keep, child: const Text('Keep it on this phone and send it later')) : null,
      button: BusyButton(label: 'Save', busy: _busy, onPressed: _reading ? null : _save),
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
        if (Receipt.canRead && widget.editing == null && _flow == Flow.spent)
          Center(
            child: TextButton.icon(
              key: const Key('scan'),
              onPressed: _reading || _busy ? null : _scan,
              icon: _reading
                  ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.document_scanner_outlined, size: 20),
              label: Text(_reading ? 'Reading the receipt…' : 'Scan a receipt'),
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
                itemBuilder: (_, index) => Center(child: _payeeChip(chips[index])),
              ),
            ),
        ],
        const SizedBox(height: 12),
        Surface(
          children: ruled([
            if (_flow != Flow.transfer)
              Choose(
                mark: RoundIcon(_categoryId == null ? Icons.sell_outlined : iconFor(_ledger.categoryName(_categoryId)), size: Choose.markSize),
                label: 'Category',
                value: _categoryId == null ? 'Choose' : _ledger.categoryName(_categoryId),
                onTap: _pickCategory,
              ),
            Choose(
              mark: _accountMark(_accountId),
              label: switch (_flow) {
                Flow.spent => 'Paid from',
                Flow.received => 'Into',
                Flow.transfer => 'From',
              },
              value: _ledger.accountName(_accountId),
              onTap: _pickAccount,
            ),
            if (_flow == Flow.transfer)
              Choose(
                mark: _accountMark(_toAccountId),
                label: 'To',
                value: _toAccountId == null ? 'Choose' : _ledger.accountName(_toAccountId!),
                onTap: () => _pickAccount(to: true),
              ),
            Choose(
              mark: const RoundIcon(Icons.calendar_today_outlined, size: Choose.markSize),
              label: 'Date',
              value: humanDay(_date, _ledger.today),
              onTap: _pickDate,
            ),
            if (_showsPlace)
              Choose(
                key: const Key('place'),
                mark: const RoundIcon(Icons.place_outlined, size: Choose.markSize),
                label: 'Place',
                value: _place?.label ?? (_isHere && _finding != null && _chosenPlace == null ? 'Finding it…' : 'None'),
                onTap: _pickPlace,
              ),
            if (_tags.isNotEmpty)
              Choose(
                mark: const RoundIcon(Icons.tag, size: Choose.markSize),
                label: 'Tags',
                value: _tags.join(', '),
                onTap: _pickTags,
              ),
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
          ),
        Row(
          children: [
            if (!_showNotes) TextButton(onPressed: () => setState(() => _showNotes = true), child: const Text('Add a note')),
            if (_tags.isEmpty) TextButton(key: const Key('tags'), onPressed: _pickTags, child: const Text('Add tags')),
          ],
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

/// A row of a form that opens a list to choose from.
class Choose extends StatelessWidget {
  const Choose({super.key, required this.mark, required this.label, required this.value, required this.onTap});
  static const markSize = 32.0;

  final Widget mark;
  final String label, value;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => InkWell(
    onTap: onTap,
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      child: Row(
        children: [
          mark,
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
  const Choice(this.id, this.name, this.icon, [this.detail, this.bad = false, this.isAccount = false]);
  final String id, name;
  final IconData icon;
  final String? detail;
  final bool bad, isAccount;
}

List<Choice> spendingChoices(Ledger ledger) => [
  for (final row in ledger.spending) Choice(row.id, row.name, iconFor(row.name), '${ledger.money.format(row.available)} left', row.available < 0),
];

List<Choice> accountChoices(Ledger ledger) => [
  for (final account in ledger.accounts) Choice(account.id, account.name, accountIcon(account.kind), ledger.money.format(account.balance), false, true),
];

class Picker extends StatefulWidget {
  const Picker({super.key, required this.title, required this.choices, this.selected});

  static Future<String?> open(BuildContext context, String title, List<Choice> choices, String? selected) =>
      showSheet<String>(context, Picker(title: title, choices: choices, selected: selected));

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
                leading: choice.isAccount ? BrandMark(choice.name, icon: choice.icon, isAccount: true) : RoundIcon(choice.icon),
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
