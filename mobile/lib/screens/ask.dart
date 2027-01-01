import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../theme.dart';
import '../widgets.dart';

const _questions = ['Where do I stand this month?', 'What did I spend on eating out?', 'Which bills are due soon?', 'How much is left to assign?'];

class _Turn {
  _Turn(this.question);
  final String question;
  String answer = '';
  String? problem;
  bool done = false;
}

/// Questions about the budget, answered by the assistant on their server. It reads and never changes anything.
class AskScreen extends StatefulWidget {
  const AskScreen({super.key});

  @override
  State<AskScreen> createState() => _AskScreenState();
}

class _AskScreenState extends State<AskScreen> {
  final _typed = TextEditingController();
  final _scroll = ScrollController();
  final _turns = <_Turn>[];
  StreamSubscription<Json>? _answer;

  bool get _busy => _answer != null;

  @override
  void dispose() {
    unawaited(_answer?.cancel());
    _typed.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _ask(String words) {
    final question = words.trim();
    if (question.isEmpty || _busy) return;
    _typed.clear();
    final answered = _turns.where((turn) => turn.problem == null && turn.answer.isNotEmpty).toList();
    final turn = _Turn(question);
    final messages = [
      // The server reads at most 30 messages.
      for (final earlier in answered.skip(answered.length > 10 ? answered.length - 10 : 0)) ...[
        {'role': 'user', 'content': earlier.question},
        {'role': 'assistant', 'content': earlier.answer.length > 4000 ? earlier.answer.substring(0, 4000) : earlier.answer},
      ],
      {'role': 'user', 'content': question},
    ];
    void end([String? problem]) {
      if (!mounted) return;
      setState(() {
        turn.done = true;
        turn.problem = problem ?? turn.problem ?? (turn.answer.isEmpty ? 'No answer came back. Ask again.' : null);
        _answer = null;
      });
      _follow();
    }

    setState(() {
      _turns.add(turn);
      _answer = AppScope.read(context).api
          .ask(messages)
          .listen(
            (event) {
              // Words before it looks something up are not the answer.
              if (event['type'] == 'tool') setState(() => turn.answer = '');
              if (event['type'] == 'delta') setState(() => turn.answer += event['text'] as String);
              if (event['type'] == 'error') setState(() => turn.problem = event['message'] as String);
              _follow();
            },
            onError: (Object error) => end(error is ApiException ? error.message : 'The answer was cut off. Ask again.'),
            onDone: end,
            cancelOnError: true,
          );
    });
    _follow();
  }

  void _follow() => WidgetsBinding.instance.addPostFrameCallback((_) {
    if (_scroll.hasClients) unawaited(_scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 180), curve: Curves.easeOut));
  });

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Ask your budget')),
    body: SafeArea(
      child: Column(
        children: [
          Expanded(
            child: _turns.isEmpty
                ? ListView(
                    padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
                    children: [
                      Surface(
                        children: ruled([
                          for (final question in _questions)
                            ListTile(
                              title: Text(question, style: text(16, weight: 500)),
                              trailing: Icon(Icons.arrow_upward, size: 20, color: context.tones.primary),
                              onTap: () => _ask(question),
                            ),
                        ]),
                      ),
                    ],
                  )
                : ListView(controller: _scroll, padding: const EdgeInsets.fromLTRB(16, 12, 16, 16), children: [for (final turn in _turns) _TurnView(turn)]),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 8, 10),
            child: Row(
              children: [
                Expanded(
                  child: TextField(
                    key: const Key('question'),
                    controller: _typed,
                    minLines: 1,
                    maxLines: 4,
                    maxLength: 1000,
                    textCapitalization: TextCapitalization.sentences,
                    textInputAction: TextInputAction.send,
                    onSubmitted: _ask,
                    decoration: const InputDecoration(hintText: 'Ask about your money', counterText: ''),
                  ),
                ),
                const SizedBox(width: 4),
                IconButton(tooltip: 'Ask', onPressed: _busy ? null : () => _ask(_typed.text), icon: const Icon(Icons.send), color: context.tones.primary),
              ],
            ),
          ),
        ],
      ),
    ),
  );
}

class _TurnView extends StatelessWidget {
  const _TurnView(this.turn);
  final _Turn turn;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 20),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Align(
          alignment: Alignment.centerRight,
          child: Container(
            margin: const EdgeInsets.only(left: 48),
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 11),
            decoration: BoxDecoration(color: context.tones.goodSoft, borderRadius: BorderRadius.circular(20)),
            child: Text(turn.question, style: text(16, weight: 500)),
          ),
        ),
        const SizedBox(height: 12),
        if (turn.answer.isEmpty && turn.problem == null)
          Text('Looking at your figures…', style: text(16, color: context.tones.quiet))
        else
          Semantics(
            liveRegion: turn.done,
            child: Padding(padding: const EdgeInsets.symmetric(horizontal: 4), child: Answer(turn.answer)),
          ),
        if (turn.problem case final problem?) Padding(padding: const EdgeInsets.only(top: 8), child: Problem(problem)),
      ],
    ),
  );
}

/// The little formatting an answer uses: bold words and bullets.
class Answer extends StatelessWidget {
  const Answer(this.words, {super.key});
  final String words;

  @override
  Widget build(BuildContext context) {
    final style = text(16, color: context.tones.ink);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (final line in words.split('\n'))
          if (line.trim().isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: switch (RegExp(r'^\s*[-*•]\s+(.*)$').firstMatch(line)) {
                final bullet? => Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('•  ', style: style.copyWith(color: context.tones.primary)),
                    Expanded(child: _rich(bullet[1]!, style)),
                  ],
                ),
                null => _rich(line.replaceFirst(RegExp(r'^#+\s*'), ''), style),
              },
            ),
      ],
    );
  }

  static Widget _rich(String line, TextStyle style) => Text.rich(
    TextSpan(
      style: style,
      children: [
        for (final (i, part) in line.split('**').indexed)
          TextSpan(
            text: part,
            style: i.isOdd ? style.copyWith(fontVariations: text(16, weight: 700).fontVariations, fontWeight: FontWeight.w700) : null,
          ),
      ],
    ),
  );
}
