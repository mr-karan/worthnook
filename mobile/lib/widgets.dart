import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'core/api.dart';
import 'core/app_state.dart';
import 'core/money.dart';
import 'theme.dart';

/// Gives every screen the app's state and rebuilds it when that changes.
class AppScope extends InheritedNotifier<AppState> {
  const AppScope({super.key, required AppState state, required super.child}) : super(notifier: state);

  static AppState of(BuildContext context) => context.dependOnInheritedWidgetOfExactType<AppScope>()!.notifier!;

  /// For a button's action, which does not need to rebuild.
  static AppState read(BuildContext context) => context.getInheritedWidgetOfExactType<AppScope>()!.notifier!;
}

class Mark extends StatelessWidget {
  const Mark({super.key, this.size = 56, this.inverse = false});
  final double size;
  final bool inverse;

  @override
  Widget build(BuildContext context) => Image.asset(
    inverse || Theme.of(context).brightness == Brightness.dark ? 'assets/icon/mark-inverse.png' : 'assets/icon/mark.png',
    width: size,
    height: size,
    excludeFromSemantics: true,
  );
}

/// A lead amount, with the decimals set smaller.
class Figure extends StatelessWidget {
  const Figure(this.money, this.cents, {super.key, this.size = 40, this.color});
  final Money money;
  final int cents;
  final double size;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final (whole, fraction) = money.parts(cents);
    return Semantics(
      label: '$whole$fraction',
      excludeSemantics: true,
      child: FittedBox(
        fit: BoxFit.scaleDown,
        alignment: Alignment.centerLeft,
        child: Text.rich(
          TextSpan(
            children: [
              TextSpan(text: whole),
              TextSpan(
                text: fraction,
                style: TextStyle(fontSize: size * 0.55),
              ),
            ],
          ),
          maxLines: 1,
          style: display(size, color: color ?? context.tones.ink, weight: 650),
        ),
      ),
    );
  }
}

/// A sheet on the page.
class Surface extends StatelessWidget {
  const Surface({super.key, required this.children, this.padding = EdgeInsets.zero});
  final List<Widget> children;
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context) => Material(
    color: context.tones.card,
    clipBehavior: Clip.antiAlias,
    shape: RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(18),
      side: BorderSide(color: context.tones.border),
    ),
    child: Padding(
      padding: padding,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
    ),
  );
}

/// Rows with a line between each two.
List<Widget> ruled(Iterable<Widget> rows) => [
  for (final (index, row) in rows.indexed) ...[if (index > 0) const Divider(indent: 16), row],
];

/// The one teal panel a screen may have, for its main figure.
class LeadPanel extends StatelessWidget {
  const LeadPanel({super.key, required this.label, required this.figure, this.child, this.scenic = false});
  final String label;
  final Widget figure;
  final Widget? child;

  /// Shows the valley behind the end of the panel. Only a tab's own panel has it.
  final bool scenic;

  @override
  Widget build(BuildContext context) => Container(
    clipBehavior: Clip.antiAlias,
    decoration: BoxDecoration(color: context.tones.panel, borderRadius: BorderRadius.circular(18)),
    child: Stack(
      children: [
        if (scenic)
          Positioned.fill(
            child: ShaderMask(
              blendMode: BlendMode.dstIn,
              shaderCallback: const LinearGradient(colors: [Colors.transparent, Colors.black], stops: [0.5, 1]).createShader,
              child: const Valley(),
            ),
          ),
        Padding(
          padding: const EdgeInsets.all(20),
          child: SizedBox(
            width: double.infinity,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(label, style: text(15, color: context.tones.panelQuiet, weight: 500)),
                const SizedBox(height: 6),
                figure,
                if (child case final child?) ...[const SizedBox(height: 12), child],
              ],
            ),
          ),
        ),
      ],
    ),
  );
}

/// The valley from the web app, rendered from server/webapp/src/assets/valley.svg.
class Valley extends StatelessWidget {
  const Valley({super.key, this.alignment = Alignment.centerRight});
  final Alignment alignment;

