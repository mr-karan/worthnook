import 'dart:async';

import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/dates.dart';
import '../core/ledger.dart';
import '../theme.dart';
import '../widgets.dart';
import 'log_sheet.dart';
import 'plan_forms.dart';

extension type Goal(Json json) {
  String get id => json['categoryId'] as String;
  String get name => json['name'] as String;
  String? get dueDate => json['dueDate'] as String?;
  String get starts => json['starts'] as String;
  int get target => json['targetCents'] as int;
  int get covered => json['coveredCents'] as int;
  int get gap => json['gapCents'] as int;
  int get monthly => json['monthlyCents'] as int;
  int? get required => json['requiredCents'] as int?;
  String? get completion => json['completion'] as String?;

  /// Paying off a card instead of saving up.
  bool get isDebt => json['owedCents'] != null;

  String finish(Ledger ledger) => gap == 0
      ? isDebt
            ? 'Enough is set aside to pay it off'
            : 'Fully funded'
      : completion == null
      ? monthly == 0
            ? 'Nothing going in each month'
            : 'More than 100 years away'
      : '${isDebt ? 'Paid off' : 'Funded'} by ${DateFormat('d MMM y').format(parseDay(completion!))} at ${ledger.money.format(monthly)} a month';
}

List<Goal> _read(Json reply) => [for (final item in (reply['items'] as List).cast<Json>()) Goal(item)];

/// What they are saving for or paying off, and when they get there. The server works out the dates.
class GoalsScreen extends StatefulWidget {
  const GoalsScreen({super.key});

  @override
  State<GoalsScreen> createState() => _GoalsScreenState();
}

class _GoalsScreenState extends State<GoalsScreen> {
  List<Goal>? _goals;
  Ledger? _shownFor;
  String? _problem;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final ledger = AppScope.of(context).ledger;
    if (ledger == null || ledger == _shownFor) return;
    _shownFor = ledger;
    unawaited(_load());
  }

  Future<void> _load() async {
    try {
      final reply = await AppScope.read(context).api.get('reports/goals');
      if (!mounted) return;
      setState(() {
        _problem = null;
        _goals = _read(reply);
      });
    } on ApiException catch (error) {
      if (mounted) setState(() => _problem = error.message);
    }
  }

  Future<void> _add(Ledger ledger) async {
    final free = [
      for (final choice in spendingChoices(ledger))
        if (ledger.rowById[choice.id]!.target == null) choice,
    ];
    final picked = await Picker.open(context, 'What are you saving for?', free, null);
    if (picked != null && mounted) await TargetSheet.open(context, ledger.rowById[picked]!, kind: 'by_date');
  }

  @override
  Widget build(BuildContext context) {
    final ledger = AppScope.of(context).ledger;
    if (ledger == null) return const Scaffold();
    final goals = _goals;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Goals'),
        actions: [IconButton(key: const Key('add-goal'), tooltip: 'Add a goal', icon: const Icon(Icons.add), onPressed: () => _add(ledger))],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
        children: [
          if (_problem case final problem?)
            Problem(
              problem,
              action: TextButton(onPressed: _load, child: const Text('Try again')),
            )
          else if (goals == null)
            const Padding(
              padding: EdgeInsets.all(48),
              child: Center(child: CircularProgressIndicator()),
            )
          else if (goals.isEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 48),
              child: Column(
                children: [
                  Text('What are you saving for?', style: display(22, color: context.tones.ink)),
                  const SizedBox(height: 16),
                  FilledButton(onPressed: () => _add(ledger), child: const Text('Add a goal')),
                ],
              ),
            )
          else
            for (final goal in goals) Padding(padding: const EdgeInsets.only(bottom: 12), child: _GoalCard(goal, ledger)),
        ],
      ),
    );
  }
}

class _GoalCard extends StatelessWidget {
  const _GoalCard(this.goal, this.ledger);
  final Goal goal;
  final Ledger ledger;

