import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/dates.dart';
import '../core/ledger.dart';
import '../theme.dart';
import '../widgets.dart';
import 'log_sheet.dart';

/// What a target asks for, as the web app words it.
String targetText(Json target, Ledger ledger) {
  final amount = ledger.money.format(target['amountCents'] as int);
  final verb = target['behavior'] == 'refill' ? 'Refill up to' : 'Set aside';
  return switch (target['kind']) {
    'monthly' => '$verb $amount each month',
    'weekly' => '$verb $amount each week',
    _ => '$amount by ${humanDay(target['dueDate'] as String, ledger.today)}',
  };
}

/// Sets a category's target. Months, due days and repeats set on the web stay as they are.
class TargetSheet extends StatefulWidget {
  const TargetSheet(this.row, {super.key, this.kind = 'monthly', required this.messenger});
  final PlanRow row;
  final String kind;
  final ScaffoldMessengerState messenger;

  static Future<void> open(BuildContext context, PlanRow row, {String kind = 'monthly'}) =>
      showSheet<void>(context, TargetSheet(row, kind: kind, messenger: ScaffoldMessenger.of(context)), scrolls: false);

  @override
  State<TargetSheet> createState() => _TargetSheetState();
}

class _TargetSheetState extends State<TargetSheet> with Saves {
  late final Ledger _ledger = AppScope.read(context).ledger!;
  late final Json? _target = widget.row.target;
  late final _amount = TextEditingController(text: _target == null ? '' : _ledger.money.input(_target['amountCents'] as int));
  late String _kind = _target?['kind'] as String? ?? widget.kind;
  late String _behavior = _target?['behavior'] as String? ?? 'set_aside';
  late String? _dueDate = _target?['dueDate'] as String?;

  @override
  void dispose() {
    _amount.dispose();
    super.dispose();
  }

  Map<String, String> get _months => {
    for (final key in ['startMonth', 'endMonth'])
      if (_target?[key] case final String month) key: month,
  };

  Future<void> _save() async {
    final cents = _ledger.money.parse(_amount.text);
    final wrong = cents == null || cents == 0
        ? 'Enter an amount.'
        : _kind == 'by_date' && _dueDate == null
        ? 'Choose the date you need the money by.'
        : null;
    setState(() => problem = wrong);
    if (wrong != null) return;
    final same = _target?['kind'] == _kind ? _target! : const <String, dynamic>{};
    final target = {
      ..._months,
      'kind': _kind,
      'amountCents': cents,
      ...switch (_kind) {
        'by_date' => {'dueDate': _dueDate, 'repeatMonths': same['repeatMonths'], if (same['countPurchases'] == true) 'countPurchases': true},
        'weekly' => {'behavior': _behavior, 'weekday': same['weekday'] ?? 1},
        _ => {'behavior': _behavior, 'dueDay': same['dueDay']},
      },
    };
    await save(widget.messenger, 'set_target', (api) => api.put('budget/targets/${widget.row.id}', {'month': _ledger.month, 'target': target}), (now) {
      final toGo = now.rowById[widget.row.id]?.toGo ?? 0;
      return toGo > 0 ? 'Target saved. ${now.money.format(toGo)} to go this month.' : 'Target saved.';
    });
  }

  Future<void> _pickDate() async {
    final today = parseDay(_ledger.today);
    final picked = await showDatePicker(
      context: context,
      initialDate: _dueDate == null ? today.add(const Duration(days: 180)) : parseDay(_dueDate!),
      firstDate: DateTime.utc(2000),
      lastDate: today.add(const Duration(days: 365 * 30)),
      currentDate: today,
    );
    if (picked != null) setState(() => _dueDate = formatDay(picked));
  }

