import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../theme.dart';
import '../widgets.dart';

const _starters = {
  'Bills': ['Rent', 'Electricity', 'Internet & phone', 'Subscriptions', 'Insurance'],
  'Everyday': ['Groceries', 'Eating out', 'Transport', 'Shopping', 'Health', 'Fun'],
  'Goals': ['Emergency fund', 'Vacation', 'Gifts'],
};

/// An empty ledger becomes a working budget in three steps: what you have, what you spend on, and how much for each.
class FirstBudget extends StatefulWidget {
  const FirstBudget({super.key});

  @override
  State<FirstBudget> createState() => _FirstBudgetState();
}

class _FirstBudgetState extends State<FirstBudget> {
  int _step = 0;
  final _account = TextEditingController(text: 'Bank account'), _balance = TextEditingController(), _own = TextEditingController();
  final _chosen = {'Rent', 'Groceries', 'Eating out', 'Transport', 'Emergency fund'};
  final _added = <String>[];
  final _amounts = <String, TextEditingController>{};
  // The same ID on a retry, so a lost answer cannot make two budgets.
  final _id = newId();
  bool _busy = false;
  String? _problem;

  @override
  void dispose() {
    for (final field in [_account, _balance, _own, ..._amounts.values]) {
      field.dispose();
    }
    super.dispose();
  }

  Map<String, List<String>> get _groups => {
    for (final MapEntry(key: group, value: names) in _starters.entries) group: [...names, if (group == 'Everyday') ..._added].where(_chosen.contains).toList(),
  };

  void _next() {
    final money = AppScope.read(context).ledger!.money;
    setState(() {
      _problem = null;
      if (_step == 0 && _account.text.trim().isEmpty) {
        _problem = 'Give the account a name, such as your bank.';
      } else if (_step == 0 && money.parse(_balance.text) == null) {
        _problem = 'Enter what is in it now. 0 is fine.';
      } else if (_step == 1 && _chosen.isEmpty) {
        _problem = 'Choose at least one category.';
      } else {
        _step++;
      }
    });
  }

  void _addOwn() {
    final name = _own.text.trim();
    if (name.isEmpty) return;
    setState(() {
      if (!_starters.values.any((names) => names.contains(name)) && !_added.contains(name)) _added.add(name);
      _chosen.add(name);
      _own.clear();
    });
  }

