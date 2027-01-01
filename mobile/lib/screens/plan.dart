import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/dates.dart';
import '../core/ledger.dart';
import '../theme.dart';
import '../widgets.dart';
import 'goals.dart';
import 'home.dart';
import 'log_sheet.dart';
import 'plan_forms.dart';

class PlanTab extends StatelessWidget {
  const PlanTab({super.key});

  @override
  Widget build(BuildContext context) {
    final ledger = AppScope.of(context).ledger!;
    final money = ledger.money;
    final ready = ledger.readyToAssign;
    return TabPage(
      title: 'Plan',
      actions: [
        IconButton(
          key: const Key('goals'),
          tooltip: 'Goals',
          icon: const Icon(Icons.flag_outlined),
          onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const GoalsScreen())),
        ),
        IconButton(key: const Key('add-category'), tooltip: 'Add a category', icon: const Icon(Icons.add), onPressed: () => CategoryForm.open(context)),
      ],
      children: [
        LeadPanel(
          scenic: true,
          label: ready < 0 ? 'Planned more than you have' : 'Ready to assign',
          figure: Figure(money, ready.abs(), color: context.tones.onPanel),
          child: Text(
            ready > 0
                ? 'Tap a category to give it some.'
                : ready < 0
                ? 'Take some back from a category.'
                : 'Every ${money.code == 'INR' ? 'rupee' : 'bit'} has a job in ${monthName(ledger.month)}.',
            style: text(15, color: context.tones.panelQuiet),
          ),
        ),
        for (final group in ledger.groups)
          if (group.rows.isNotEmpty) ...[
            SectionTitle(
              group.name,
              trailing: Text(money.format(group.available), style: text(15, color: context.tones.quiet)),
            ),
            Surface(children: ruled([for (final row in group.rows) _PlanRow(row, ledger)])),
          ],
      ],
    );
  }
}

class _PlanRow extends StatelessWidget {
  const _PlanRow(this.row, this.ledger);
  final PlanRow row;
  final Ledger ledger;

  @override
  Widget build(BuildContext context) {
    final money = ledger.money;
    final tones = context.tones;
    final had = row.available + row.spent;
    final detail = row.isCardPayment
        ? 'Set aside for this card'
        : row.toGo > 0
        ? '${money.format(row.toGo)} more to reach your target'
        : row.spent > 0
        ? '${money.format(row.spent)} spent'
        : 'Nothing spent yet';
    return InkWell(
      onTap: () => showSheet<void>(context, CategorySheet(row.id, messenger: ScaffoldMessenger.of(context))),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        child: Row(
          children: [
            RoundIcon(row.isCardPayment ? Icons.credit_card_outlined : iconFor(row.name)),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(row.name, style: text(16, weight: 600)),
                  const SizedBox(height: 2),
                  Text(detail, style: text(13, color: tones.quiet)),
                  if (!row.isCardPayment && had > 0) ...[
                    const SizedBox(height: 7),
                    Meter(value: row.spent / had, color: row.available < 0 ? tones.danger : tones.primary, track: tones.muted, height: 4),
                  ],
                ],
              ),
            ),
            const SizedBox(width: 12),
            Pill(
              money.format(row.available),
              color: row.available < 0
                  ? tones.badSoft
                  : row.toGo > 0
                  ? tones.warnSoft
                  : row.available == 0
                  ? tones.muted
                  : tones.goodSoft,
            ),
          ],
        ),
      ),
    );
  }
}

enum _Mode { look, assign, move, whatIf }

/// One category: what it has, and the three things to do about it.
class CategorySheet extends StatefulWidget {
  const CategorySheet(this.id, {super.key, required this.messenger});
  final String id;
  final ScaffoldMessengerState messenger;

  @override
  State<CategorySheet> createState() => _CategorySheetState();
}

class _CategorySheetState extends State<CategorySheet> with Saves {
  _Mode _mode = _Mode.look;
  final _amount = TextEditingController();
  String? _from;

  /// True once they chose where the money comes from. Until then the server suggests.
  bool _picked = false;
  Json? _preview;
  Timer? _settle;

  @override
  void dispose() {
    _settle?.cancel();
    _amount.dispose();
    super.dispose();
  }

  void _open(_Mode mode, [String start = '']) => setState(() {
    _mode = mode;
    _amount.text = start;
    _from = null;
    _picked = false;
    problem = null;
    _preview = null;
  });

  Future<void> _change(String operation, Future<Json> Function(Api api) run, String Function(Ledger now) message) =>
      save(widget.messenger, operation, run, message);

