import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';

/// Everything the app keeps on the phone. It is encrypted by the iOS Keychain or the Android Keystore and never backed up.
abstract class Vault {
  Future<Json?> read(String key);
  Future<void> write(String key, Json value);
  Future<void> delete(String key);
}

class PhoneVault implements Vault {
  static const _storage = FlutterSecureStorage(iOptions: IOSOptions(accessibility: KeychainAccessibility.first_unlock_this_device));
  static const _installed = 'installed';

  Future<void>? _ready;

  /// The iOS Keychain outlives the app. A reinstalled app starts signed out instead of finding an old login.
  Future<void> _prepare() => _ready ??= () async {
    final preferences = await SharedPreferences.getInstance();
    if (preferences.getBool(_installed) ?? false) return;
    await _storage.deleteAll();
    await preferences.setBool(_installed, true);
  }();

  @override
  Future<Json?> read(String key) async {
    await _prepare();
    final value = await _storage.read(key: key);
    return value == null ? null : jsonDecode(value) as Json;
  }

  @override
  Future<void> write(String key, Json value) async {
    await _prepare();
    await _storage.write(key: key, value: jsonEncode(value));
  }

  @override
  Future<void> delete(String key) async {
    await _prepare();
    await _storage.delete(key: key);
  }
}