  @override
  Widget build(BuildContext context) {
    final tones = context.tones, money = ledger.money;
    return Surface(
      children: [
        InkWell(
          key: Key('goal-${goal.name}'),
          onTap: () => showSheet<void>(context, GoalSheet(goal, ledger)),
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    RoundIcon(goal.isDebt ? Icons.credit_card_outlined : iconFor(goal.name)),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(goal.name, style: text(17, weight: 600)),
                          if (goal.dueDate case final due?)
                            Text('${goal.isDebt ? 'Pay off by' : 'By'} ${DateFormat('d MMM y').format(parseDay(due))}', style: text(14, color: tones.quiet)),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                Wrap(
                  alignment: WrapAlignment.spaceBetween,
                  crossAxisAlignment: WrapCrossAlignment.end,
                  children: [
                    Figure(money, goal.covered, size: 28),
                    Text('${goal.isDebt ? 'set aside of' : 'of'} ${money.format(goal.target)}', style: text(15, color: tones.quiet)),
                  ],
                ),
                const SizedBox(height: 10),
                Meter(value: goal.target == 0 ? 1 : goal.covered / goal.target, color: tones.primary, track: tones.muted, height: 8),
                const SizedBox(height: 10),
                Text(goal.finish(ledger), style: text(15, color: goal.gap == 0 ? tones.positive : tones.ink)),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// Tries another monthly amount. Nothing is saved.
class GoalSheet extends StatefulWidget {
  const GoalSheet(this.goal, this.ledger, {super.key});
  final Goal goal;
  final Ledger ledger;

  @override
  State<GoalSheet> createState() => _GoalSheetState();
}

class _GoalSheetState extends State<GoalSheet> {
  late final _amount = TextEditingController(text: widget.ledger.money.input(widget.goal.monthly));
  late Goal? _trial = widget.goal;
  Timer? _settle;
  String? _problem;

  @override
  void dispose() {
    _settle?.cancel();
    _amount.dispose();
    super.dispose();
  }

  void _try(String typed) {
    _settle?.cancel();
    final cents = widget.ledger.money.parse(typed);
    setState(() {
      _problem = null;
      _trial = null;
    });
    if (cents == null) return;
    final api = AppScope.read(context).api;
    _settle = Timer(const Duration(milliseconds: 250), () async {
      try {
        final reply = await api.get('reports/goals', {'categoryId': widget.goal.id, 'monthlyCents': '$cents'});
        if (mounted && _amount.text == typed) setState(() => _trial = _read(reply).firstOrNull);
      } on ApiException catch (error) {
        if (mounted && _amount.text == typed) setState(() => _problem = error.message);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final goal = widget.goal, ledger = widget.ledger, money = ledger.money;
    final row = ledger.rowById[goal.id];
    final needed = goal.required;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(goal.name, style: display(24, color: context.tones.ink)),
        const SizedBox(height: 8),
        Text('${money.format(goal.covered)} of ${money.format(goal.target)}', style: text(16, color: context.tones.quiet)),
        const SizedBox(height: 16),
        if (goal.gap > 0) ...[
          AmountField(money: money, controller: _amount, label: 'Try a monthly amount', onChanged: _try),
          const SizedBox(height: 12),
          Semantics(liveRegion: true, child: Text(_trial?.finish(ledger) ?? '…', style: text(17, weight: 600))),
          if (goal.dueDate != null && needed == null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text('The due date has passed. Set a new one.', style: text(15, color: context.tones.quiet)),
            )
          else if (needed != null && money.parse(_amount.text) != needed)
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton(
                onPressed: () {
                  _amount.text = money.input(needed);
                  _try(_amount.text);
                },
                child: Text('Try ${money.format(needed)} to finish on time'),
              ),
            ),
        ] else
          Text(goal.finish(ledger), style: text(17, weight: 600, color: context.tones.positive)),
        if (_problem case final problem?) Padding(padding: const EdgeInsets.only(top: 12), child: Problem(problem)),
        if (row != null && !row.isCardPayment && row.target != null) ...[
          const SizedBox(height: 16),
          OutlinedButton(onPressed: () => leaveFor(context, (context) => TargetSheet.open(context, row)), child: const Text('Edit goal')),
        ],
      ],
    );
  }
}
