import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/dates.dart';
import '../core/ledger.dart';
import '../theme.dart';
import '../widgets.dart';
import 'home.dart';
import 'log_sheet.dart';
import 'places.dart';
import 'spending.dart';

class ActivityTab extends StatefulWidget {
  const ActivityTab({super.key});

  @override
  State<ActivityTab> createState() => _ActivityTabState();
}

class _ActivityTabState extends State<ActivityTab> {
  final _search = TextEditingController();
  final _scroll = ScrollController();
  Timer? _settle;
  Ledger? _shownFor;
  List<Entry>? _entries;
  String? _cursor;
  String _query = '';
  List<String> _tags = const [];
  String? _tag;
  bool _loading = false;
  String? _problem;
  int _asked = 0;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      if (_cursor != null && !_loading && _problem == null && _scroll.position.extentAfter < 600) unawaited(_load(more: true));
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final state = AppScope.of(context);
    // New figures mean the list may have changed too.
    if (state.ledger == null || state.ledger == _shownFor) return;
    _shownFor = state.ledger;
    if (state.offline) return;
    unawaited(_load());
    unawaited(_loadTags());
  }

  Future<void> _loadTags() async {
    try {
      final reply = await AppScope.read(context).api.get('tags');
      final tags = [for (final tag in (reply['tags'] as List).cast<Json>()) tag['name'] as String];
      if (!mounted) return;
      setState(() => _tags = tags);
      // Its last entry may have lost it.
      if (_tag != null && !tags.contains(_tag)) _choose(null);
    } on ApiException {
      // The list itself says when the server is out of reach.
    }
  }

  void _choose(String? tag) {
    setState(() => _tag = tag);
    unawaited(_load());
  }

  @override
  void dispose() {
    _settle?.cancel();
    _search.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _load({bool more = false}) async {
    final asked = ++_asked;
    _loading = true;
    try {
      final reply = await AppScope.read(context).api
          .get('transactions/search', {'limit': '50', if (_query.isNotEmpty) 'query': _query, 'tag': ?_tag, if (more) 'cursor': _cursor!});
      if (!mounted || asked != _asked) return;
      final page = [for (final item in (reply['transactions'] as List).cast<Json>()) Entry(item)];
      setState(() {
        _entries = more ? [..._entries!, ...page] : page;
        _cursor = reply['nextCursor'] as String?;
        _problem = null;
      });
    } on ApiException catch (error) {
      if (mounted && asked == _asked) setState(() => _problem = error.message);
    } finally {
      if (asked == _asked) _loading = false;
    }
  }

  void _searchFor(String value) {
    _settle?.cancel();
    _settle = Timer(const Duration(milliseconds: 250), () {
      _query = value.trim();
      unawaited(_load());
    });
  }

  @override
  Widget build(BuildContext context) {
    final ledger = AppScope.of(context).ledger!;
    final rows = foldTransfers(_entries ?? (_query.isEmpty && _tag == null ? ledger.transactions : const []));
    final days = <String, List<ListRow>>{};
    for (final row in rows) {
      (days[row.entry.date] ??= []).add(row);
    }
    return TabPage(
      title: 'Activity',
      controller: _scroll,
      actions: [
        IconButton(
          key: const Key('spending'),
          tooltip: 'Spending',
          icon: const Icon(Icons.bar_chart),
          onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const SpendingScreen())),
        ),
        IconButton(
          key: const Key('places'),
          tooltip: 'Places',
          icon: const Icon(Icons.map_outlined),
          onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const PlacesScreen())),
        ),
      ],
      children: [
        TextField(
          controller: _search,
          onChanged: _searchFor,
          autocorrect: false,
          textInputAction: TextInputAction.search,
          decoration: InputDecoration(
            hintText: 'Search payees and notes',
            prefixIcon: const Icon(Icons.search),
            suffixIcon: _search.text.isEmpty
                ? null
                : IconButton(
                    tooltip: 'Clear',
                    icon: const Icon(Icons.close),
                    onPressed: () {
                      _search.clear();
                      _searchFor('');
                    },
                  ),
          ),
        ),
        if (_tags.isNotEmpty)
          SizedBox(
            height: 56,
            child: ListView(
              key: const Key('tag-filter'),
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.only(top: 10),
              children: [
                for (final tag in _tags)
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: FilterChip(label: Text(tag), selected: tag == _tag, onSelected: (on) => _choose(on ? tag : null)),
                  ),
              ],
            ),
          ),
        for (final MapEntry(key: day, value: list) in days.entries) ...[
          SectionTitle(humanDay(day, ledger.today)),
          Surface(children: ruled([for (final row in list) EntryRow(row, ledger)])),
        ],
        if (_problem case final problem?)
          Padding(
            padding: const EdgeInsets.only(top: 16),
            child: Problem(
              problem,
              action: TextButton(
                onPressed: () => _load(more: _cursor != null && _entries != null),
                child: const Text('Try again'),
              ),
            ),
          )
        else if (rows.isEmpty && _entries != null)
          Padding(
            padding: const EdgeInsets.only(top: 48),
            child: Text(
              _query.isNotEmpty ? 'Nothing matches “$_query”.' : 'Nothing logged yet. Tap Log after your next purchase.',
              textAlign: TextAlign.center,
              style: text(16, color: context.tones.quiet),
            ),
          )
        else if (_cursor != null)
          const Padding(
            padding: EdgeInsets.all(24),
            child: Center(child: CircularProgressIndicator()),
          ),
      ],
    );
  }
}

