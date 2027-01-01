import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:worthnook/core/app_state.dart';
import 'package:worthnook/main.dart';

import 'tools.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('sign in, log, plan and pay', (tester) async {
    final vault = await cleanPhone();
    final state = AppState(vault);
    await tester.pumpWidget(WorthnookApp(state: state..start()));
    await tester.until(find.text('Connect to my server'));
    await tester.shot('01-welcome');
    await tester.touch(find.text('Connect to my server'));
    await tester.enterText(find.byType(TextField), server);
    await tester.shot('02-connect');
    await tester.touch(find.text('Continue'));
    await tester.until(find.text('Password'));
    await tester.enterText(find.byType(TextField).first, username);
    await tester.enterText(find.byType(TextField).last, password);
    await tester.shot('03-login');
    await tester.touch(find.widgetWithText(FilledButton, 'Log in'));
    await tester.until(find.byKey(const Key('log')));
    await tester.shot('04-overview');

    final before = state.ledger!.rowById.values.firstWhere((row) => row.name == 'Eating out').available;
    await tester.touch(find.byKey(const Key('log')));
    await tester.enterText(find.byKey(const Key('amount')), '340');
    await tester.enterText(find.byKey(const Key('payee')), 'Swiggy');
    await tester.until(find.text('Eating out').hitTestable());
    await tester.shot('05-log');
    await tester.touch(find.text('Save'));
    await tester.until(find.textContaining('Saved ₹340 at Swiggy. Eating out has'));
    expect(state.ledger!.rowById.values.firstWhere((row) => row.name == 'Eating out').available, before - 34000);
    await tester.shot('06-saved');
    await tester.touch(find.text('Undo'));
    await tester.until(find.text('Undone.'));
    expect(state.ledger!.rowById.values.firstWhere((row) => row.name == 'Eating out').available, before);

    await tester.touch(find.text('Plan'));
    await tester.shot('07-plan');
    await tester.scrollUntilVisible(find.text('Eating out').hitTestable(), 200, scrollable: find.byType(Scrollable).hitTestable().first);
    await tester.touch(find.text('Eating out').hitTestable());
    await tester.until(find.text('What if I spend…'));
    await tester.touch(find.text('What if I spend…'));
    await tester.enterText(find.byType(TextField).last, '9000');
    await tester.until(find.textContaining('Yes, if you move'));
    await tester.touch(find.text('Take it from'));
    await tester.touch(find.text('Vacation').last);
    await tester.until(find.textContaining('reaches its goal'));
    await tester.shot('08-what-if');
    await tester.touch(find.text('Set the money aside'));
    await tester.until(find.textContaining('Log it once you buy it.'));
    await tester.touch(find.text('Undo'));
    await tester.until(find.text('Undone.'));

    await tester.touch(find.text('Activity'));
    await tester.until(find.text('Search payees and notes'));
    await tester.shot('09-activity');

    await tester.touch(find.text('Bills').last);
    await tester.until(find.textContaining('Left to pay'));
    await tester.shot('10-bills');
    final unpaid = state.ledger!.bills.unpaid;
    await tester.touch(find.text('ACT Fibernet').hitTestable());
    await tester.until(find.text('Mark as paid'));
    await tester.shot('11-pay');
    await tester.touch(find.text('Mark as paid'));
    await tester.until(find.text('ACT Fibernet is paid.'));
    expect(state.ledger!.bills.unpaid, lessThan(unpaid));
    await tester.touch(find.text('Undo'));
    await tester.until(find.text('Undone.'));
    expect(state.ledger!.bills.unpaid, unpaid);

    await state.setLook('dark');
    await tester.touch(find.text('Overview'));
    await tester.shot('12-dark');
    await tester.touch(find.byKey(const Key('settings')));
    await tester.shot('13-settings');
    await tester.scrollUntilVisible(find.byKey(const Key('logout')), 200, scrollable: find.byType(Scrollable).hitTestable().first);
    await tester.touch(find.byKey(const Key('logout')));
    await tester.until(find.text('Connect to my server'));
    expect(await vault.read('login'), isNull);
    expect(await vault.read('copy'), isNull);
  }, timeout: const Timeout(Duration(minutes: 4)));

  testWidgets('set up an empty server', (tester) async {
    final vault = await cleanPhone();
    final state = AppState(vault);
    await tester.pumpWidget(WorthnookApp(state: state..start()));
    await tester.until(find.text('Connect to my server'));
    await tester.touch(find.text('Connect to my server'));
    await tester.enterText(find.byType(TextField), fresh);
    await tester.touch(find.text('Continue'));
    await tester.until(find.text('You’re the first one here'));
    await tester.enterText(find.byType(TextField).at(0), 'Asha');
    await tester.enterText(find.byType(TextField).at(1), 'asha');
    await tester.enterText(find.byType(TextField).at(2), 'a long password');
    await tester.shot('20-setup');
    await tester.touch(find.text('Create my login'));
    await tester.until(find.text('Save your recovery codes'));
    await tester.shot('21-codes');
    await tester.touch(find.text('I saved these codes'));
    await tester.touch(find.text('Continue'));
    await tester.until(find.text('What do you have right now?'));
    await tester.enterText(find.byType(TextField).last, '50000');
    await tester.shot('22-balance');
    await tester.touch(find.text('Continue'));
    await tester.until(find.text('What do you spend on?'));
    await tester.shot('23-categories');
    await tester.touch(find.text('Continue'));
    await tester.until(find.text('Left to give a job'));
    await tester.enterText(find.widgetWithText(TextField, 'Rent'), '20000');
    await tester.enterText(find.widgetWithText(TextField, 'Groceries'), '8000');
    await tester.shot('24-amounts');
    await tester.touch(find.text('Start my budget'));
    await tester.until(find.byKey(const Key('log')));
    await tester.shot('25-first-overview');
    expect(state.ledger!.readyToAssign, 2200000);
    expect(state.ledger!.rowById.values.firstWhere((row) => row.name == 'Rent').available, 2000000);
    expect(state.ledger!.income.single.$2, 'Salary');
    await state.signOut();
  }, timeout: const Timeout(Duration(minutes: 3)));
}