  @override
  Widget build(BuildContext context) => Image.asset(
    'assets/art/valley.png',
    fit: BoxFit.cover,
    alignment: alignment,
    excludeFromSemantics: true,
    color: Theme.of(context).brightness == Brightness.dark ? const Color(0x73000000) : null,
    colorBlendMode: BlendMode.srcATop,
  );
}

class SectionTitle extends StatelessWidget {
  const SectionTitle(this.title, {super.key, this.trailing});
  final String title;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(4, 24, 4, 10),
    child: Row(
      children: [
        Expanded(
          child: Semantics(
            header: true,
            child: Text(title, style: display(18, color: context.tones.ink)),
          ),
        ),
        ?trailing,
      ],
    ),
  );
}

class Pill extends StatelessWidget {
  const Pill(this.label, {super.key, required this.color, this.ink});
  final String label;
  final Color color;
  final Color? ink;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
    decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(99)),
    child: Text(label, style: text(15, weight: 600, color: ink ?? context.tones.ink)),
  );
}

class Meter extends StatelessWidget {
  const Meter({super.key, required this.value, required this.color, required this.track, this.height = 6});
  final double value;
  final Color color, track;
  final double height;

  @override
  Widget build(BuildContext context) => ExcludeSemantics(
    child: ClipRRect(
      borderRadius: BorderRadius.circular(99),
      child: LinearProgressIndicator(value: value.clamp(0, 1), minHeight: height, color: color, backgroundColor: track),
    ),
  );
}

/// Says what went wrong, next to what was being done.
class Problem extends StatelessWidget {
  const Problem(this.message, {super.key, this.action});
  final String message;
  final Widget? action;

  @override
  Widget build(BuildContext context) => Semantics(
    liveRegion: true,
    child: Container(
      width: double.infinity,
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: context.tones.badSoft, borderRadius: BorderRadius.circular(14)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(message, style: text(15, color: context.tones.ink)),
          ?action,
        ],
      ),
    ),
  );
}

/// A main button that shows it is working and cannot be pressed twice.
class BusyButton extends StatelessWidget {
  const BusyButton({super.key, required this.label, required this.busy, required this.onPressed});
  final String label;
  final bool busy;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) => SizedBox(
    width: double.infinity,
    child: FilledButton(
      onPressed: busy ? null : onPressed,
      child: busy
          ? Semantics(
              label: label,
              child: const SizedBox.square(dimension: 22, child: CircularProgressIndicator(strokeWidth: 2.5)),
            )
          : Text(label),
    ),
  );
}

/// Digits and one decimal point. A comma typed on a keyboard that has no point becomes one.
class AmountFormatter extends TextInputFormatter {
  AmountFormatter(this.money);
  final Money money;

  @override
  TextEditingValue formatEditUpdate(TextEditingValue oldValue, TextEditingValue newValue) {
    // Only a typed comma is a point. In pasted text it may group thousands.
    final typed = newValue.text.length - oldValue.text.length <= 1;
    final value = newValue.text.replaceAll(',', typed ? '.' : '');
    if (value.isEmpty) return newValue;
    if (value != '.' && money.parse(value) == null || value.contains('.') && money.minorDigits == 0) return oldValue;
    return newValue.copyWith(
      text: value,
      selection: TextSelection.collapsed(offset: newValue.selection.end.clamp(0, value.length)),
      composing: TextRange.empty,
    );
  }
}

class AmountField extends StatelessWidget {
  const AmountField({super.key, required this.money, required this.controller, this.label = 'Amount', this.autofocus = false, this.onChanged, this.focusNode});
  final Money money;
  final TextEditingController controller;
  final String label;
  final bool autofocus;
  final ValueChanged<String>? onChanged;
  final FocusNode? focusNode;

  @override
  Widget build(BuildContext context) => TextField(
    controller: controller,
    focusNode: focusNode,
    autofocus: autofocus,
    onChanged: onChanged,
    keyboardType: const TextInputType.numberWithOptions(decimal: true),
    inputFormatters: [AmountFormatter(money)],
    style: display(28, color: context.tones.ink),
    decoration: InputDecoration(
      labelText: label,
      prefixText: '${money.symbol} ',
      prefixStyle: display(28, color: context.tones.quiet),
    ),
  );
}

