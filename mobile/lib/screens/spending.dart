import 'dart:async';
import 'dart:math';

import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/dates.dart';
import '../core/ledger.dart';
import '../theme.dart';
import '../widgets.dart';
import 'activity.dart';

const _months = 6;

/// Spending by month and, for the month they tap, by category. The server adds everything up.
class SpendingScreen extends StatefulWidget {
  const SpendingScreen({super.key});

  @override
  State<SpendingScreen> createState() => _SpendingScreenState();
}

class _SpendingScreenState extends State<SpendingScreen> {
  List<Json>? _spans;
  Map<String?, String> _names = const {};
  late String _month = AppScope.read(context).ledger!.month;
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
    final state = AppScope.read(context), month = state.ledger!.month;
    try {
      final reply = await state.api.get('reports/trends', {'startMonth': shiftMonth(month, 1 - _months), 'endMonth': month});
      if (!mounted) return;
      final spans = (reply['months'] as List).cast<Json>();
      setState(() {
        _problem = null;
        _names = {for (final row in (reply['categories'] as List).cast<Json>()) row['categoryId'] as String?: row['name'] as String};
        // A household that started in October has nothing to show before it.
        _spans = spans.skipWhile((span) => span['spendingCents'] == 0 && span['month'] != month).toList();
      });
    } on ApiException catch (error) {
      if (mounted) setState(() => _problem = error.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ledger = AppScope.of(context).ledger;
    if (ledger == null) return const Scaffold();
    final spans = _spans, money = ledger.money;
    final shown = spans?.where((span) => span['month'] == _month).firstOrNull;
    final rows = [...?(shown?['categories'] as List?)?.cast<Json>()]..sort((a, b) => (b['spendingCents'] as int).compareTo(a['spendingCents'] as int));
    final most = rows.isEmpty ? 1 : max(1, rows.first['spendingCents'] as int);
    return Scaffold(
      appBar: AppBar(title: const Text('Spending')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
        children: [
          if (_problem case final problem?)
            Problem(
              problem,
              action: TextButton(onPressed: _load, child: const Text('Try again')),
            )
          else if (spans == null || shown == null)
            const Padding(
              padding: EdgeInsets.all(48),
              child: Center(child: CircularProgressIndicator()),
            )
          else ...[
            LeadPanel(
              label: 'Spent in ${monthName(_month)}${_month == ledger.month ? ' so far' : ''}',
              figure: Figure(money, shown['spendingCents'] as int, color: context.tones.onPanel),
              child: Padding(padding: const EdgeInsets.only(top: 8), child: _Bars(spans, _month, money.format, (month) => setState(() => _month = month))),
            ),
            const SectionTitle('Where it went'),
            if (rows.isEmpty)
              Padding(
                padding: const EdgeInsets.all(24),
                child: Text(
                  'Nothing spent in ${monthName(_month)}.',
                  textAlign: TextAlign.center,
                  style: text(16, color: context.tones.quiet),
                ),
              )
            else
              Surface(
                children: ruled([
                  for (final row in rows)
                    _CategoryRow(_names[row['categoryId']] ?? 'No category', row['spendingCents'] as int, most, ledger, () => _open(row, shown)),
                ]),
              ),
          ],
        ],
      ),
    );
  }

  void _open(Json row, Json span) {
    final id = row['categoryId'] as String?;
    if (id == null) return;
    unawaited(showSheet<void>(context, _Entries(id, _names[id] ?? '', span)));
  }
}

class _Bars extends StatelessWidget {
  const _Bars(this.spans, this.chosen, this.format, this.onChoose);
  final List<Json> spans;
  final String chosen;
  final String Function(int cents) format;
  final ValueChanged<String> onChoose;

  @override
  Widget build(BuildContext context) {
    final most = spans.fold(1, (most, span) => max(most, span['spendingCents'] as int));
    final ink = context.tones.onPanel;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        for (final span in spans)
          Expanded(
            child: Semantics(
              button: true,
              selected: span['month'] == chosen,
              label: '${monthName(span['month'] as String)}, ${format(span['spendingCents'] as int)}',
              excludeSemantics: true,
              child: GestureDetector(
                key: Key('month-${span['month']}'),
                behavior: HitTestBehavior.opaque,
                onTap: () => onChoose(span['month'] as String),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 5),
                  child: Column(
                    children: [
                      TweenAnimationBuilder(
                        tween: Tween<double>(begin: 0, end: 4 + 92 * max(0, span['spendingCents'] as int) / most),
                        duration: MediaQuery.disableAnimationsOf(context) ? Duration.zero : const Duration(milliseconds: 420),
                        curve: Curves.easeOutCubic,
                        builder: (context, height, _) => Container(
                          height: height,
                          decoration: BoxDecoration(color: span['month'] == chosen ? ink : ink.withValues(alpha: 0.32), borderRadius: BorderRadius.circular(7)),
                        ),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        DateFormat('MMM').format(parseDay('${span['month']}-01')),
                        style: text(13, weight: span['month'] == chosen ? 700 : 500, color: span['month'] == chosen ? ink : context.tones.panelQuiet),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }
}

class _CategoryRow extends StatelessWidget {
  const _CategoryRow(this.name, this.cents, this.most, this.ledger, this.onTap);
  final String name;
  final int cents, most;
  final Ledger ledger;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => InkWell(
    onTap: onTap,
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      child: Row(
        children: [
          RoundIcon(iconFor(name)),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(name, style: text(16, weight: 600)),
                const SizedBox(height: 8),
                Meter(value: max(0, cents) / most, color: context.tones.primary, track: context.tones.muted, height: 5),
              ],
            ),
          ),
          const SizedBox(width: 16),
          Text(ledger.money.format(cents), style: text(16, weight: 600)),
        ],
      ),
    ),
  );
}

/// What was bought in one category in one month.
class _Entries extends StatefulWidget {
  const _Entries(this.categoryId, this.name, this.span);
  final String categoryId, name;
  final Json span;

  @override
  State<_Entries> createState() => _EntriesState();
}

class _EntriesState extends State<_Entries> {
  late final _reply = AppScope.read(context).api.get('transactions/search', {
    'categoryId': widget.categoryId,
    'startDate': widget.span['startDate'] as String,
    'endDate': widget.span['endDate'] as String,
    'limit': '200',
  });

  @override
  Widget build(BuildContext context) {
    final ledger = AppScope.of(context).ledger!;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(widget.name, style: display(24, color: context.tones.ink)),
        const SizedBox(height: 4),
        Text(monthName(widget.span['month'] as String), style: text(15, color: context.tones.quiet)),
        const SizedBox(height: 16),
        FutureBuilder(
          future: _reply,
          builder: (context, reply) => switch (reply) {
            AsyncSnapshot(:final error?) => Problem('$error'),
            AsyncSnapshot(:final data?) => Surface(
              children: ruled([for (final item in (data['transactions'] as List).cast<Json>()) EntryRow(ListRow(Entry(item)), ledger, showDay: true)]),
            ),
            _ => const Padding(
              padding: EdgeInsets.all(32),
              child: Center(child: CircularProgressIndicator()),
            ),
          },
        ),
      ],
    );
  }
}