  void _assign(Ledger ledger, PlanRow row) {
    final cents = ledger.money.parse(_amount.text);
    if (cents == null) return setState(() => problem = 'Enter an amount. 0 takes it all back.');
    unawaited(
      _change(
        'assign_budget',
        (api) => api.post('budget/assign', {'categoryId': row.id, 'month': ledger.month, 'assignedCents': cents, 'expectedAssignedCents': row.assigned}),
        (now) => '${row.name} has ${now.money.format(now.rowById[row.id]!.available)}.',
      ),
    );
  }

  void _move(Ledger ledger, PlanRow row) {
    final cents = ledger.money.parse(_amount.text);
    if (cents == null || cents == 0) return setState(() => problem = 'Enter an amount.');
    unawaited(
      _change(
        'move_budget',
        (api) => api.post('budget/move', {'month': ledger.month, 'fromCategoryId': _from, 'toCategoryId': row.id, 'amountCents': cents}),
        (now) => 'Moved ${now.money.format(cents)} to ${row.name}.',
      ),
    );
  }

  Json _scenario(PlanRow row, int cents) => {'kind': 'purchase', 'categoryId': row.id, 'amountCents': cents, if (_picked) 'fromCategoryId': _from};

  void _tryPrice(Ledger ledger, PlanRow row) {
    _settle?.cancel();
    final typed = _amount.text, cents = ledger.money.parse(typed);
    setState(() {
      problem = null;
      if (cents == null || cents == 0) _preview = null;
    });
    if (cents == null || cents == 0) return;
    final api = AppScope.read(context).api;
    final scenario = _scenario(row, cents);
    _settle = Timer(const Duration(milliseconds: 300), () async {
      try {
        final reply = await api.post('budget/preview', {'month': ledger.month, 'scenario': scenario});
        if (mounted && _amount.text == typed && _from == scenario['fromCategoryId']) setState(() => _preview = reply);
      } on ApiException catch (error) {
        if (mounted && _amount.text == typed) setState(() => problem = error.message);
      }
    });
  }

  Future<void> _pickSource(Ledger ledger, PlanRow row) async {
    final picked = await showSheet<String>(
      context,
      Picker(
        title: 'Take it from',
        selected: _from ?? (_mode == _Mode.move || _picked ? '' : 'suggested'),
        choices: [
          Choice('', 'Ready to assign', Icons.call_split, ledger.money.format(ledger.readyToAssign), ledger.readyToAssign < 0),
          for (final other in ledger.spending)
            if (other.id != row.id && other.available > 0) Choice(other.id, other.name, iconFor(other.name), ledger.money.format(other.available)),
        ],
      ),
    );
    if (picked == null || !mounted) return;
    setState(() {
      _from = picked.isEmpty ? null : picked;
      _picked = true;
    });
    if (_mode == _Mode.whatIf) _tryPrice(ledger, row);
  }