/// A bottom sheet that grows with its content and stays above the keyboard. With [scrolls] off, the child places itself.
Future<T?> showSheet<T>(BuildContext context, Widget child, {bool scrolls = true}) {
  final state = AppScope.read(context);
  return showModalBottomSheet<T>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (context) => AppScope(
      state: state,
      child: Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
        child: scrolls ? SingleChildScrollView(padding: EdgeInsets.fromLTRB(20, 0, 20, 20 + MediaQuery.paddingOf(context).bottom), child: child) : child,
      ),
    ),
  );
}

void say(ScaffoldMessengerState messenger, String message, {String? action, VoidCallback? onAction}) {
  messenger
    ..clearSnackBars()
    ..showSnackBar(
      SnackBar(
        content: Text(message),
        duration: Duration(
          seconds: action != null
              ? 7
              : message.length < 20
              ? 2
              : 4,
        ),
        persist: false,
        action: action == null ? null : SnackBarAction(label: action, onPressed: onAction!),
      ),
    );
}

/// Says what was saved and offers to take it back.
void sayWithUndo(ScaffoldMessengerState messenger, AppState state, String message, Object? changeId) {
  if (changeId is! int) return say(messenger, message);
  say(
    messenger,
    message,
    action: 'Undo',
    onAction: () async {
      try {
        await state.undo(changeId);
        say(messenger, 'Undone.');
      } on ApiException catch (error) {
        say(messenger, error.message);
      }
    },
  );
}

Future<bool> confirm(BuildContext context, {required String title, required String body, required String action, bool danger = false}) async =>
    await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        backgroundColor: context.tones.card,
        title: Text(title, style: display(20, color: context.tones.ink)),
        content: Text(body),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            style: danger ? TextButton.styleFrom(foregroundColor: context.tones.danger) : null,
            child: Text(action),
          ),
        ],
      ),
    ) ??
    false;

/// A picture for a category, from its name. Anything unknown gets a plain tag.
IconData iconFor(String name) {
  final words = name.toLowerCase();
  for (final (pattern, icon) in _icons) {
    if (words.contains(pattern)) return icon;
  }
  return Icons.sell_outlined;
}

final _icons = [
  (RegExp('rent|home|house|mortgage'), Icons.home_outlined),
  (RegExp('grocer|vegetable|market'), Icons.shopping_basket_outlined),
  (RegExp('eat|food|restaurant|dining|coffee'), Icons.restaurant_outlined),
  (RegExp('electric|power|energy'), Icons.bolt_outlined),
  (RegExp('internet|phone|mobile|wifi'), Icons.wifi_outlined),
  (RegExp('subscription|stream'), Icons.subscriptions_outlined),
  (RegExp('insurance'), Icons.shield_outlined),
  (RegExp('fuel|petrol|car'), Icons.local_gas_station_outlined),
  (RegExp('transport|commute|cab|taxi|metro|bus'), Icons.directions_bus_outlined),
  (RegExp('travel|vacation|trip|holiday|flight'), Icons.flight_outlined),
  (RegExp('health|medic|doctor|pharma'), Icons.medical_services_outlined),
  (RegExp('fitness|gym|sport'), Icons.fitness_center_outlined),
  (RegExp('emergency|saving|rainy'), Icons.umbrella_outlined),
  (RegExp('invest|sip|fund|stock'), Icons.trending_up_outlined),
  (RegExp('shop|cloth'), Icons.shopping_bag_outlined),
  (RegExp('gift|donat'), Icons.card_giftcard_outlined),
  (RegExp('school|educat|course|book'), Icons.school_outlined),
  (RegExp('salary|income|bonus'), Icons.payments_outlined),
  (RegExp('fun|movie|entertain|game'), Icons.local_activity_outlined),
  (RegExp('water'), Icons.water_drop_outlined),
  (RegExp('pet|dog|cat'), Icons.pets_outlined),
];

class RoundIcon extends StatelessWidget {
  const RoundIcon(this.icon, {super.key});
  final IconData icon;

  @override
  Widget build(BuildContext context) => Container(
    width: 40,
    height: 40,
    decoration: BoxDecoration(color: context.tones.accent, shape: BoxShape.circle),
    child: Icon(icon, size: 20, color: context.tones.primary),
  );
}