  Future<void> _create() async {
    final state = AppScope.read(context);
    final ledger = state.ledger!;
    setState(() {
      _busy = true;
      _problem = null;
    });
    final existing = {for (final group in (ledger.json['categoryGroups'] as List).cast<Json>()) (group['name'] as String).toLowerCase(): group['id']};
    final hasIncome = ledger.income.isNotEmpty;
    final groups = {
      for (final entry in _groups.entries)
        if (entry.value.isNotEmpty) entry.key: entry.value,
    };
    try {
      await state.change(
        (api) => api.post('bootstrap/apply', {
          'id': _id,
          'month': ledger.month,
          'accounts': [
            {'key': 'first', 'name': _account.text.trim(), 'kind': 'savings', 'openingBalanceCents': ledger.money.parse(_balance.text)},
          ],
          'categoryGroups': [
            if (!hasIncome && !existing.containsKey('income')) {'key': 'income', 'name': 'Income', 'isIncome': true, 'sortOrder': 0},
            for (final (index, name) in groups.keys.indexed)
              if (!existing.containsKey(name.toLowerCase())) {'key': name, 'name': name, 'sortOrder': index + 1},
          ],
          'categories': [
            if (!hasIncome) {'key': 'salary', 'name': 'Salary', ..._group(existing, 'Income', 'income'), 'sortOrder': 0},
            for (final MapEntry(key: group, value: names) in groups.entries)
              for (final (index, name) in names.indexed) {'key': name, 'name': name, ..._group(existing, group, group), 'sortOrder': index},
          ],
          'assignments': [
            for (final name in groups.values.expand((names) => names))
              if (ledger.money.parse(_amounts[name]?.text ?? '') case final cents? when cents > 0) {'categoryKey': name, 'assignedCents': cents},
          ],
        }),
      );
    } on ApiException catch (error) {
      if (mounted) setState(() => _problem = error.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  static Json _group(Map<String, Object?> existing, String name, String key) =>
      existing.containsKey(name.toLowerCase()) ? {'groupId': existing[name.toLowerCase()]} : {'groupKey': key};

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final money = state.ledger!.money;
    final balance = money.parse(_balance.text) ?? 0;
    final given = _groups.values.expand((names) => names).fold(0, (sum, name) => sum + (money.parse(_amounts[name]?.text ?? '') ?? 0));
    final left = balance - given;
    return PopScope(
      canPop: _step == 0,
      onPopInvokedWithResult: (popped, _) {
        if (!popped && !_busy) setState(() => _step--);
      },
      child: Scaffold(
        appBar: AppBar(
          leading: _step == 0 ? null : IconButton(tooltip: 'Back', icon: const Icon(Icons.arrow_back), onPressed: _busy ? null : () => setState(() => _step--)),
          title: Semantics(
            label: 'Step ${_step + 1} of 3',
            child: Meter(value: (_step + 1) / 3, color: context.tones.primary, track: context.tones.border),
          ),
          actions: [if (_step == 0) TextButton(onPressed: state.signOut, child: const Text('Log out'))],
        ),
        body: SafeArea(
          child: Column(
            children: [
              Expanded(
                child: ListView(
                  key: ValueKey(_step),
                  padding: const EdgeInsets.fromLTRB(24, 16, 24, 24),
                  children: switch (_step) {
                    0 => [
                      Text('What do you have right now?', style: display(30, color: context.tones.ink, weight: 800)),
                      const SizedBox(height: 10),
                      Text('Start with the account you spend from. Add cards and cash later.', style: text(16, color: context.tones.quiet)),
                      const SizedBox(height: 24),
                      TextField(
                        controller: _account,
                        textCapitalization: TextCapitalization.words,
                        decoration: const InputDecoration(labelText: 'Account name'),
                      ),
                      const SizedBox(height: 14),
                      AmountField(money: money, controller: _balance, label: 'Balance today', autofocus: true),
                    ],
                    1 => [
                      Text('What do you spend on?', style: display(30, color: context.tones.ink, weight: 800)),
                      const SizedBox(height: 10),
                      Text('A few is enough. You can change these any time.', style: text(16, color: context.tones.quiet)),
                      for (final MapEntry(key: group, value: names) in _starters.entries) ...[
                        SectionTitle(group),
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            for (final name in [...names, if (group == 'Everyday') ..._added])
                              FilterChip(
                                avatar: Icon(iconFor(name), size: 18, color: context.tones.primary),
                                label: Text(name),
                                selected: _chosen.contains(name),
                                onSelected: (on) => setState(() => on ? _chosen.add(name) : _chosen.remove(name)),
                              ),
                          ],
                        ),
                      ],
                      const SizedBox(height: 24),
                      TextField(
                        controller: _own,
                        textCapitalization: TextCapitalization.sentences,
                        onSubmitted: (_) => _addOwn(),
                        decoration: InputDecoration(
                          labelText: 'Add your own',
                          suffixIcon: IconButton(tooltip: 'Add', icon: const Icon(Icons.add), onPressed: _addOwn),
                        ),
                      ),
                    ],
                    _ => [
                      Text('How much for each?', style: display(30, color: context.tones.ink, weight: 800)),
                      const SizedBox(height: 10),
                      Text('Only money you have today. Next month’s salary waits until it arrives.', style: text(16, color: context.tones.quiet)),
                      for (final MapEntry(key: group, value: names) in _groups.entries)
                        if (names.isNotEmpty) ...[
                          SectionTitle(group),
                          for (final name in names)
                            Padding(
                              padding: const EdgeInsets.only(bottom: 10),
                              child: TextField(
                                controller: _amounts.putIfAbsent(name, TextEditingController.new),
                                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                                inputFormatters: [AmountFormatter(money)],
                                onChanged: (_) => setState(() {}),
                                decoration: InputDecoration(labelText: name, prefixIcon: Icon(iconFor(name)), prefixText: '${money.symbol} '),
                              ),
                            ),
                        ],
                    ],
                  },
                ),
              ),
              // Beside the button, so it stays in sight while the amounts scroll.
              if (_step == 2)
                Padding(
                  padding: const EdgeInsets.fromLTRB(28, 10, 28, 0),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(left < 0 ? 'More than you have' : 'Left to give a job', style: text(16, color: context.tones.quiet)),
                      ),
                      Text(money.format(left.abs()), style: display(24, color: left < 0 ? context.tones.danger : context.tones.ink)),
                    ],
                  ),
                ),
              if (_problem case final problem?) Padding(padding: const EdgeInsets.fromLTRB(24, 0, 24, 8), child: Problem(problem)),
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 8, 24, 16),
                child: _step < 2
                    ? SizedBox(
                        width: double.infinity,
                        child: FilledButton(onPressed: _next, child: const Text('Continue')),
                      )
                    : BusyButton(label: given == 0 ? 'Do this later' : 'Start my budget', busy: _busy, onPressed: left < 0 ? null : _create),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
