import 'package:material_ui/material_ui.dart';

import '../core/app_state.dart';
import '../core/dates.dart';
import '../core/ledger.dart';
import '../theme.dart';
import '../widgets.dart';
import 'activity.dart';
import 'ask.dart';
import 'bills.dart';
import 'log_sheet.dart';
import 'plan.dart';
import 'settings.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  /// Where Log stands in the bar. It opens a sheet, so it is never the selected tab.
  static const _log = 2;
  int _tab = 0;
  late final _tapped = AppScope.read(context).notifications?.tapped;

  @override
  void initState() {
    super.initState();
    _tapped?.addListener(_open);
    WidgetsBinding.instance.addPostFrameCallback((_) => _open());
  }

  @override
  void dispose() {
    _tapped?.removeListener(_open);
    super.dispose();
  }

  /// Goes to what a tapped reminder is about.
  void _open() {
    final page = _tapped?.value;
    if (page == null || !mounted) return;
    _tapped!.value = null;
    if (page == 'log') {
      LogSheet.open(context);
    } else {
      setState(() => _tab = const {'plan': 1, 'activity': 2, 'bills': 3}[page] ?? 0);
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final ledger = state.ledger!;
    final due = ledger.bills.dueSoon.length;
    return Scaffold(
      body: Column(
        children: [
          Expanded(
            child: IndexedStack(
              index: _tab,
              children: [
                OverviewTab(onTab: (tab) => setState(() => _tab = tab)),
                const PlanTab(),
                const ActivityTab(),
                const BillsTab(),
              ],
            ),
          ),
        ],
      ),
      bottomNavigationBar: DecoratedBox(
        decoration: BoxDecoration(
          border: Border(top: BorderSide(color: context.tones.border)),
        ),
        child: NavigationBar(
          selectedIndex: _tab < _log ? _tab : _tab + 1,
          onDestinationSelected: (place) => place == _log ? LogSheet.open(context) : setState(() => _tab = place < _log ? place : place - 1),
          destinations: [
            const NavigationDestination(icon: Icon(Icons.home_outlined), selectedIcon: Icon(Icons.home), label: 'Overview'),
            const NavigationDestination(icon: Icon(Icons.grid_view_outlined), selectedIcon: Icon(Icons.grid_view_rounded), label: 'Plan'),
            const NavigationDestination(key: Key('log'), icon: _LogIcon(), label: 'Log'),
            const NavigationDestination(icon: Icon(Icons.receipt_long_outlined), selectedIcon: Icon(Icons.receipt_long), label: 'Activity'),
            NavigationDestination(
              icon: Badge.count(count: due, isLabelVisible: due > 0, backgroundColor: context.tones.danger, child: const Icon(Icons.event_note_outlined)),
              selectedIcon: Badge.count(count: due, isLabelVisible: due > 0, backgroundColor: context.tones.danger, child: const Icon(Icons.event_note)),
              label: 'Bills',
            ),
          ],
        ),
      ),
    );
  }
}

class _LogIcon extends StatelessWidget {
  const _LogIcon();

  @override
  Widget build(BuildContext context) => Container(
    width: 56,
    height: 32,
    decoration: BoxDecoration(color: context.tones.primary, borderRadius: BorderRadius.circular(16)),
    child: Icon(Icons.add, color: context.tones.onPrimary),
  );
}

/// A tab: a title, what is wrong with the connection if anything, and content that can be pulled down to refresh.
class TabPage extends StatelessWidget {
  const TabPage({super.key, required this.title, required this.children, this.actions = const [], this.controller});
  final String title;
  final List<Widget> children, actions;
  final ScrollController? controller;

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    return SafeArea(
      bottom: false,
      child: RefreshIndicator(
        onRefresh: state.refresh,
        child: ListView(
          controller: controller,
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          children: [
            ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 52),
              child: Row(
                children: [
                  Expanded(
                    child: Semantics(
                      header: true,
                      child: Padding(
                        padding: const EdgeInsets.only(left: 4),
                        child: Text(title, style: display(30, color: context.tones.ink, weight: 800)),
                      ),
                    ),
                  ),
                  ...actions,
                ],
              ),
            ),
            const SizedBox(height: 8),
            if (state.offline) _Offline(state),
            ...children,
          ],
        ),
      ),
    );
  }
}

class _Offline extends StatelessWidget {
  const _Offline(this.state);
  final AppState state;

  @override
  Widget build(BuildContext context) {
    final at = state.ledger!.readAt;
    final time = TimeOfDay.fromDateTime(at).format(context);
    final sameDay = DateUtils.isSameDay(at, DateTime.now());
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Semantics(
        liveRegion: true,
        child: Container(
          padding: const EdgeInsets.fromLTRB(14, 4, 4, 4),
          decoration: BoxDecoration(color: context.tones.warnSoft, borderRadius: BorderRadius.circular(14)),
          child: Row(
            children: [
              const Icon(Icons.cloud_off_outlined, size: 20),
              const SizedBox(width: 10),
              Expanded(child: Text('Can’t reach your server. Figures from ${sameDay ? time : '${shortDay(formatDay(at))}, $time'}.', style: text(14))),
              TextButton(onPressed: state.refresh, child: const Text('Retry')),
            ],
          ),
        ),
      ),
    );
  }
}

