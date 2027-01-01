import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/ledger.dart';
import '../theme.dart';
import '../widgets.dart';

/// Adds an account, or edits or archives one. Its kind and opening balance change only on the web.
class AccountSheet extends StatefulWidget {
  const AccountSheet({super.key, this.editing, required this.messenger});
  final Account? editing;
  final ScaffoldMessengerState messenger;

  static Future<void> open(BuildContext context, {Account? editing}) =>
      showSheet<void>(context, AccountSheet(editing: editing, messenger: ScaffoldMessenger.of(context)), scrolls: false);

  @override
  State<AccountSheet> createState() => _AccountSheetState();
}

class _AccountSheetState extends State<AccountSheet> with Saves {
  late final Ledger _ledger = AppScope.read(context).ledger!;
  late final Account? _old = widget.editing;
  late final _name = TextEditingController(text: _old?.name);
  late final _last4 = TextEditingController(text: _old?.last4);
  late final _statement = TextEditingController(text: _old?.statementDay?.toString());
  late final _due = TextEditingController(text: _old?.paymentDueDay?.toString());
  final _balance = TextEditingController();
  final _id = newId();
  late String _kind = _old?.kind ?? 'savings';
  bool get _isCard => _kind == 'credit_card';

  @override
  void dispose() {
    for (final field in [_name, _last4, _statement, _due, _balance]) {
      field.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    final name = _name.text.trim(), old = _old;
    final cents = _balance.text.isEmpty ? 0 : _ledger.money.parse(_balance.text);
    final days = [
      for (final field in [_statement, _due]) field.text.isEmpty ? null : int.parse(field.text),
    ];
    final wrong = name.isEmpty
        ? 'Give it a name.'
        : cents == null
        ? 'Enter a balance.'
        : days.any((day) => day != null && (day < 1 || day > 31))
        ? 'Enter a day from 1 to 31.'
        : null;
    setState(() => problem = wrong);
    if (wrong != null) return;
    final fields = {
      'name': name,
      'last4': _last4.text.isEmpty ? null : _last4.text,
      if (_isCard) ...{'statementDay': days[0], 'paymentDueDay': days[1]},
    };
    await save(
      widget.messenger,
      old == null ? 'create_account' : 'update_account',
      (api) => old == null
          ? api.post('accounts', {...fields, 'id': _id, 'kind': _kind, 'openingBalanceCents': _isCard ? -cents! : cents})
          : api.patch('accounts/${old.id}', fields),
      (_) => old == null ? 'Added $name.' : 'Saved $name.',
    );
  }

  Widget _number(String key, TextEditingController controller, String label, int length) => TextField(
    key: Key(key),
    controller: controller,
    keyboardType: TextInputType.number,
    inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(length)],
    decoration: InputDecoration(labelText: label),
  );

  @override
  Widget build(BuildContext context) {
    final old = _old;
    return FormSheet(
      problem: problem,
      button: BusyButton(label: old == null ? 'Add account' : 'Save', busy: busy, onPressed: _save),
      children: [
        Text(old == null ? 'Add an account' : 'Edit account', style: display(24, color: context.tones.ink)),
        const SizedBox(height: 16),
        if (old == null) ...[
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
        ],
        TextField(
          key: const Key('account-name'),
          controller: _name,
          autofocus: old == null,
          textCapitalization: TextCapitalization.words,
          textInputAction: TextInputAction.next,
          decoration: const InputDecoration(labelText: 'Name'),
        ),
        const SizedBox(height: 14),
        if (old == null) AmountField(money: _ledger.money, controller: _balance, label: _isCard ? 'What you owe today' : 'Balance today'),
        if (old == null && _isCard) const SizedBox(height: 14),
        if (_isCard)
          Row(
            children: [
              Expanded(child: _number('statement-day', _statement, 'Statement day', 2)),
              const SizedBox(width: 12),
              Expanded(child: _number('due-day', _due, 'Payment due day', 2)),
            ],
          ),
        if (old != null) ...[
          if (_isCard) const SizedBox(height: 14),
          if (_kind != 'cash') _number('last4', _last4, 'Last 4 digits', 4),
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: TextButton(
              onPressed: busy
                  ? null
                  : () => save(
                      widget.messenger,
                      'update_account',
                      (api) => api.patch('accounts/${old.id}', {'archived': true}),
                      (_) => 'Archived ${old.name}. Its entries stay.',
                    ),
              style: TextButton.styleFrom(foregroundColor: context.tones.danger),
              child: const Text('Archive account'),
            ),
          ),
        ],
      ],
    );
  }
}
