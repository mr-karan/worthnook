import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/dates.dart';
import '../core/ledger.dart';
import '../theme.dart';
import '../widgets.dart';
import 'log_sheet.dart';

const cadences = {
  'once': 'Once',
  'weekly': 'Weekly',
  'biweekly': 'Every 2 weeks',
  'monthly': 'Monthly',
  'quarterly': 'Every 3 months',
  'semiannual': 'Every 6 months',
  'yearly': 'Yearly',
};

/// Adds a bill, or changes one. A bill keeps its direction, and what this form does not show stays as it was.
class BillSheet extends StatefulWidget {
  const BillSheet({super.key, this.editing, required this.messenger});
  final Bill? editing;
  final ScaffoldMessengerState messenger;

  static Future<void> open(BuildContext context, {Bill? editing}) =>
      showSheet<void>(context, BillSheet(editing: editing, messenger: ScaffoldMessenger.of(context)), scrolls: false);

  @override
  State<BillSheet> createState() => _BillSheetState();
}

class _BillSheetState extends State<BillSheet> with Saves {
  late final Ledger _ledger = AppScope.read(context).ledger!;
  late final Bill? _bill = widget.editing;
  late final _name = TextEditingController(text: _bill?.name ?? '');
  late final _amount = TextEditingController(text: _bill == null ? '' : _ledger.money.input(_bill.amount));
  late final _nameFocus = FocusNode()..addListener(_recall);
  late String _cadence = _bill?.cadence ?? 'monthly';
  late String? _dueDate = _bill?.nextDueDate;
  late String _accountId = _bill?.accountId ?? (_ledger.accounts.where((account) => !account.isCard).firstOrNull ?? _ledger.accounts.first).id;
  late String? _categoryId = _bill?.categoryId;
  late bool _autopay = _bill?.autopay ?? false;
  late bool _active = _bill?.active ?? true;

  @override
  void dispose() {
    _name.dispose();
    _amount.dispose();
    _nameFocus.dispose();
    super.dispose();
  }

  /// A bill from somebody they have paid before usually goes to the same category.
  Future<void> _recall() async {
    final name = _name.text.trim();
    if (_nameFocus.hasFocus || name.isEmpty || _categoryId != null) return;
    try {
      final reply = await AppScope.read(context).api.get('payees/category', {'payee': name});
      if (mounted && _categoryId == null && _name.text.trim() == name) setState(() => _categoryId = reply['categoryId'] as String?);
    } on ApiException {
      // They can still choose one.
    }
  }

  Future<void> _save() async {
    final name = _name.text.trim(), cents = _ledger.money.parse(_amount.text);
    final problem = name.isEmpty
        ? 'Name the bill.'
        : cents == null || cents == 0
        ? 'Enter an amount.'
        : _dueDate == null
        ? 'Choose when it is due.'
        : null;
    setState(() => this.problem = problem);
    if (problem != null) return;
    final bill = _bill;
    final fields = {
      'name': name,
      'amountCents': bill != null && bill.json['amountCents'] as int > 0 ? cents : -cents!,
      'cadence': _cadence,
      'nextDueDate': _dueDate,
      'accountId': _accountId,
      'categoryId': _categoryId,
      'autopay': _autopay,
      if (bill != null && _active != bill.active) 'active': _active,
      // Something due once has no last date.
      if (bill != null && _cadence == 'once') 'endDate': null,
    };
    await _run(
      (api) => bill == null ? api.post('bills', fields) : api.patch('bills/${bill.id}', fields),
      bill == null ? 'create_bill' : 'update_bill',
      bill == null ? 'Added $name.' : 'Saved $name.',
    );
  }

  Future<void> _delete() async {
    final bill = _bill!;
    if (!await confirm(
      context,
      title: 'Delete ${bill.name}?',
      body: 'This stops the schedule. Past entries stay in Activity.',
      action: 'Delete',
      danger: true,
    )) {
      return;
    }
    await _run((api) => api.delete('bills/${bill.id}'), 'delete_bill', 'Deleted ${bill.name}.');
  }

