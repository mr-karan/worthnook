import 'package:intl/intl.dart';

/// Ledger dates are YYYY-MM-DD text. The server says which day it is; the phone's clock is never asked.
DateTime parseDay(String day) => DateTime.utc(int.parse(day.substring(0, 4)), int.parse(day.substring(5, 7)), int.parse(day.substring(8, 10)));

String formatDay(DateTime day) => DateFormat('yyyy-MM-dd').format(day);

String humanDay(String day, String today) {
  final date = parseDay(day), now = parseDay(today);
  return switch (date.difference(now).inDays) {
    0 => 'Today',
    -1 => 'Yesterday',
    1 => 'Tomorrow',
    _ => DateFormat(date.year == now.year ? 'EEE d MMM' : 'd MMM y').format(date),
  };
}

String shortDay(String day) => DateFormat('d MMM').format(parseDay(day));

/// The month [count] months after [month], or before it when negative.
String shiftMonth(String month, int count) =>
    DateFormat('yyyy-MM').format(DateTime.utc(int.parse(month.substring(0, 4)), int.parse(month.substring(5, 7)) + count));

String monthName(String month) => DateFormat('MMMM y').format(parseDay('$month-01'));
