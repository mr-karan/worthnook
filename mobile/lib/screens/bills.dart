import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/dates.dart';
import '../core/ledger.dart';
import '../theme.dart';
import '../widgets.dart';
import 'bill_sheet.dart';
import 'home.dart';
import 'settings.dart';

class BillsTab extends StatelessWidget {
  const BillsTab({super.key});

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final ledger = state.ledger!;
    final bills = ledger.bills;
    final none = bills.dueSoon.isEmpty && bills.upcoming.isEmpty && bills.paidThisMonth.isEmpty && bills.others.isEmpty;
    return TabPage(
      title: 'Bills',
      actions: [IconButton(key: const Key('add-bill'), tooltip: 'Add a bill', icon: const Icon(Icons.add), onPressed: () => BillSheet.open(context))],
      children: [
        if (none)
          Padding(
            padding: const EdgeInsets.only(top: 48),
            child: Text(
              'Add rent, electricity or a subscription to see what is left to pay.',
              textAlign: TextAlign.center,
              style: text(16, color: context.tones.quiet),
            ),
          )
        else
          LeadPanel(
            label: 'Left to pay in ${monthName(ledger.month)}',
            figure: Figure(ledger.money, bills.unpaid, color: context.tones.onPanel),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Meter(
                  value: bills.committed == 0 ? 1 : bills.paid / bills.committed,
                  color: context.tones.onPanel,
                  track: context.tones.onPanel.withValues(alpha: 0.2),
                ),
                const SizedBox(height: 8),
                Text('${ledger.money.format(bills.paid)} paid of ${ledger.money.format(bills.committed)}', style: text(15, color: context.tones.panelQuiet)),
              ],
            ),
          ),
        if (!none && state.notifications != null && !state.reminds)
          Padding(
            padding: const EdgeInsets.only(top: 12),
            child: Surface(
              children: [
                ListTile(
                  leading: const RoundIcon(Icons.notifications_outlined),
                  title: Text('Remind me before a bill is due', style: text(16, weight: 500)),
                  trailing: TextButton(onPressed: () => turnOnReminders(context), child: const Text('Turn on')),
                ),
              ],
            ),
          ),
        for (final (title, list) in [('Due soon', bills.dueSoon), ('Later this month', bills.upcoming)])
          if (list.isNotEmpty) ...[
            SectionTitle(title),
            Surface(children: ruled([for (final bill in list) BillRow(bill, ledger)])),
          ],
        if (bills.paidThisMonth.isNotEmpty) ...[
          const SectionTitle('Paid'),
          Surface(
            children: ruled([
              for (final bill in bills.paidThisMonth)
                ListTile(
                  leading: const RoundIcon(Icons.check),
                  onTap: () => BillSheet.open(context, editing: bill.bill),
                  title: Text(bill.name, style: text(16, weight: 500)),
                  subtitle: Text(shortDay(bill.paidDate), style: text(14, color: context.tones.quiet)),
                  trailing: Text(ledger.money.format(bill.amount), style: text(16, color: context.tones.quiet)),
                ),
            ]),
          ),
        ],
        if (bills.others.isNotEmpty) ...[
          const SectionTitle('Other bills'),
          Surface(
            children: ruled([
              for (final bill in bills.others)
                ListTile(
                  leading: BrandMark(bill.name, icon: iconFor(bill.categoryName ?? bill.name)),
                  title: Text(bill.name, style: text(16, weight: 500)),
                  subtitle: Text(
                    bill.ended
                        ? 'Ended'
                        : bill.active
                        ? 'Due ${shortDay(bill.nextDueDate)}'
                        : 'Paused',
                    style: text(14, color: context.tones.quiet),
                  ),
                  trailing: Text(ledger.money.format(bill.amount), style: text(16, color: context.tones.quiet)),
                  onTap: () => BillSheet.open(context, editing: bill),
                ),
            ]),
          ),
        ],
      ],
    );
  }
}

class BillRow extends StatelessWidget {
  const BillRow(this.bill, this.ledger, {super.key});
  final DueBill bill;
  final Ledger ledger;

