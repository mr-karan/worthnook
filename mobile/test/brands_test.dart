import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:worthnook/core/brands.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final shared = jsonDecode(File('../cross_runtime_vectors/brands.json').readAsStringSync()) as Map<String, dynamic>;

  test('names get the same logo as in the web app', () async {
    final brands = await Brands.load();
    for (final [name, id] in shared['payees'] as List) {
      expect(brands.payee(name as String), id, reason: name);
    }
    for (final [name, id] in shared['accounts'] as List) {
      expect(brands.account(name as String), id, reason: name);
    }
  });

  test('every logo is in the app', () async {
    final brands = await Brands.load();
    for (final row in jsonDecode(await rootBundle.loadString('assets/brands.json')) as List) {
      if (row['logo'] != true) continue;
      final file = brands.logo(row['name'] as String)!;
      expect((await rootBundle.load(file)).lengthInBytes, greaterThan(100), reason: file);
    }
  });
}
