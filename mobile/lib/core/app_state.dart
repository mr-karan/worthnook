import 'dart:async';

import 'package:flutter/foundation.dart';

import 'api.dart';
import 'brands.dart';
import 'ledger.dart';
import 'reminders.dart';
import 'vault.dart';

/// An expense made while the server could not be reached. It waits on the phone until it can be sent.
class Waiting {
  const Waiting(this.body, [this.problem]);
  final Json body;

  /// Why the server refused it, if it did.
  final String? problem;

  String get id => body['id'] as String;
}

enum Stage { starting, signedOut, signedIn }

/// Thrown when nobody is signed in any more, after the screen has already changed.
class SignedOut implements Exception {}

class AppState extends ChangeNotifier {
  AppState(this.vault, {Api Function(Uri server, {String? token})? connect, this.notifications}) : connect = connect ?? _phoneApi;

  static Api _phoneApi(Uri server, {String? token}) => Api(server, token: token);

  final Vault vault;

  /// Null where there is no phone to notify, such as in tests.
  final Notifications? notifications;

  /// Null in tests that show no logos.
  Brands? brands;
  final Api Function(Uri server, {String? token}) connect;

  Stage stage = Stage.starting;
  Api? _api;
  String username = '';
  String name = '';
  bool isDemo = false;
  Ledger? ledger;

  /// True when the last try found no server, so the figures on screen are old.
  bool offline = false;
  List<Waiting> waiting = const [];
  bool locks = false;

  /// Whether the phone may keep a copy of the figures, and an expense that could not be sent. Off until they ask for it, and only behind the lock.
  bool keeps = false;
  String look = 'system';

  /// Whether a new expense is saved with where the phone is.
  bool places = false;

  /// Whether the phone reminds them of bills and loose ends, and when it asks about the day's spending, if it does.
  bool reminds = false;
  String? evening;

  Api get api => _api ?? (throw SignedOut());
  Uri? get server => _api?.server;

  Future<void> start() async {
    final settings = await vault.read('settings');
    look = settings?['look'] as String? ?? 'system';
    locks = settings?['locks'] == true;
    keeps = locks && settings?['keeps'] == true;
    places = settings?['places'] == true;
    reminds = settings?['reminds'] == true;
    evening = settings?['evening'] as String?;
    final login = await vault.read('login');
    if (login == null) {
      stage = Stage.signedOut;
      notifyListeners();
      return;
    }
    _use(login);
    final copy = await vault.read('copy');
    if (copy != null) ledger = Ledger(copy['ledger'] as Json, DateTime.fromMillisecondsSinceEpoch(copy['at'] as int));
    await _readWaiting();
    stage = Stage.signedIn;
    notifyListeners();
    await refresh();
  }

  void _use(Json login) {
    _api?.close();
    _api = connect(Uri.parse(login['server'] as String), token: login['token'] as String);
    username = login['username'] as String;
    name = login['name'] as String;
    isDemo = login['demo'] == true;
  }

  Future<void> signIn(Uri server, Json reply, {bool demo = false}) async {
    final user = reply['user'] as Json;
    final login = {'server': '$server', 'token': reply['token'], 'username': user['username'], 'name': user['name'], 'demo': demo};
    await vault.write('login', login);
    _use(login);
    await _readWaiting();
    ledger = null;
    await refresh();
    if (_api == null) return;
    stage = Stage.signedIn;
    notifyListeners();
  }

  Future<void> signOut() async {
    final old = _api;
    await _forget();
    try {
      await old?.post('auth/logout', {});
    } on ApiException {
      // The phone has already forgotten it. The owner can end the session from another device.
    }
  }

  /// Expenses that were never sent stay, for when the same person signs in again.
  Future<void> _forget() async {
    await vault.delete('login');
    await vault.delete('copy');
    _stopListening();
    _api = null;
    ledger = null;
    waiting = const [];
    offline = false;
    stage = Stage.signedOut;
    notifyListeners();
    await notifications?.plan(const []);
  }

  /// Plans the phone's reminders again, so that none of them is about something already done.
  Future<void> remind() async {
    final phone = notifications, asked = _api, shown = ledger;
    if (phone == null || asked == null || shown == null) return;
    List<Json>? server;
    if (reminds) {
      try {
        server = ((await asked.get('reminders'))['reminders'] as List).cast<Json>();
      } on ApiException catch (error) {
        // The reminders it already has are better than none. A server too old to write any must not stop the evening one.
        if (error.code != 'old_server') return;
      }
    }
    if (_api != asked) return;
    await phone.plan(
      planReminders(
        server: server,
        evening: evening,
        today: shown.today,
        loggedToday: shown.transactions.any((entry) => entry.date == shown.today),
        waiting: reminds ? waiting.length : 0,
        private: locks,
      ),
    );
  }

  Future<void> setReminds(bool value) async {
    reminds = value;
    await _saveSettings();
    await remind();
  }

  /// A time such as 20:30, or null for none.
  Future<void> setEvening(String? value) async {
    evening = value;
    await _saveSettings();
    await remind();
  }

  Future<void>? _refreshing;

  Future<void> refresh() => _refreshing ??= _refresh().whenComplete(() => _refreshing = null);

  Future<void> _refresh() async {
    final asked = _api;
    if (asked == null) return;
    try {
      final (reply, room) = await (asked.get('bootstrap'), _room(asked)).wait;
      if (_api != asked) return;
      reply['room'] = room;
      ledger = Ledger(reply, DateTime.now());
      offline = false;
      if (keeps) await _writeCopy();
      notifyListeners();
      if (waiting.any((expense) => expense.problem == null)) await sendWaiting();
      await remind();
    } on ParallelWaitError<Object?, Object?> catch (failure) {
      final error = (failure.errors as (AsyncError?, AsyncError?)).$1?.error;
      if (error is! ApiException) rethrow;
      if (_api != asked) return;
      if (error.status == 401) return _forget();
      offline = true;
      notifyListeners();
    }
  }