  @override
  Widget build(BuildContext context) {
    final ledger = AppScope.of(context).ledger;
    final row = ledger?.rowById[widget.id];
    if (ledger == null || row == null) return const Padding(padding: EdgeInsets.all(24), child: Text('This category is no longer in your plan.'));
    final money = ledger.money;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            RoundIcon(row.isCardPayment ? Icons.credit_card_outlined : iconFor(row.name)),
            const SizedBox(width: 12),
            Expanded(
              child: Text(row.name, style: display(24, color: context.tones.ink)),
            ),
            if (!row.isCardPayment)
              IconButton(
                tooltip: 'Edit category',
                icon: const Icon(Icons.edit_outlined),
                onPressed: () => leaveFor(context, (context) => CategoryForm.open(context, editing: row)),
              ),
          ],
        ),
        const SizedBox(height: 16),
        Figure(money, row.available, color: row.available < 0 ? context.tones.danger : null),
        const SizedBox(height: 4),
        Text(
          '${row.available < 0 ? 'Over budget' : 'Left'} · ${money.format(row.assigned)} assigned, ${money.format(row.spent)} spent',
          style: text(15, color: context.tones.quiet),
        ),
        if (row.target case final target?)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text(
              row.toGo > 0 ? '${targetText(target, ledger)} · ${money.format(row.toGo)} to go' : targetText(target, ledger),
              style: text(15, color: context.tones.quiet),
            ),
          ),
        const SizedBox(height: 20),
        ...switch (_mode) {
          _Mode.look => [
            if (!row.isCardPayment) ...[FilledButton(onPressed: () => _open(_Mode.whatIf), child: const Text('What if I spend…')), const SizedBox(height: 10)],
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(onPressed: () => _open(_Mode.assign, row.assigned == 0 ? '' : money.input(row.assigned)), child: const Text('Assign')),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: OutlinedButton(
                    onPressed: () => _open(_Mode.move, row.available < 0 ? money.input(row.available) : ''),
                    child: Text(row.available < 0 ? 'Cover it' : 'Move money here'),
                  ),
                ),
              ],
            ),
            if (!row.isCardPayment) ...[
              const SizedBox(height: 10),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                children: [
                  TextButton(
                    onPressed: () => leaveFor(context, (context) => LogSheet.open(context, categoryId: row.id)),
                    child: const Text('Log an expense'),
                  ),
                  TextButton(
                    key: const Key('target'),
                    onPressed: () => leaveFor(context, (context) => TargetSheet.open(context, row)),
                    child: Text(row.target == null ? 'Set a target' : 'Edit target'),
                  ),
                ],
              ),
            ],
          ],
          _Mode.assign => [
            AmountField(money: money, controller: _amount, label: 'Assigned for ${monthName(ledger.month)}', autofocus: true),
            const SizedBox(height: 8),
            Text('${money.format(ledger.readyToAssign)} is ready to assign.', style: text(14, color: context.tones.quiet)),
            const SizedBox(height: 16),
            BusyButton(label: 'Save', busy: busy, onPressed: () => _assign(ledger, row)),
          ],
          _Mode.move => [
            AmountField(money: money, controller: _amount, autofocus: true),
            const SizedBox(height: 12),
            _source(ledger, row, _from == null ? 'Ready to assign' : ledger.categoryName(_from)),
            const SizedBox(height: 16),
            BusyButton(label: 'Move', busy: busy, onPressed: () => _move(ledger, row)),
          ],
          _Mode.whatIf => [
            AmountField(money: money, controller: _amount, label: 'Price', autofocus: true, onChanged: (_) => _tryPrice(ledger, row)),
            if (_preview case final preview?) ...[
              const SizedBox(height: 14),
              _Outcome(preview, ledger, row),
              if ((preview['purchaseTotalCents'] as int) > row.available) ...[
                const SizedBox(height: 10),
                _source(
                  ledger,
                  row,
                  !_picked
                      ? 'Suggested'
                      : _from == null
                      ? 'Ready to assign'
                      : ledger.categoryName(_from),
                ),
              ],
            ],
            const SizedBox(height: 16),
            if (_preview case final preview? when preview['canApply'] == true && _raisesPlan(preview))
              BusyButton(
                label: 'Set the money aside',
                busy: busy,
                onPressed: () => _change(
                  'apply_plan',
                  (api) => api.post('budget/apply', {'month': ledger.month, 'scenario': preview['scenario'], 'revision': preview['revision']}),
                  (now) => '${row.name} has ${now.money.format(now.rowById[row.id]!.available)}. Log it once you buy it.',
                ),
              ),
          ],
        },
        if (_mode != _Mode.look) TextButton(onPressed: busy ? null : () => _open(_Mode.look), child: const Text('Back')),
        if (problem case final problem?) Padding(padding: const EdgeInsets.only(top: 12), child: Problem(problem)),
      ],
    );
  }

  Widget _source(Ledger ledger, PlanRow row, String from) => Surface(
    children: [
      ListTile(
        title: Text('Take it from', style: text(15, color: context.tones.quiet)),
        trailing: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(from, style: text(16, weight: 600)),
            const Icon(Icons.chevron_right),
          ],
        ),
        onTap: () => _pickSource(ledger, row),
      ),
    ],
  );

  static bool _raisesPlan(Json preview) =>
      (preview['changes'] as List).cast<Json>().any((change) => change['assignedCents'] != change['previousAssignedCents']);
}

/// What a price does to this category and to everything that would help pay for it.
class _Outcome extends StatelessWidget {
  const _Outcome(this.preview, this.ledger, this.row);
  final Json preview;
  final Ledger ledger;
  final PlanRow row;

  @override
  Widget build(BuildContext context) {
    final money = ledger.money;
    final price = preview['purchaseTotalCents'] as int;
    final short = preview['shortCents'] as int;
    final readyUsed = (preview['readyBeforeCents'] as int) - (preview['readyAfterCents'] as int);
    final others = (preview['changes'] as List).cast<Json>().where((change) => change['categoryId'] != row.id).toList();
    final left = row.available - price;
    return Semantics(
      liveRegion: true,
      child: Surface(
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            left >= 0
                ? 'Yes. ${row.name} would have ${money.format(left)} left.'
                : short > 0
                ? 'Not this month. You are ${money.format(short)} short.'
                : 'Yes, if you move ${money.format(-left)} here.',
            style: text(17, weight: 600),
          ),
          if (left < 0 && readyUsed > 0)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text('${money.format(readyUsed)} from Ready to assign', style: text(15, color: context.tones.quiet)),
            ),
          for (final change in others)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                '${money.format((change['beforeCents'] as int) - (change['afterCents'] as int))} from ${change['categoryName']}'
                '${change['goalDelayDays'] is int && change['goalDelayDays'] as int > 0 ? ', which reaches its goal ${change['goalDelayDays']} days later' : ''}',
                style: text(15, color: context.tones.quiet),
              ),
            ),
        ],
      ),
    );
  }
}
