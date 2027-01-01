import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:worthnook/core/api.dart';

Api answering(http.StreamedResponse Function() reply) =>
    Api(Uri.parse('https://money.example'), token: 't', client: MockClient.streaming((_, _) async => reply()));

void main() {
  test('an answer arrives in pieces, even when one is split between packets', () async {
    final bytes = utf8.encode('data: {"type":"tool","name":"accounts"}\n\ndata: {"type":"delta","text":"₹340"}\n\ndata: {"type":"done"}\n\n');
    final api = answering(() => http.StreamedResponse(Stream.fromIterable([bytes.sublist(0, 70), bytes.sublist(70, 74), bytes.sublist(74)]), 200));
    final events = await api.ask([
      {'role': 'user', 'content': 'How much?'},
    ]).toList();
    expect(events.map((event) => event['type']), ['tool', 'delta', 'done']);
    expect(events[1]['text'], '₹340');
  });

  test('a refusal is said in the server’s words', () async {
    final api = answering(() => http.StreamedResponse(Stream.value(utf8.encode('{"error":"AI is not configured on this server","code":"unavailable"}')), 503));
    await expectLater(api.ask(const []).toList(), throwsA(isA<ApiException>().having((error) => error.message, 'message', contains('not configured'))));
  });
}
