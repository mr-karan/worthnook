import 'package:flutter/services.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:maplibre_gl/maplibre_gl.dart';
import 'package:material_ui/material_ui.dart';
import 'package:worthnook/core/api.dart';
import 'package:worthnook/core/app_state.dart';
import 'package:worthnook/core/brands.dart';
import 'package:worthnook/core/reminders.dart';
import 'package:worthnook/main.dart';

import 'tools.dart';

const receipts = String.fromEnvironment('RECEIPTS');

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('scan receipts and see where the money went', (tester) async {
    const reader = MethodChannel('worthnook/receipt');
    // The real reader on real pictures. Only the photo picker, which belongs to iOS, is left out.
    final words = {
      for (final name in ['paper', 'upi']) name: (await reader.invokeMethod<String>('read', '$receipts/$name.png'))!,
    };
    for (final MapEntry(:key, :value) in words.entries) {
      debugPrint('--- $key\n$value\n---');
    }
    var next = 'paper';
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(reader, (call) async => call.method == 'hasCamera' ? false : words[next]);

    final vault = await cleanPhone();
    final state = AppState(vault, notifications: Notifications())..brands = await Brands.load();
    final reply = await Api(Uri.parse(server)).post('auth/login', {'username': username, 'password': password});
    await tester.pumpWidget(WorthnookApp(state: state));
    await state.signIn(Uri.parse(server), reply);
    await tester.until(find.byKey(const Key('log')));

    await tester.touch(find.text('Activity'));
    await tester.touch(find.byKey(const Key('places')));
    await tester.until(find.byType(MapLibreMap));
    await tester.wait(4000);
    await tester.shot('01-map');
    await tester.touch(find.text('Truffles'));
    await tester.until(find.byTooltip('All places'));
    await tester.wait(3000);
    await tester.shot('02-truffles');
    await tester.pageBack();
    await tester.wait(500);
    await tester.pageBack();
    await tester.until(find.byKey(const Key('log')));

    await tester.touch(find.text('Overview'));
    await tester.touch(find.byKey(const Key('settings')));
    debugPrint('ALLOW location');
    await tester.wait(1500);
    await tester.touch(find.byKey(const Key('save-places')));
    await tester.wait(1500);
    await tester.shot('03-switch');
    expect(state.places, isTrue);
    await tester.pageBack();
    await tester.wait(500);

    await tester.touch(find.byKey(const Key('log')));
    await tester.touch(find.byKey(const Key('scan')));
    await tester.until(find.text('Third Wave Coffee'));
    await tester.until(find.text('599'));
    expect(find.text('Eating out').hitTestable(), findsOneWidget);
    await tester.shot('04-paper');
    await tester.touch(find.text('Save'));
    await tester.until(find.textContaining('Saved ₹599 at Third Wave Coffee.'));

    next = 'upi';
    await tester.wait(8000);
    await tester.touch(find.byKey(const Key('log')));
    await tester.touch(find.byKey(const Key('scan')));
    await tester.until(find.text('340'));
    expect(find.text('Truffles'), findsWidgets);
    await tester.shot('05-upi');
    await tester.touch(find.byKey(const Key('place')));
    await tester.wait(4000);
    await tester.shot('06-pick');
    await tester.touch(find.text('Use this place'));
    await tester.until(find.text('Save').hitTestable());
    await tester.touch(find.text('Save'));
    await tester.until(find.textContaining('Saved ₹340 at Truffles.'));
    final saved = state.ledger!.transactions.firstWhere((entry) => entry.payee == 'Truffles');
    expect(saved.place!.lat, closeTo(12.9334, 0.0005));
    expect(saved.place!.lng, closeTo(77.6144, 0.0005));

    // Provisional permission needs no answer from a person, so the test can go on.
    final phone = FlutterLocalNotificationsPlugin().resolvePlatformSpecificImplementation<IOSFlutterLocalNotificationsPlugin>()!;
    await phone.requestPermissions(alert: true, provisional: true);
    await tester.touch(find.text('Bills').last);
    await tester.until(find.text('Remind me before a bill is due'));
    await tester.shot('07-bills');
    await state.setReminds(true);
    await state.setEvening('20:30');
    final planned = await state.notifications!.pending();
    for (final reminder in planned) {
      debugPrint('REMINDER ${reminder.title} | ${reminder.body} | ${reminder.payload}');
    }
    expect(planned.length, inInclusiveRange(3, 40));
    await state.notifications!.sample();
    await tester.wait(1000);
    expect((await phone.getActiveNotifications()).map((shown) => shown.title), contains('Reminders are on'));
    state.notifications!.tapped.value = 'log';
    await tester.until(find.byKey(const Key('amount')));
    Navigator.of(tester.element(find.byKey(const Key('amount')))).pop();
    await tester.wait(500);
    await tester.touch(find.text('Overview'));
    await tester.touch(find.byKey(const Key('settings')));
    await tester.scrollUntilVisible(find.text('Evening check-in'), 200, scrollable: find.byType(Scrollable).hitTestable().first);
    await tester.shot('08-reminders');
    await state.signOut();
    expect(await state.notifications!.pending(), isEmpty);
  }, timeout: const Timeout(Duration(minutes: 4)));
}
