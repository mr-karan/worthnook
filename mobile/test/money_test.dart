import 'package:flutter_test/flutter_test.dart';
import 'package:worthnook/core/money.dart';
import 'package:worthnook/core/server_address.dart';

void main() {
  test('amounts use the currency’s grouping and hide .00', () {
    final rupees = Money('INR', 2), yen = Money('JPY', 0), dinars = Money('KWD', 3);
    expect(rupees.format(12345600), '₹1,23,456');
    expect(rupees.format(-124350), '-₹1,243.50');
    expect(rupees.format(5), '₹0.05');
    expect(rupees.format(100, exact: true), '₹1.00');
    expect(yen.format(1500), '¥1,500');
    expect(dinars.format(1500), endsWith('1.500'));
  });

  test('typed amounts become minor units exactly', () {
    final rupees = Money('INR', 2);
    expect(rupees.parse('340'), 34000);
    expect(rupees.parse('0.1'), 10);
    expect(rupees.parse('.5'), 50);
    expect(rupees.parse('1.'), 100);
    expect(rupees.parse('999999999999.99'), 99999999999999);
    for (final bad in ['', '.', '-5', '1.234', '1,000', 'abc', '1e5']) {
      expect(rupees.parse(bad), isNull, reason: bad);
    }
    expect(Money('JPY', 0).parse('1.5'), isNull);
    for (final cents in [0, 5, 50, 34000, 124350]) {
      expect(rupees.parse(rupees.input(cents)), cents);
    }
  });

  test('server addresses are tidied, and plain HTTP stays at home', () {
    String tried(String typed) => addressesToTry(typed).join(' ');
    expect(tried('budget.example.com'), 'https://budget.example.com');
    expect(tried(' https://budget.example.com/app/login?x=1 '), 'https://budget.example.com');
    expect(tried('192.168.1.5:8787'), 'https://192.168.1.5:8787 http://192.168.1.5:8787');
    expect(tried('http://pi.local:8787/app/'), 'http://pi.local:8787');
    expect(tried('100.100.1.2:8787'), contains('http://100.100.1.2:8787'));
    for (final bad in ['', 'http://budget.example.com', 'ftp://x.com', 'https://me:secret@x.com', 'http://8.8.8.8', 'http://172.32.0.1']) {
      expect(() => addressesToTry(bad), throwsFormatException, reason: bad);
    }
  });
}