  @override
  Widget build(BuildContext context) {
    final when = switch (bill.days) {
      < -1 => '${-bill.days} days late',
      -1 => '1 day late',
      0 => 'Due today',
      1 => 'Due tomorrow',
      < 7 => 'Due in ${bill.days} days',
      _ => 'Due ${shortDay(bill.dueDate)}',
    };
    return ListTile(
      minVerticalPadding: 10,
      leading: BrandMark(bill.name, icon: iconFor(bill.categoryName ?? bill.name)),
      title: Text(bill.name, style: text(16, weight: 600)),
      subtitle: Text(
        [when, if (bill.autopay) 'Autopay', if (!bill.covered) '${ledger.money.format(bill.short)} short'].join(' · '),
        style: text(14, color: bill.days < 0 || !bill.covered ? context.tones.danger : context.tones.quiet),
      ),
      trailing: Text(ledger.money.format(bill.amount), style: text(16, weight: 600)),
      onTap: () => showSheet<void>(context, PaySheet(bill, messenger: ScaffoldMessenger.of(context))),
    );
  }
}

class PaySheet extends StatefulWidget {
  const PaySheet(this.bill, {super.key, required this.messenger});
  final DueBill bill;
  final ScaffoldMessengerState messenger;

  @override
  State<PaySheet> createState() => _PaySheetState();
}

class _PaySheetState extends State<PaySheet> {
  late final Ledger _ledger = AppScope.read(context).ledger!;
  late final _amount = TextEditingController(text: _ledger.money.input(widget.bill.amount));
  final _id = newId();
  bool _busy = false;
  String? _problem;

  @override
  void dispose() {
    _amount.dispose();
    super.dispose();
  }

  Future<void> _pay([Entry? existing]) async {
    final cents = _ledger.money.parse(_amount.text);
    if (existing == null && (cents == null || cents == 0)) return setState(() => _problem = 'Enter what you paid.');
    await _run(
      (api) => api.post('bills/${widget.bill.id}/mark-paid', {
        'dueDate': widget.bill.dueDate,
        if (existing != null) 'transactionId': existing.id else ...{'id': _id, 'date': _ledger.today, if (cents != widget.bill.amount) 'amountCents': -cents!},
      }),
      '${widget.bill.name} is paid.',
    );
  }

  Future<void> _skip() => _run(
    (api) => api.post('bills/${widget.bill.id}/skip', {'dueDate': widget.bill.dueDate}),
    'Skipped ${widget.bill.name} on ${shortDay(widget.bill.dueDate)}.',
  );

  Future<void> _run(Future<Json> Function(Api api) change, String done) async {
    final state = AppScope.read(context);
    final navigator = Navigator.of(context);
    setState(() {
      _busy = true;
      _problem = null;
    });
    try {
      final reply = await state.change(change);
      navigator.pop();
      sayWithUndo(widget.messenger, state, done, reply['changeId']);
    } on ApiException catch (error) {
      if (mounted) setState(() => _problem = error.unreachable ? '${error.message} This is not saved.' : error.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final bill = widget.bill;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(bill.name, style: display(24, color: context.tones.ink)),
        const SizedBox(height: 6),
        Text(
          [
            'Due ${humanDay(bill.dueDate, _ledger.today).toLowerCase() == 'today' ? 'today' : shortDay(bill.dueDate)}',
            if (bill.accountName != null) 'from ${bill.accountName}',
          ].join(' '),
          style: text(16, color: context.tones.quiet),
        ),
        const SizedBox(height: 20),
        if (!bill.canMarkPaid)
          const Text('Pay the earlier date first.')
        else ...[
          if (bill.matches.isNotEmpty) ...[
            Text('Did you already log it?', style: text(16, weight: 600)),
            const SizedBox(height: 10),
            Surface(
              children: ruled([
                for (final entry in bill.matches)
                  ListTile(
                    title: Text(entry.payee ?? 'Expense', style: text(16, weight: 500)),
                    subtitle: Text(humanDay(entry.date, _ledger.today), style: text(14, color: context.tones.quiet)),
                    trailing: Text('${_ledger.money.format(entry.amount.abs())}  Use', style: text(15, weight: 600, color: context.tones.primary)),
                    onTap: _busy ? null : () => _pay(entry),
                  ),
              ]),
            ),
            const SizedBox(height: 20),
          ],
          AmountField(money: _ledger.money, controller: _amount, label: 'Amount paid'),
          const SizedBox(height: 16),
          BusyButton(label: 'Mark as paid', busy: _busy, onPressed: _pay),
        ],
        if (_problem case final problem?) Padding(padding: const EdgeInsets.only(top: 12), child: Problem(problem)),
        const SizedBox(height: 6),
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceEvenly,
          children: [
            if (bill.canMarkPaid) TextButton(onPressed: _busy ? null : _skip, child: const Text('Skip this one')),
            TextButton(
              onPressed: _busy ? null : () => leaveFor(context, (context) => BillSheet.open(context, editing: bill.bill)),
              child: const Text('Edit bill'),
            ),
          ],
        ),
      ],
    );
  }
}
