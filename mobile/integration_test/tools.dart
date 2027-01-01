import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:worthnook/core/vault.dart';

/// Where the app runs against, given by tool/phone.ts.
const server = String.fromEnvironment('SERVER'),
    fresh = String.fromEnvironment('FRESH'),
    username = String.fromEnvironment('USERNAME'),
    password = String.fromEnvironment('PASSWORD');

/// A phone that has never opened the app.
Future<PhoneVault> cleanPhone() async {
  final vault = PhoneVault();
  for (final key in ['login', 'copy', 'settings']) {
    await vault.delete(key);
  }
  return vault;
}

extension Hands on WidgetTester {
  Future<void> wait(int milliseconds) async {
    for (var passed = 0; passed < milliseconds; passed += 100) {
      await pump(const Duration(milliseconds: 100));
    }
  }

  Future<void> until(Finder finder) async {
    for (var i = 0; i < 100; i++) {
      await pump(const Duration(milliseconds: 100));
      if (finder.evaluate().isNotEmpty) return pump(const Duration(milliseconds: 400));
    }
    fail('Waited for $finder');
  }

  /// tool/phone.ts takes a picture when it reads this line.
  Future<void> shot(String name) async {
    await wait(600);
    debugPrint('SHOT $name');
    await wait(1600);
  }

  Future<void> touch(Finder finder) async {
    await ensureVisible(finder.first);
    await pump(const Duration(milliseconds: 300));
    await tap(finder.first);
    await pump(const Duration(milliseconds: 500));
  }

  /// Starts a recording, runs [scene], and stops it. The recorder needs a moment at each end.
  Future<void> film(String name, Future<void> Function() scene) async {
    debugPrint('FILM $name');
    await wait(2500);
    await scene();
    debugPrint('CUT');
    await wait(1500);
  }

  /// Types as a person does, one letter at a time.
  Future<void> type(Finder field, String words, {int pace = 130}) async {
    for (var i = 1; i <= words.length; i++) {
      await enterText(field, words.substring(0, i));
      await wait(pace);
    }
  }
}
