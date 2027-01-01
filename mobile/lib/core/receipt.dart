import 'dart:io';

import 'package:flutter/services.dart';

import 'api.dart';

/// Reads the text of a receipt on the phone itself. See ios/Runner/ReceiptText.swift.
abstract final class Receipt {
  static const _phone = MethodChannel('worthnook/receipt');

  /// What the server accepts.
  static const _most = 12000;

  /// Only the iPhone app has a reader so far.
  static bool get canRead => Platform.isIOS;

  static Future<bool> hasCamera() async => await _phone.invokeMethod<bool>('hasCamera') ?? false;

  /// Null when they closed the camera or the photos without choosing one.
  static Future<String?> scan() => _text('scan');
  static Future<String?> choose() => _text('choose');

  static Future<String?> _text(String how) async {
    final String? text;
    try {
      text = await _phone.invokeMethod<String>(how);
    } on PlatformException catch (error) {
      throw ApiException(
        error.code == 'no_camera' ? 'Worthnook can’t use the camera. Allow it in your phone’s Settings.' : 'That photo could not be read. Try another one.',
      );
    }
    if (text == null) return null;
    if (text.trim().isEmpty) throw const ApiException('There is no text in that photo. Try again, closer and in better light.');
    // The shop is at the top and the total near the end, so a long receipt loses its middle.
    return text.length <= _most ? text : '${text.substring(0, 2000)}\n${text.substring(text.length - _most + 2001)}';
  }
}
