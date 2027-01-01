import 'dart:async';

import 'package:flutter/services.dart';
import 'package:geocoding/geocoding.dart';
import 'package:geolocator/geolocator.dart';

import 'api.dart';
import 'app_state.dart';

/// Where money was spent, as the server keeps it.
extension type Place(Json json) implements Object {
  double get lat => (json['lat'] as num).toDouble();
  double get lng => (json['lng'] as num).toDouble();
  String get label => json['name'] as String? ?? 'On the map';
}

/// The server keeps five decimals, about a metre.
double _rounded(double degrees) => (degrees * 1e5).round() / 1e5;

Future<Place> placeAt(double lat, double lng) async {
  String? name;
  try {
    final found = await Geocoding().placemarkFromCoordinates(lat, lng).timeout(const Duration(seconds: 5));
    for (final mark in found.take(1)) {
      // An area's own name can say little without its city, such as Block 5.
      final parts = [mark.subLocality, mark.locality, mark.administrativeArea].whereType<String>().where((part) => part.isNotEmpty);
      if (parts.isNotEmpty) name = parts.toSet().take(2).join(', ');
    }
  } on Exception {
    // A place without a name still shows on the map.
  }
  return Place({'lat': _rounded(lat), 'lng': _rounded(lng), 'name': name});
}

const _allowed = {LocationPermission.whileInUse, LocationPermission.always};

/// Where the phone is now. Null if it does not know or may not say. It never asks for permission.
Future<Place?> findPlace() async {
  try {
    if (!_allowed.contains(await Geolocator.checkPermission())) return null;
    final at = await Geolocator.getCurrentPosition(
      locationSettings: const LocationSettings(accuracy: LocationAccuracy.high, timeLimit: Duration(seconds: 10)),
    );
    return await placeAt(at.latitude, at.longitude);
  } on TimeoutException {
    return null;
  } on LocationServiceDisabledException {
    return null;
  } on PlatformException {
    return null;
  }
}

/// Turns on **Save where I spend**, or throws the reason it cannot.
Future<void> startSavingPlaces(AppState state) async {
  final today = state.ledger!.today;
  // An older server would refuse every expense that has a place.
  await state.api.get('reports/places', {'startDate': today, 'endDate': today});
  if (!await Geolocator.isLocationServiceEnabled()) throw const ApiException('Turn on location in your phone’s Settings first.');
  var permission = await Geolocator.checkPermission();
  if (permission == LocationPermission.denied) permission = await Geolocator.requestPermission();
  if (!_allowed.contains(permission)) throw const ApiException('Worthnook may not use your location. Allow it in your phone’s Settings.');
  await state.setPlaces(true);
}