class OverviewTab extends StatelessWidget {
  const OverviewTab({super.key, required this.onTab});
  final ValueChanged<int> onTab;

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final ledger = state.ledger!;
    final money = ledger.money;
    final room = ledger.room;
    final over = ledger.spending.where((row) => row.available < 0).toList();
    final bills = [...ledger.bills.dueSoon, ...ledger.bills.upcoming].take(3).toList();
    final recent = foldTransfers(ledger.transactions).take(5).toList();
    final until = room == null
        ? ''
        : room.payday == null
        ? 'through ${shortDay(room.through)}'
        : 'until ${shortDay(room.payday!)}';
    return TabPage(
      title: 'Overview',
      actions: [
        if (ledger.aiEnabled)
          IconButton(
            key: const Key('ask'),
            tooltip: 'Ask your budget',
            icon: const Icon(Icons.forum_outlined),
            onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const AskScreen())),
          ),
        Semantics(
          button: true,
          label: 'Settings',
          excludeSemantics: true,
          child: InkResponse(
            key: const Key('settings'),
            radius: 26,
            onTap: () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => const SettingsScreen())),
            child: Padding(
              padding: const EdgeInsets.all(6),
              child: CircleAvatar(
                radius: 18,
                backgroundColor: context.tones.goodSoft,
                child: Text(state.name.isEmpty ? '?' : state.name.characters.first.toUpperCase(), style: text(16, weight: 700, color: context.tones.ink)),
              ),
            ),
          ),
        ),
      ],
      children: [
        if (room != null)
          LeadPanel(
            scenic: true,
            label: room.shortfall > 0 ? 'Short $until' : 'Left for everyday spending',
            figure: Figure(money, room.shortfall > 0 ? room.shortfall : room.available, size: 44, color: context.tones.onPanel),
            child: room.shortfall > 0 || room.available <= 0
                ? null
                : Text('About ${money.format(room.daily ~/ money.scale * money.scale)} a day $until', style: text(15, color: context.tones.panelQuiet)),
          ),
        if (state.waiting.isNotEmpty) WaitingExpenses(state),
        if (ledger.readyToAssign != 0 || over.isNotEmpty) ...[
          const SectionTitle('Needs a decision'),
          Surface(
            children: ruled([
              if (ledger.readyToAssign != 0)
                ListTile(
                  leading: RoundIcon(ledger.readyToAssign > 0 ? Icons.call_split : Icons.warning_amber),
                  title: Text(
                    ledger.readyToAssign > 0
                        ? '${money.format(ledger.readyToAssign)} has no job yet'
                        : 'You planned ${money.format(-ledger.readyToAssign)} more than you have',
                    style: text(16, weight: 600),
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => onTab(1),
                ),
              for (final row in over)
                ListTile(
                  leading: RoundIcon(iconFor(row.name)),
                  title: Text('${row.name} is over by ${money.format(-row.available)}', style: text(16, weight: 600)),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => showSheet<void>(context, CategorySheet(row.id, messenger: ScaffoldMessenger.of(context))),
                ),
            ]),
          ),
        ],
        if (bills.isNotEmpty) ...[
          SectionTitle(
            'Next bills',
            trailing: TextButton(onPressed: () => onTab(3), child: const Text('See all')),
          ),
          Surface(children: ruled([for (final bill in bills) BillRow(bill, ledger)])),
        ],
        if (recent.isEmpty) ...[
          const SectionTitle('Next step'),
          Surface(
            children: [
              ListTile(
                leading: const RoundIcon(Icons.add),
                title: Text('Log your first purchase', style: text(16, weight: 600)),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => LogSheet.open(context),
              ),
            ],
          ),
        ] else ...[
          SectionTitle(
            'Latest',
            trailing: TextButton(onPressed: () => onTab(2), child: const Text('See all')),
          ),
          Surface(children: ruled([for (final row in recent) EntryRow(row, ledger, showDay: true)])),
        ],
      ],
    );
  }
}

class WaitingExpenses extends StatelessWidget {
  const WaitingExpenses(this.state, {super.key});
  final AppState state;

  @override
  Widget build(BuildContext context) {
    final ledger = state.ledger!;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SectionTitle(
          'Waiting on this phone',
          trailing: TextButton(onPressed: () => state.sendWaiting(again: true), child: const Text('Send now')),
        ),
        Surface(
          children: ruled([
            for (final item in state.waiting)
              ListTile(
                leading: const RoundIcon(Icons.schedule),
                title: Text(
                  '${ledger.money.format((item.body['amountCents'] as int).abs())}${item.body['payeeName'] == null ? '' : ' at ${item.body['payeeName']}'}',
                  style: text(16, weight: 600),
                ),
                subtitle: Text(
                  item.problem ?? 'Not in your budget yet',
                  style: text(14, color: item.problem == null ? context.tones.quiet : context.tones.danger),
                ),
                trailing: IconButton(
                  tooltip: 'Delete',
                  icon: const Icon(Icons.close),
                  onPressed: () async {
                    if (await confirm(context, title: 'Delete this expense?', body: 'It was never sent to your server.', action: 'Delete', danger: true)) {
                      await state.dropWaiting(item.id);
                    }
                  },
                ),
              ),
          ]),
        ),
      ],
    );
  }
}
