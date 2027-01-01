import 'dart:convert';

import 'package:flutter/services.dart';

import 'api.dart';

/// The businesses in brands.json, which the web app and the server read too. Their matching is `brands.ts`: keep the two
/// alike, and check both with cross_runtime_vectors/brands.json.
class Brands {
  Brands(String json) {
    final all = [for (final row in jsonDecode(json) as List) row as Json];
    List<String> names(Json brand, String key) => [...?(brand[key] as List?)?.cast<String>()];
    for (final brand in all) {
      _payees.add(_Entry(brandWords(brand['name'] as String), brand, alone: brand['alone'] == true));
      _payees.addAll([for (final name in names(brand, 'names')) _Entry(brandWords(name), brand)]);
      final called = names(brand, 'accounts');
      if (called.isNotEmpty) {
        _accounts.addAll([
          for (final name in [brand['name'] as String, ...names(brand, 'names'), ...called]) _Entry(brandWords(name), brand),
        ]);
      }
    }
    // "State Bank of India" is not "Bank of India", so the longest name wins.
    for (final list in [_payees, _accounts]) {
      list.sort((a, b) => b.words.length - a.words.length);
    }
  }

  static Future<Brands> load() async => Brands(await rootBundle.loadString('assets/brands.json'));

  final _payees = <_Entry>[], _accounts = <_Entry>[];
  final _seen = <(bool, String), Json?>{};

  Json? _find(List<_Entry> entries, String text) {
    final words = brandWords(text);
    if (words.isEmpty) return null;
    for (final entry in entries) {
      if (entry.alone ? entry.words == words : ' $words '.contains(' ${entry.words} ')) return entry.brand;
    }
    return null;
  }

  String? payee(String name) => _find(_payees, name)?['id'] as String?;
  String? account(String name) => _find(_accounts, name)?['id'] as String?;

  /// The logo file of a name, or null. Lists ask for the same few names each time they scroll.
  String? logo(String name, {bool isAccount = false}) {
    final brand = _seen.putIfAbsent((isAccount, name), () => _find(isAccount ? _accounts : _payees, name));
    return brand?['logo'] == true ? 'assets/brands/${brand!['id']}.webp' : null;
  }
}

class _Entry {
  _Entry(this.words, this.brand, {this.alone = false});
  final String words;
  final Json brand;
  final bool alone;
}

const _accents = {
  'a': 'àáâãäå', 'c': 'ç', 'e': 'èéêë', 'i': 'ìíîï', 'n': 'ñ', 'o': 'òóôõö', 'u': 'ùúûü', 'y': 'ýÿ', //
};
final _plain = {
  for (final MapEntry(key: plain, value: accented) in _accents.entries)
    for (final letter in accented.split('')) letter: plain,
};
final _apostrophes = RegExp('[\u0300-\u036f\'’`]');
final _separators = RegExp(r'[^\p{L}\p{N}]+', unicode: true);

/// Lower case without accents, apostrophes or signs, so "McDonald's" and "MCDONALDS" are alike.
String brandWords(String text) =>
    text.toLowerCase().replaceAll(_apostrophes, '').split('').map((letter) => _plain[letter] ?? letter).join().replaceAll(_separators, ' ').trim();
