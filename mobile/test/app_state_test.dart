import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:worthnook/core/api.dart';
import 'package:worthnook/core/app_state.dart';
import 'package:worthnook/core/ledger.dart';
import 'package:worthnook/core/vault.dart';

class MemoryVault implements Vault {
  final values = <String, String>{};
  @override
  Future<Json?> read(String key) async => values[key] == null ? null : jsonDecode(values[key]!) as Json;
  @override
  Future<void> write(String key, Json value) async => values[key] = jsonEncode(value);
  @override
  Future<void> delete(String key) async => values.remove(key);
}

Json bootstrap() => {
  'settings': {'currencyCode': 'INR', 'minorDigits': 2, 'aiEnabled': false},
  'today': '2027-01-01',
  'month': '2027-01',
  'accounts': <Json>[],
  'categoryGroups': <Json>[],
  'categories': <Json>[],
  'budget': {'readyToAssign': 0, 'groups': <Json>[]},
  'bills': {'totals': <String, Object>{}},
  'recentTransactions': <Json>[],
};

/// Stands in for the server: keeps what is posted and refuses a second transaction with the same ID, like the real one.
class FakeServer {
  final saved = <String, Json>{};
  bool down = false, loseAnswers = false, signedOut = false;
  String? refuse;
  int posts = 0;

  http.Response _json(Object body, [int status = 200]) => http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json; charset=utf-8'});

  late final client = MockClient((request) async {
    if (down) throw http.ClientException('no route');
    final path = request.url.path.replaceFirst('/api/v1/', '');
    if (signedOut) return _json({'error': 'Log in to continue.', 'code': 'unauthorized'}, 401);
    if (path == 'bootstrap') return _json(bootstrap());
    if (path == 'transactions' && request.method == 'POST') {
      posts++;
      if (refuse != null) return _json({'error': refuse!, 'code': 'validation_failed'}, 400);
      final body = jsonDecode(request.body) as Json;
      if (saved.containsKey(body['id'])) return _json({'error': 'Transaction ID already exists.', 'code': 'transaction_id_conflict'}, 409);
      saved[body['id'] as String] = body;
      if (loseAnswers) throw http.ClientException('connection closed');
      return _json({'transaction': body, 'changeId': 1}, 201);
    }
    if (path.startsWith('transactions/')) return _json({'transaction': saved[path.split('/').last]!});
    return _json({});
  });
}

void main() {
  late MemoryVault vault;
  late FakeServer server;
  late AppState state;
  final address = Uri.parse('https://budget.example.com');
  Json expense([int cents = -34000]) => {
    'id': '6f0c2f6e-58a0-4c1e-9c43-6c8f6a1f3b11',
    'accountId': 'a',
    'amountCents': cents,
    'date': '2027-01-01',
    'payeeName': 'Swiggy',
  };
  AppState open() => AppState(
    vault,
    connect: (uri, {token}) => Api(uri, token: token, client: server.client),
  );

  setUp(() async {
    vault = MemoryVault();
    server = FakeServer();
    state = open();
    await state.start();
    await state.signIn(address, {
      'token': 't',
      'user': {'username': 'asha', 'name': 'Asha'},
    });
  });

  test('a lost answer saves an expense once', () async {
    server.loseAnswers = true;
    final api = Api(address, client: server.client);
    await expectLater(AppState.createOnce(api, expense()), throwsA(isA<ApiException>().having((e) => e.unreachable, 'unreachable', true)));
    server.loseAnswers = false;
    await AppState.createOnce(api, expense());
    expect(server.saved, hasLength(1));
    // The same ID with another amount is not the same expense.
    await expectLater(AppState.createOnce(api, expense(-99)), throwsA(isA<ApiException>().having((e) => e.code, 'code', 'saved_differently')));
  });

  test('no figures stay on the phone until they ask for it, and none after they turn the lock off', () async {
    await state.refresh();
    expect(await vault.read('copy'), isNull);
    await state.setKeeps(true);
    expect(state.locks, isTrue);
    expect(await vault.read('copy'), isNotNull);
    await state.setLocks(false);
    await state.refresh();
    expect(state.keeps, isFalse);
    expect(await vault.read('copy'), isNull);
  });

  test('a kept expense survives a restart and is sent once the server answers', () async {
    await state.setKeeps(true);
    server.down = true;
    await state.keepExpense(expense());
    state = open();
    await state.start();
    expect((state.stage, state.offline, state.waiting.length), (Stage.signedIn, true, 1));
    expect(state.ledger, isNotNull, reason: 'the last figures are still there');
    server.down = false;
    await state.refresh();
    expect(server.saved, hasLength(1));
    expect(state.waiting, isEmpty);
    expect(state.offline, isFalse);
  });

  test('a refused expense stays and says why', () async {
    server.refuse = 'This account is closed.';
    await state.keepExpense(expense());
    await state.refresh();
    expect(state.waiting.single.problem, 'This account is closed.');
    await state.refresh();
    expect(server.posts, 1, reason: 'it is not sent again by itself');
    server.refuse = null;
    await state.sendWaiting(again: true);
    expect(state.waiting, isEmpty);
  });

  test('an ended session forgets the login and the figures, and keeps what was never sent', () async {
    await state.setKeeps(true);
    await state.keepExpense(expense());
    server.signedOut = true;
    await state.refresh();
    expect(state.stage, Stage.signedOut);
    expect(await vault.read('login'), isNull);
    expect(await vault.read('copy'), isNull);
    server.signedOut = false;
    server.down = true;
    await state.signIn(address, {
      'token': 't2',
      'user': {'username': 'ravi', 'name': 'Ravi'},
    });
    expect(state.waiting, isEmpty, reason: 'another person never sees or sends it');
    await state.signIn(address, {
      'token': 't3',
      'user': {'username': 'asha', 'name': 'Asha'},
    });
    expect(state.waiting, hasLength(1));
  });

  test('a transfer is one row, unless its other half is not here', () {
    Entry half(String id, int cents) => Entry({'id': id, 'amountCents': cents, 'transferGroupId': 'g'});
    final coffee = Entry({'id': 'c', 'amountCents': -100, 'transferGroupId': null});
    final rows = foldTransfers([half('in', 500), coffee, half('out', -500)]);
    expect([for (final row in rows) row.entry.id], ['out', 'c']);
    expect(foldTransfers([half('in', 500)]).single.entry.id, 'in');
  });
}
