import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../theme.dart';
import '../widgets.dart';

/// Chooses an entry's tags from the household's own, or adds a new one. Closing it without Done changes nothing.
class TagPicker extends StatefulWidget {
  const TagPicker(this.tags, {super.key});
  final List<String> tags;

  static Future<List<String>?> open(BuildContext context, List<String> tags) => showSheet<List<String>>(context, TagPicker(tags), scrolls: false);

  @override
  State<TagPicker> createState() => _TagPickerState();
}

class _TagPickerState extends State<TagPicker> {
  final _typed = TextEditingController();
  late final _chosen = [...widget.tags];
  late List<String> _known = widget.tags;
  String? _problem;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    _typed.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final reply = await AppScope.read(context).api.get('tags');
      if (mounted) setState(() => _known = {..._known, for (final tag in (reply['tags'] as List).cast<Json>()) tag['name'] as String}.toList());
    } on ApiException catch (error) {
      if (mounted) setState(() => _problem = error.message);
    }
  }

  static bool _same(String a, String b) => a.toLowerCase() == b.toLowerCase();

  void _toggle(String tag) => setState(() {
    final had = _chosen.length;
    _chosen.removeWhere((other) => _same(other, tag));
    if (_chosen.length == had) _chosen.add(tag);
  });

  void _add() {
    final typed = _typed.text.trim().replaceAll(RegExp(r'\s+'), ' ');
    _typed.clear();
    if (typed.isEmpty) return setState(() {});
    final tag = _known.where((known) => _same(known, typed)).firstOrNull ?? typed;
    setState(() {
      if (!_known.contains(tag)) _known = [tag, ..._known];
      if (!_chosen.any((other) => _same(other, tag))) _chosen.add(tag);
    });
  }

  @override
  Widget build(BuildContext context) {
    final typed = _typed.text.trim().toLowerCase();
    final shown = _known.where((tag) => tag.toLowerCase().contains(typed)).toList();
    return FormSheet(
      problem: _problem,
      button: FilledButton(
        onPressed: () {
          _add();
          Navigator.pop(context, _chosen);
        },
        child: const SizedBox(
          width: double.infinity,
          child: Text('Done', textAlign: TextAlign.center),
        ),
      ),
      children: [
        Text('Tags', style: display(24, color: context.tones.ink)),
        const SizedBox(height: 14),
        TextField(
          key: const Key('new-tag'),
          controller: _typed,
          autofocus: _known.isEmpty,
          maxLength: 50,
          textInputAction: TextInputAction.done,
          onChanged: (_) => setState(() {}),
          onEditingComplete: _add,
          decoration: InputDecoration(
            labelText: 'Find or add a tag',
            hintText: 'Goa trip',
            counterText: '',
            suffixIcon: typed.isEmpty ? null : IconButton(tooltip: 'Add', icon: const Icon(Icons.add), onPressed: _add),
          ),
        ),
        const SizedBox(height: 14),
        Wrap(
          spacing: 8,
          runSpacing: 4,
          children: [
            for (final tag in shown) FilterChip(label: Text(tag), selected: _chosen.any((other) => _same(other, tag)), onSelected: (_) => _toggle(tag)),
          ],
        ),
      ],
    );
  }
}