class EntryRow extends StatelessWidget {
  const EntryRow(this.row, this.ledger, {super.key, this.showDay = false});
  final ListRow row;
  final Ledger ledger;
  final bool showDay;

  @override
  Widget build(BuildContext context) {
    final entry = row.entry;
    final transfer = entry.transferGroup != null;
    final title = transfer ? 'Transfer' : entry.payee ?? entry.notes ?? ledger.categoryName(entry.categoryId);
    final other = entry.otherAccountId == null ? '' : ledger.accountName(entry.otherAccountId!);
    final detail = transfer
        ? entry.amount < 0
              ? '${ledger.accountName(entry.accountId)} → $other'
              : '$other → ${ledger.accountName(entry.accountId)}'
        : [
            ledger.categoryName(entry.categoryId),
            if (!showDay) ledger.accountName(entry.accountId),
            if (showDay) humanDay(entry.date, ledger.today),
          ].join(' · ');
    return ListTile(
      minVerticalPadding: 10,
      leading: transfer ? const RoundIcon(Icons.swap_horiz) : BrandMark(entry.payee, icon: iconFor(ledger.categoryName(entry.categoryId))),
      title: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: text(16, weight: 600)),
      subtitle: Text(
        detail,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: text(14, color: context.tones.quiet),
      ),
      trailing: Text(
        transfer ? ledger.money.format(entry.amount.abs()) : '${entry.amount > 0 ? '+' : ''}${ledger.money.format(entry.amount)}',
        style: text(
          16,
          weight: 600,
          color: transfer
              ? context.tones.quiet
              : entry.amount > 0
              ? context.tones.positive
              : context.tones.ink,
        ),
      ),
      onTap: () => showSheet<void>(context, EntrySheet(row, messenger: ScaffoldMessenger.of(context))),
    );
  }
}

class EntrySheet extends StatefulWidget {
  const EntrySheet(this.row, {super.key, required this.messenger});
  final ListRow row;
  final ScaffoldMessengerState messenger;

  @override
  State<EntrySheet> createState() => _EntrySheetState();
}

class _EntrySheetState extends State<EntrySheet> {
  bool _busy = false;
  String? _problem;

  Future<void> _delete() async {
    final state = AppScope.read(context);
    final navigator = Navigator.of(context);
    setState(() {
      _busy = true;
      _problem = null;
    });
    try {
      final reply = await state.change((api) => api.delete('transactions/${widget.row.entry.id}'));
      navigator.pop();
      final dueAgain = (reply['dueAgain'] as List?)?.isNotEmpty ?? false;
      sayWithUndo(widget.messenger, state, dueAgain ? 'Deleted. Its bill is due again.' : 'Deleted.', reply['changeId']);
    } on ApiException catch (error) {
      if (mounted) setState(() => _problem = error.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ledger = AppScope.of(context).ledger;
    if (ledger == null) return const SizedBox.shrink();
    final entry = widget.row.entry;
    final transfer = entry.transferGroup != null;
    final facts = [
      if (!transfer) ('Category', ledger.categoryName(entry.categoryId)),
      (
        transfer
            ? entry.amount < 0
                  ? 'From'
                  : 'To'
            : 'Account',
        ledger.accountName(entry.accountId),
      ),
      if (entry.otherAccountId case final other?) (entry.amount < 0 ? 'To' : 'From', ledger.accountName(other)),
      ('Date', humanDay(entry.date, ledger.today)),
      if (entry.tags.isNotEmpty) ('Tags', entry.tags.join(', ')),
      if (entry.place case final place?) ('Place', place.label),
      if (entry.notes case final notes? when notes.isNotEmpty) ('Note', notes),
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(transfer ? 'Transfer' : entry.payee ?? ledger.categoryName(entry.categoryId), style: display(24, color: context.tones.ink)),
        const SizedBox(height: 8),
        Figure(ledger.money, transfer ? entry.amount.abs() : entry.amount),
        const SizedBox(height: 16),
        Surface(
          children: ruled([
            for (final (label, value) in facts)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(label, style: text(15, color: context.tones.quiet)),
                    const SizedBox(width: 16),
                    Expanded(
                      child: Text(value, textAlign: TextAlign.end, style: text(16, weight: 500)),
                    ),
                  ],
                ),
              ),
          ]),
        ),
        if (_problem case final problem?) Padding(padding: const EdgeInsets.only(top: 12), child: Problem(problem)),
        const SizedBox(height: 16),
        if (!transfer) ...[
          FilledButton(
            onPressed: _busy ? null : () => leaveFor(context, (context) => LogSheet.open(context, editing: entry)),
            child: const Text('Edit'),
          ),
          const SizedBox(height: 6),
        ],
        TextButton(
          onPressed: _busy ? null : _delete,
          style: TextButton.styleFrom(foregroundColor: context.tones.danger),
          child: const Text('Delete'),
        ),
      ],
    );
  }
}