  Future<void> _run(Future<Json> Function(Api api) change, String operation, String done) =>
      save(widget.messenger, operation, change, (_) => done, unsure: 'Check Bills before you try again.');

  Future<void> _pickDate() async {
    final today = parseDay(_ledger.today);
    final picked = await showDatePicker(
      context: context,
      initialDate: _dueDate == null ? today : parseDay(_dueDate!),
      firstDate: DateTime.utc(2000),
      lastDate: today.add(const Duration(days: 3660)),
      currentDate: today,
    );
    if (picked != null) setState(() => _dueDate = formatDay(picked));
  }

  @override
  Widget build(BuildContext context) {
    final bill = _bill;
    final account = _ledger.accountById[_accountId];
    return FormSheet(
      problem: problem,
      button: BusyButton(label: bill == null ? 'Add bill' : 'Save', busy: busy, onPressed: _save),
      children: [
        Text(bill == null ? 'Add a bill' : 'Edit bill', style: display(24, color: context.tones.ink)),
        const SizedBox(height: 16),
        TextField(
          key: const Key('bill-name'),
          controller: _name,
          focusNode: _nameFocus,
          autofocus: bill == null,
          textCapitalization: TextCapitalization.words,
          textInputAction: TextInputAction.next,
          decoration: const InputDecoration(labelText: 'Name', hintText: 'Rent'),
        ),
        const SizedBox(height: 12),
        AmountField(key: const Key('bill-amount'), money: _ledger.money, controller: _amount),
        const SizedBox(height: 12),
        Surface(
          children: ruled([
            Choose(
              mark: const RoundIcon(Icons.calendar_today_outlined, size: Choose.markSize),
              label: _cadence == 'once' ? 'Due' : 'Next due',
              value: _dueDate == null ? 'Choose' : humanDay(_dueDate!, _ledger.today),
              onTap: _pickDate,
            ),
            Choose(
              mark: const RoundIcon(Icons.repeat, size: Choose.markSize),
              label: 'Repeats',
              value: cadences[_cadence] ?? _cadence,
              onTap: () async {
                final picked = await Picker.open(context, 'Repeats', [
                  for (final MapEntry(key: id, value: name) in cadences.entries) Choice(id, name, id == 'once' ? Icons.looks_one_outlined : Icons.repeat),
                ], _cadence);
                if (picked != null) setState(() => _cadence = picked);
              },
            ),
            Choose(
              mark: RoundIcon(_categoryId == null ? Icons.sell_outlined : iconFor(_ledger.categoryName(_categoryId)), size: Choose.markSize),
              label: 'Category',
              value: _categoryId == null ? 'Choose' : _ledger.categoryName(_categoryId),
              onTap: () async {
                final picked = await Picker.open(context, 'Category', spendingChoices(_ledger), _categoryId);
                if (picked != null) setState(() => _categoryId = picked);
              },
            ),
            Choose(
              mark: BrandMark(account?.name, icon: accountIcon(account?.kind), isAccount: true, size: Choose.markSize),
              label: 'Paid from',
              value: account?.name ?? _bill?.accountName ?? 'Choose',
              onTap: () async {
                final picked = await Picker.open(context, 'Paid from', accountChoices(_ledger), _accountId);
                if (picked != null) setState(() => _accountId = picked);
              },
            ),
            SwitchListTile(
              contentPadding: const EdgeInsets.symmetric(horizontal: 14),
              title: Text('Autopay', style: text(16, weight: 500)),
              subtitle: Text('Your bank pays this on its own.', style: text(14, color: context.tones.quiet)),
              value: _autopay,
              onChanged: (value) => setState(() => _autopay = value),
            ),
            if (bill != null && !bill.active)
              SwitchListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 14),
                title: Text('Make this bill active again', style: text(16, weight: 500)),
                value: _active,
                onChanged: (value) => setState(() => _active = value),
              ),
          ]),
        ),
        if (bill != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: TextButton(
              onPressed: busy ? null : _delete,
              style: TextButton.styleFrom(foregroundColor: context.tones.danger),
              child: const Text('Delete'),
            ),
          ),
      ],
    );
  }
}
