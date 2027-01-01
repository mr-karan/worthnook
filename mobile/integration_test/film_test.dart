import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:worthnook/core/app_state.dart';
import 'package:worthnook/core/brands.dart';
import 'package:worthnook/main.dart';

import 'tools.dart';

/// Plays the app slowly enough to watch. tool/phone.ts records each scene.
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized()
    ..framePolicy = LiveTestWidgetsFlutterBindingFramePolicy.fullyLive
    ..shouldPropagateDevicePointerEvents = true;

  testWidgets('everyday scenes', (tester) async {
    final vault = await cleanPhone();
    final state = AppState(vault)..brands = await Brands.load();
    await state.start();
    await tester.pumpWidget(Touches(child: WorthnookApp(state: state)));
    await tester.shot('welcome');

    final api = state.connect(Uri.parse(server));
    await state.signIn(Uri.parse(server), await api.post('auth/login', {'username': username, 'password': password}));
    await tester.until(find.byKey(const Key('log')));
    await tester.shot('overview');

    await tester.film('log', () async {
      await tester.finger(find.byKey(const Key('log')));
      await tester.wait(700);
      await tester.type(find.byKey(const Key('amount')), '340', pace: 180);
      await tester.wait(300);
      await tester.finger(find.byKey(const Key('payee')));
      await tester.wait(400);
      await tester.type(find.byKey(const Key('payee')), 'Swiggy');
      await tester.until(find.text('Eating out').hitTestable());
      await tester.shot('log');
      await tester.finger(find.text('Save'));
      await tester.until(find.textContaining('Saved ₹340 at Swiggy.'));
      await tester.wait(2600);
    });

    await tester.finger(find.text('Plan'));
    await tester.wait(5000);
    await tester.shot('plan');
    await tester.film('what-if', () async {
      await tester.finger(find.text('Plan'));
      final list = tester.state<ScrollableState>(find.byType(Scrollable).hitTestable().first).position;
      unawaited(list.animateTo(400, duration: const Duration(milliseconds: 900), curve: Curves.easeInOutCubic));
      await tester.wait(1500);
      await tester.finger(find.text('Eating out').hitTestable());
      await tester.wait(900);
      await tester.finger(find.text('What if I spend…'));
      await tester.wait(500);
      await tester.type(find.byType(TextField).last, '9000', pace: 180);
      await tester.until(find.textContaining('Yes, if you move'));
      await tester.wait(700);
      await tester.finger(find.text('Take it from'));
      await tester.wait(700);
      await tester.finger(find.text('Vacation').last);
      await tester.until(find.textContaining('reaches its goal'));
      await tester.wait(3000);
    });
    await tester.shot('what-if');
    Navigator.of(tester.element(find.text('Take it from'))).pop();
    await tester.wait(900);

    await tester.finger(find.text('Activity'));
    await tester.shot('activity');

    await tester.finger(find.text('Bills').last);
    await tester.until(find.textContaining('Left to pay'));
    await tester.shot('bills');
    await tester.film('bills', () async {
      await tester.finger(find.text('Bescom').hitTestable());
      await tester.wait(900);
      await tester.finger(find.text('Mark as paid'));
      await tester.until(find.text('Bescom is paid.'));
      await tester.wait(2400);
    });
    await state.signOut();
  }, timeout: const Timeout(Duration(minutes: 5)));

  testWidgets('a new household', (tester) async {
    final vault = await cleanPhone();
    final state = AppState(vault)..brands = await Brands.load();
    await state.start();
    await tester.pumpWidget(Touches(child: WorthnookApp(state: state)));
    await tester.wait(800);
    final api = state.connect(Uri.parse(fresh));
    await state.signIn(Uri.parse(fresh), await api.post('auth/setup', {'username': 'asha', 'password': 'a long password', 'name': 'Asha'}));
    await tester.until(find.text('What do you have right now?'));
    await tester.film('first-budget', () async {
      await tester.type(find.byType(TextField).last, '50000');
      await tester.wait(700);
      await tester.finger(find.text('Continue'));
      await tester.wait(900);
      await tester.finger(find.text('Vacation'));
      await tester.wait(500);
      await tester.finger(find.text('Continue'));
      await tester.wait(900);
      for (final (name, amount) in [('Rent', '20000'), ('Groceries', '8000'), ('Eating out', '4000')]) {
        final field = find.widgetWithText(TextField, name);
        await tester.finger(field);
        await tester.type(field, amount, pace: 90);
      }
      await tester.wait(700);
      await tester.finger(find.text('Start my budget'));
      await tester.until(find.byKey(const Key('log')));
      await tester.wait(2200);
    });
    await state.signOut();
  }, timeout: const Timeout(Duration(minutes: 3)));
}

extension on WidgetTester {
  /// Taps as a real finger would. Flutter draws a crosshair over the taps that [tap] sends.
  Future<void> finger(Finder finder) async {
    if (finder.hitTestable().evaluate().isEmpty) await ensureVisible(finder.first);
    await wait(300);
    final touch = TestPointer(nextPointer);
    binding.handlePointerEventForSource(touch.down(getCenter(finder.first)));
    await wait(100);
    binding.handlePointerEventForSource(touch.up());
    await wait(500);
  }
}

/// Shows where a finger lands.
class Touches extends StatefulWidget {
  const Touches({super.key, required this.child});
  final Widget child;

  @override
  State<Touches> createState() => _TouchesState();
}

class _TouchesState extends State<Touches> with SingleTickerProviderStateMixin {
  late final _fade = AnimationController(vsync: this, duration: const Duration(milliseconds: 520));
  Offset _at = Offset.zero;

  @override
  void dispose() {
    _fade.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Directionality(
    textDirection: TextDirection.ltr,
    child: Listener(
      behavior: HitTestBehavior.translucent,
      onPointerDown: (event) {
        _at = event.position;
        _fade.forward(from: 0);
      },
      child: Stack(
        children: [
          widget.child,
          IgnorePointer(
            child: AnimatedBuilder(
              animation: _fade,
              builder: (context, _) =>
                  _fade.value == 0 || _fade.isCompleted ? const SizedBox.expand() : CustomPaint(size: Size.infinite, painter: _Touch(_at, _fade.value)),
            ),
          ),
        ],
      ),
    ),
  );
}

class _Touch extends CustomPainter {
  const _Touch(this.at, this.progress);
  final Offset at;
  final double progress;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()..color = const Color(0xFF0CA991).withValues(alpha: 0.5 * (1 - progress));
    canvas.drawCircle(at, 14 + 16 * Curves.easeOut.transform(progress), paint);
  }

  @override
  bool shouldRepaint(_Touch old) => old.at != at || old.progress != progress;
}
