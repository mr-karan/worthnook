import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:http/http.dart' as http;

typedef Json = Map<String, dynamic>;

class ApiException implements Exception {
  const ApiException(this.message, {this.status = 0, this.code = ''});

  final String message;

  /// 0 when the server gave no answer.
  final int status;
  final String code;

  bool get unreachable => status == 0 || status >= 502 && code.isEmpty;

  @override
  String toString() => message;
}

final _random = Random.secure();

/// A random UUID. Sending the same one again saves once.
String newId() {
  final bytes = List.generate(16, (_) => _random.nextInt(256));
  bytes[6] = bytes[6] & 0x0f | 0x40;
  bytes[8] = bytes[8] & 0x3f | 0x80;
  final hex = bytes.map((byte) => byte.toRadixString(16).padLeft(2, '0')).join();
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
}

class Api {
  Api(this.server, {this.token, http.Client? client}) : _client = client ?? http.Client();

  final Uri server;
  final String? token;
  final http.Client _client;

  static const _patience = Duration(seconds: 15);

  Future<Json> get(String path, [Map<String, String>? query]) => _send('GET', path, query: query);
  Future<Json> post(String path, Json body, {Duration patience = _patience}) => _send('POST', path, body: body, patience: patience);
  Future<Json> patch(String path, Json body) => _send('PATCH', path, body: body);
  Future<Json> put(String path, Json body) => _send('PUT', path, body: body);
  Future<Json> delete(String path, [Map<String, String>? query]) => _send('DELETE', path, query: query);

  http.Request _request(String method, String path, Map<String, String>? query) {
    final request = http.Request(method, server.replace(path: '/api/v1/$path', queryParameters: query));
    // A redirect could carry the token to another host.
    request.followRedirects = false;
    request.headers['user-agent'] = 'Worthnook ${Platform.isIOS ? 'iPhone' : 'Android'} app';
    if (token != null) request.headers['authorization'] = 'Bearer $token';
    return request;
  }

  Future<Json> _send(String method, String path, {Map<String, String>? query, Json? body, Duration patience = _patience}) async {
    final request = _request(method, path, query);
    if (body != null) {
      request.headers['content-type'] = 'application/json';
      request.body = jsonEncode(body);
    }
    return _read(await _reach(() async => http.Response.fromStream(await _client.send(request).timeout(patience)).timeout(_patience)));
  }

  static Future<T> _reach<T>(Future<T> Function() ask) async {
    try {
      return await ask();
    } on TimeoutException {
      throw const ApiException('The server took too long to answer.');
    } on HandshakeException {
      throw const ApiException('This server’s certificate is not trusted by your phone.');
    } on SocketException {
      throw const ApiException('Could not reach your server.');
    } on http.ClientException {
      throw const ApiException('Could not reach your server.');
    }
  }

  static Json _read(http.Response response) {
    Object? decoded;
    try {
      decoded = jsonDecode(utf8.decode(response.bodyBytes));
    } on FormatException {
      decoded = null;
    }
    if (response.statusCode >= 200 && response.statusCode < 300 && decoded != null) {
      return decoded is Json ? decoded : {'items': decoded};
    }
    if (decoded is Json && decoded['error'] is String) {
      if (response.statusCode == 404 && (decoded['error'] as String).startsWith('No route for ')) {
        throw const ApiException('Your server is older than this app. Update it to use this.', status: 404, code: 'old_server');
      }
      throw ApiException(decoded['error'] as String, status: response.statusCode, code: decoded['code'] as String? ?? '');
    }
    throw ApiException('This address answered, but not as a Worthnook server.', status: response.statusCode);
  }

  /// The assistant's answer, as it is written. Each event is a `tool`, a `delta` with more text, `done` or an `error`.
  Stream<Json> ask(List<Json> messages) async* {
    final request = _request('POST', 'ai/ask', null)
      ..headers['content-type'] = 'application/json'
      ..body = jsonEncode({'messages': messages});
    final response = await _reach(() => _client.send(request).timeout(const Duration(seconds: 30)));
    if (response.statusCode != 200) {
      _read(await http.Response.fromStream(response));
      return;
    }
    final lines = StreamIterator(response.stream.transform(utf8.decoder).transform(const LineSplitter()));
    try {
      while (await _reach(() => lines.moveNext().timeout(const Duration(seconds: 90)))) {
        if (lines.current.startsWith('data: ')) yield jsonDecode(lines.current.substring(6)) as Json;
      }
    } finally {
      await lines.cancel();
    }
  }

  /// One event each time somebody in the household saves a change.
  Stream<void> changes() async* {
    final response = await _client.send(_request('GET', 'events', null));
    if (response.statusCode != 200) return;
    await for (final line in response.stream.transform(utf8.decoder).transform(const LineSplitter())) {
      if (line == 'event: ledger') yield null;
    }
  }

  void close() => _client.close();
}
