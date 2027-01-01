import 'package:flutter_test/flutter_test.dart';
import 'package:worthnook/core/reminders.dart';

void main() {
  final rent = {'id': 'bill:1:day', 'date': '2027-01-03', 'time': '09:00', 'title': 'Rent is due today', 'text': '₹32,000.', 'page': 'bills'};

  test('the evening check-in skips a day that already has an entry, and gives up after a week', () {
    List<String> evenings(bool logged) => [
      for (final reminder in planReminders(evening: '20:30', today: '2026-12-30', loggedToday: logged, waiting: 0, private: false)) reminder.day,
    ];
    expect(evenings(false), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-05']);
    expect(evenings(true), ['2026-12-31', '2027-01-01', '2027-01-05']);
  });

  test('a locked app keeps amounts out of a reminder', () {
    List<Reminder> plan(bool private) => planReminders(server: [rent], today: '2027-01-01', loggedToday: true, waiting: 0, private: private);
    expect(plan(false), [const Reminder('2027-01-03', '09:00', 'Rent is due today', '₹32,000.', 'bills')]);
    expect(plan(true).single.text, isNull);
  });

  test('an expense that was never sent is mentioned the next morning, in order with the rest', () {
    final plan = planReminders(server: [rent], evening: '21:00', today: '2027-01-02', loggedToday: false, waiting: 2, private: false);
    expect(
      [for (final reminder in plan.take(4)) '${reminder.day} ${reminder.time} ${reminder.title}'],
      [
        '2027-01-02 21:00 Did you spend anything today?',
        '2027-01-03 09:00 Rent is due today',
        '2027-01-03 09:30 2 expenses are still only on this phone',
        '2027-01-03 21:00 Did you spend anything today?',
      ],
    );
  });

  test('nothing is planned when both are off', () {
    expect(planReminders(today: '2027-01-02', loggedToday: false, waiting: 0, private: false), isEmpty);
  });
}