  Future<void> _writeCopy() => vault.write('copy', {'ledger': ledger!.json, 'at': ledger!.readAt.millisecondsSinceEpoch});

  /// What is left for everyday spending. The rest of the figures do not wait on it.
  Future<Json?> _room(Api asked) async {
    try {
      return await asked.get('reports/spending-room');
    } on ApiException {
      return null;
    }
  }

  /// Runs a change on the server, then reads the new figures. Nothing is assumed saved until the server says so.
  Future<Json> change(Future<Json> Function(Api api) run) async {
    final Json reply;
    try {
      reply = await run(api);
    } on ApiException catch (error) {
      if (error.status == 401) await _forget();
      rethrow;
    }
    // A read that started before the change would bring back the old figures.
    await _refreshing;
    await refresh();
    return reply;
  }

  /// The saved change that [operation] made just now, for replies that do not name it. Null offers no Undo.
  Future<int?> lastChange(String operation) async {
    try {
      final reply = await api.get('changes', {'limit': '5'});
      for (final item in (reply['changes'] as List).cast<Json>()) {
        if (item['operation'] == operation && item['actor'] == name) return item['id'] as int;
      }
    } on ApiException {
      // It is saved either way, and History on the web can take it back.
    }
    return null;
  }

  Future<void> undo(int changeId) => change((api) => api.post('changes/undo', {'id': changeId}));

  // Expenses that wait.

  String get _waitingKey => 'waiting $username ${_api?.server}';

  Future<void> _readWaiting() async {
    final kept = await vault.read(_waitingKey);
    waiting = [for (final item in (kept?['items'] as List? ?? const []).cast<Json>()) Waiting(item['body'] as Json, item['problem'] as String?)];
  }

  Future<void> _keep(List<Waiting> next) async {
    await vault.write(_waitingKey, {
      'items': [
        for (final item in next) {'body': item.body, 'problem': item.problem},
      ],
    });
    waiting = next;
    notifyListeners();
  }

  Future<void> keepExpense(Json body) => _keep([...waiting.where((item) => item.id != body['id']), Waiting(body)]);

  Future<void> dropWaiting(String id) => _keep([...waiting.where((item) => item.id != id)]);

  /// Saves once however often it is sent: the server refuses a second transaction with the same ID.
  static Future<Json> createOnce(Api api, Json body) async {
    try {
      return await api.post('transactions', body);
    } on ApiException catch (error) {
      if (error.code != 'transaction_id_conflict') rethrow;
      final saved = (await api.get('transactions/${body['id']}'))['transaction'] as Json;
      final same = body.entries.every(
        (field) => switch ((field.value, saved[field.key])) {
          (final List<Object?> sent, final List<Object?> kept) => listEquals(sent, kept),
          (final Json sent, final Json kept) => mapEquals(sent, kept),
          (final sent, final kept) => sent == kept,
        },
      );
      if (!same) throw const ApiException('An earlier version was already saved. Check it in Activity.', status: 409, code: 'saved_differently');
      return {'transaction': saved, 'changeId': null};
    }
  }

  bool _sending = false;

  /// Oldest first. One the server refuses stays and says why.
  Future<void> sendWaiting({bool again = false}) async {
    if (_sending) return;
    _sending = true;
    var sent = false;
    try {
      for (final item in [...waiting]) {
        if (item.problem != null && !again) continue;
        try {
          await createOnce(api, item.body);
        } on ApiException catch (error) {
          if (error.unreachable || error.status == 401) break;
          await _keep([for (final other in waiting) other.id == item.id ? Waiting(other.body, error.message) : other]);
          continue;
        }
        await dropWaiting(item.id);
        sent = true;
      }
    } finally {
      _sending = false;
    }
    if (sent) unawaited(Future(refresh));
  }

  // Changes made by other people and devices.

  StreamSubscription<void>? _changes;
  Timer? _soon;

  void listen() {
    if (stage != Stage.signedIn || _changes != null) return;
    _changes = api.changes().listen(
      (_) {
        _soon?.cancel();
        _soon = Timer(const Duration(milliseconds: 300), refresh);
      },
      onError: (_) => _changes = null,
      onDone: () => _changes = null,
      cancelOnError: true,
    );
  }

  void _stopListening() {
    _changes?.cancel();
    _changes = null;
    _soon?.cancel();
  }

  void pause() => _stopListening();

  Future<void> setLook(String value) async {
    look = value;
    await _saveSettings();
  }

  Future<void> setPlaces(bool value) async {
    places = value;
    await _saveSettings();
  }

  Future<void> setLocks(bool value) async {
    locks = value;
    if (!locks) await _dropCopy();
    await _saveSettings();
    await remind();
  }

  Future<void> setKeeps(bool value) async {
    if (!value) {
      await _dropCopy();
    } else {
      keeps = locks = true;
      if (ledger != null && !offline) await _writeCopy();
    }
    await _saveSettings();
  }

  Future<void> _dropCopy() async {
    keeps = false;
    await vault.delete('copy');
  }

  Future<void> _saveSettings() {
    notifyListeners();
    return vault.write('settings', {'look': look, 'locks': locks, 'keeps': keeps, 'places': places, 'reminds': reminds, 'evening': evening});
  }
}
