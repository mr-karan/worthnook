import 'package:intl/intl.dart';

/// Integer minor units in, text out. No amount is ever held as a double.
class Money {
  Money(this.code, this.minorDigits)
    : _whole = NumberFormat.decimalPattern(code == 'INR' ? 'en_IN' : 'en'),
      symbol = NumberFormat.simpleCurrency(locale: 'en', name: code).currencySymbol;

  final String code;
  final int minorDigits;
  final String symbol;
  final NumberFormat _whole;

  int get scale {
    var value = 1;
    for (var i = 0; i < minorDigits; i++) {
      value *= 10;
    }
    return value;
  }

  /// The digits before and after the decimal point. The second part is empty for a whole amount.
  (String, String) parts(int cents, {bool exact = false}) {
    final units = cents.abs() ~/ scale;
    final rest = cents.abs() % scale;
    final sign = cents < 0 ? '-' : '';
    final fraction = minorDigits == 0 || (rest == 0 && !exact) ? '' : '.${rest.toString().padLeft(minorDigits, '0')}';
    return ('$sign$symbol${_whole.format(units)}', fraction);
  }

  String format(int cents, {bool exact = false}) {
    final (whole, fraction) = parts(cents, exact: exact);
    return '$whole$fraction';
  }

  /// Reads what the keypad or an amount field holds: digits and at most one point. Null if it is not an amount.
  int? parse(String text) {
    final match = RegExp(r'^(\d{0,12})(?:\.(\d*))?$').firstMatch(text.trim());
    if (match == null) return null;
    final whole = match.group(1)!, fraction = match.group(2) ?? '';
    if (whole.isEmpty && fraction.isEmpty || fraction.length > minorDigits) return null;
    return (int.tryParse(whole) ?? 0) * scale + (int.tryParse(fraction.padRight(minorDigits, '0')) ?? 0);
  }

  /// An amount as an input shows it, so editing starts from what is saved.
  String input(int cents) {
    final rest = cents.abs() % scale;
    return '${cents.abs() ~/ scale}${rest == 0 ? '' : '.${rest.toString().padLeft(minorDigits, '0')}'}';
  }
}