  @override
  Widget build(BuildContext context) => FormSheet(
    problem: problem,
    button: BusyButton(label: 'Save', busy: busy, onPressed: _save),
    children: [
      Text('Target for ${widget.row.name}', style: display(24, color: context.tones.ink)),
      const SizedBox(height: 16),
      SegmentedButton<String>(
        showSelectedIcon: false,
        segments: [
          const ButtonSegment(value: 'monthly', label: Text('Monthly')),
          const ButtonSegment(value: 'weekly', label: Text('Weekly')),
          const ButtonSegment(value: 'by_date', label: Text('By date')),
        ],
        selected: {_kind},
        onSelectionChanged: (value) => setState(() => _kind = value.first),
      ),
      const SizedBox(height: 14),
      AmountField(money: _ledger.money, controller: _amount, label: _kind == 'by_date' ? 'Amount to have' : 'Amount', autofocus: _target == null),
      const SizedBox(height: 12),
      if (_kind == 'by_date')
        Surface(
          children: [
            Choose(
              mark: const RoundIcon(Icons.calendar_today_outlined, size: Choose.markSize),
              label: 'By',
              value: _dueDate == null ? 'Choose' : humanDay(_dueDate!, _ledger.today),
              onTap: _pickDate,
            ),
          ],
        )
      else
        Surface(
          children: ruled([
            for (final (id, title, detail) in const [
              ('set_aside', 'Set aside', 'Add this much each time, whatever is left.'),
              ('refill', 'Refill up to', 'Top it up to this much.'),
            ])
              ListTile(
                title: Text(title, style: text(16, weight: 600)),
                subtitle: Text(detail, style: text(14, color: context.tones.quiet)),
                trailing: _behavior == id ? Icon(Icons.check, color: context.tones.primary) : null,
                selected: _behavior == id,
                onTap: () => setState(() => _behavior = id),
              ),
          ]),
        ),
      if (_target != null)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: TextButton(
            onPressed: busy
                ? null
                : () => save(
                    widget.messenger,
                    'clear_target',
                    (api) => api.delete('budget/targets/${widget.row.id}', {'month': _ledger.month, ..._months}),
                    (_) => 'Target removed.',
                  ),
            style: TextButton.styleFrom(foregroundColor: context.tones.danger),
            child: const Text('Remove target'),
          ),
        ),
    ],
  );
}

/// Adds a category, or renames, moves or hides one.
class CategoryForm extends StatefulWidget {
  const CategoryForm({super.key, this.editing, required this.messenger});
  final PlanRow? editing;
  final ScaffoldMessengerState messenger;

  static Future<void> open(BuildContext context, {PlanRow? editing}) =>
      showSheet<void>(context, CategoryForm(editing: editing, messenger: ScaffoldMessenger.of(context)), scrolls: false);

  @override
  State<CategoryForm> createState() => _CategoryFormState();
}

class _CategoryFormState extends State<CategoryForm> with Saves {
  late final Ledger _ledger = AppScope.read(context).ledger!;
  late final _name = TextEditingController(text: widget.editing?.name ?? '');
  late String? _groupId = widget.editing == null ? _ledger.usualGroup : _ledger.groupOf(widget.editing!.id);

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final name = _name.text.trim(), row = widget.editing;
    setState(() => problem = name.isEmpty ? 'Name the category.' : null);
    if (name.isEmpty) return;
    final fields = {'name': name, 'groupId': _groupId};
    await save(
      widget.messenger,
      row == null ? 'create_category' : 'update_category',
      (api) => row == null ? api.post('categories', fields) : api.patch('categories/${row.id}', fields),
      (_) => row == null ? 'Added $name.' : 'Saved $name.',
      unsure: 'Check Plan before you try again.',
    );
  }

  @override
  Widget build(BuildContext context) {
    final groups = _ledger.categoryGroups, row = widget.editing;
    return FormSheet(
      problem: problem,
      button: BusyButton(label: row == null ? 'Add category' : 'Save', busy: busy, onPressed: _groupId == null ? null : _save),
      children: [
        Text(row == null ? 'Add a category' : 'Edit category', style: display(24, color: context.tones.ink)),
        const SizedBox(height: 16),
        TextField(
          key: const Key('category-name'),
          controller: _name,
          autofocus: row == null,
          textCapitalization: TextCapitalization.sentences,
          decoration: const InputDecoration(labelText: 'Name', hintText: 'Pet care'),
        ),
        const SizedBox(height: 12),
        Surface(
          children: [
            Choose(
              mark: const RoundIcon(Icons.folder_outlined, size: Choose.markSize),
              label: 'Group',
              value: groups.where((group) => group.$1 == _groupId).firstOrNull?.$2 ?? 'Choose',
              onTap: () async {
                final picked = await Picker.open(context, 'Group', [for (final (id, name) in groups) Choice(id, name, Icons.folder_outlined)], _groupId);
                if (picked != null) setState(() => _groupId = picked);
              },
            ),
          ],
        ),
        if (row != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: TextButton(
              onPressed: busy
                  ? null
                  : () => save(
                      widget.messenger,
                      'update_category',
                      (api) => api.patch('categories/${row.id}', {'hidden': true}),
                      (_) => 'Hid ${row.name}. Its past entries stay.',
                    ),
              style: TextButton.styleFrom(foregroundColor: context.tones.danger),
              child: const Text('Hide category'),
            ),
          ),
      ],
    );
  }
}
