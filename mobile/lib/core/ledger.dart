import 'api.dart';
import 'money.dart';
import 'place.dart';

/// The server's `bootstrap` reply. Every figure in it was calculated by the server.
class Ledger {
  Ledger(this.json, this.readAt)
    : money = Money((json['settings'] as Json)['currencyCode'] as String, (json['settings'] as Json)['minorDigits'] as int),
      accounts = _list(json['accounts'], Account.new),
      groups = _list((json['budget'] as Json)['groups'], PlanGroup.new),
      transactions = _list(json['recentTransactions'], Entry.new);

  final Json json;
  final DateTime readAt;
  final Money money;
  final List<Account> accounts;
  final List<PlanGroup> groups;
  final List<Entry> transactions;

  String get today => json['today'] as String;
  String get month => json['month'] as String;
  bool get aiEnabled => (json['settings'] as Json)['aiEnabled'] == true;
  Json get budget => json['budget'] as Json;
  int get readyToAssign => budget['readyToAssign'] as int;
  Room? get room => json['room'] == null ? null : Room(json['room'] as Json);
  Bills get bills => Bills(json['bills'] as Json);

  late final Map<String, Account> accountById = {for (final account in accounts) account.id: account};
  late final Map<String, PlanRow> rowById = {
    for (final group in groups)
      for (final row in group.rows) row.id: row,
  };
  late final Map<String, String> categoryNames = {
    for (final list in [json['categories'], json['hiddenCategories']])
      for (final category in (list as List? ?? const []).cast<Json>()) category['id'] as String: category['name'] as String,
  };

  Set<String> get _incomeGroups => {
    for (final group in (json['categoryGroups'] as List).cast<Json>())
      if (group['isIncome'] == true) group['id'] as String,
  };

  /// Categories a purchase can go to. A card's payment envelope takes none.
  List<PlanRow> get spending => [for (final group in groups) ...group.rows.where((row) => !row.isCardPayment)];

  /// Groups a category can be put in. The cards' own group is kept by the server.
  List<(String, String)> get categoryGroups {
    final cards = {
      for (final category in (json['categories'] as List).cast<Json>())
        if (rowById[category['id']]?.isCardPayment ?? false) category['groupId'],
    };
    return [
      for (final group in (json['categoryGroups'] as List).cast<Json>())
        if (!cards.contains(group['id'])) (group['id'] as String, group['name'] as String),
    ];
  }

  /// Where a new category usually belongs: with the spending.
  String? get usualGroup => (categoryGroups.where((group) => !_incomeGroups.contains(group.$1)).firstOrNull ?? categoryGroups.firstOrNull)?.$1;

  String? groupOf(String categoryId) =>
      (json['categories'] as List).cast<Json>().where((category) => category['id'] == categoryId).firstOrNull?['groupId'] as String?;

  List<(String, String)> get income {
    final incomeGroups = _incomeGroups;
    return [
      for (final category in (json['categories'] as List).cast<Json>())
        if (incomeGroups.contains(category['groupId'])) (category['id'] as String, category['name'] as String),
    ];
  }

  String categoryName(String? id) => id == null ? 'No category' : categoryNames[id] ?? 'Category';
  String accountName(String id) => accountById[id]?.name ?? 'Closed account';
}

List<T> _list<T>(Object? value, T Function(Json) make) => [for (final item in (value as List? ?? const []).cast<Json>()) make(item)];

extension type Room(Json json) {
  int get available => json['availableCents'] as int;
  int get shortfall => json['shortfallCents'] as int;
  int get daily => json['dailyCents'] as int;
  String? get payday => json['payday'] as String?;
  String get through => json['through'] as String;
}

extension type Account(Json json) {
  String get id => json['id'] as String;
  String get name => json['name'] as String;
  String get kind => json['kind'] as String;
  bool get isCard => kind == 'credit_card';
  int get balance => json['balanceCents'] as int;
  String? get last4 => json['last4'] as String?;
  int? get statementDay => json['statementDay'] as int?;
  int? get paymentDueDay => json['paymentDueDay'] as int?;
}

extension type PlanGroup(Json json) {
  String get name => json['groupName'] as String;
  List<PlanRow> get rows => _list(json['categories'], PlanRow.new);
  int get available => (json['totals'] as Json)['availableCents'] as int;
}

extension type PlanRow(Json json) {
  String get id => json['categoryId'] as String;
  String get name => json['categoryName'] as String;
  int get assigned => json['assignedCents'] as int;
  int get available => json['availableCents'] as int;
  int get spent => json['spendingCents'] as int;
  bool get isCardPayment => json['isCreditCardPayment'] as bool;
  int get overspent => (json['cashOverspentCents'] as int) + (json['creditOverspentCents'] as int);
  int get toGo => (json['targetProgress'] as Json?)?['toGoCents'] as int? ?? 0;
  Json? get target => json['target'] as Json?;
}

extension type Entry(Json json) {
  String get id => json['id'] as String;
  String get accountId => json['accountId'] as String;
  String? get categoryId => json['categoryId'] as String?;
  String? get payee => json['payeeName'] as String?;
  String? get notes => json['notes'] as String?;
  int get amount => json['amountCents'] as int;
  String get date => json['date'] as String;
  String? get otherAccountId => json['transferAccountId'] as String?;
  String? get transferGroup => json['transferGroupId'] as String?;
  int get updatedAt => json['updatedAt'] as int;
  List<String> get tags => (json['tags'] as List).cast<String>();
  Place? get place => json['location'] == null ? null : Place(json['location'] as Json);

  /// An older server has no place to give or take.
  bool get hasPlaces => json.containsKey('location');
}

extension type Bills(Json json) {
  Json get totals => json['totals'] as Json;
  int get unpaid => totals['unpaidCents'] as int;
  int get paid => totals['paidCents'] as int;
  int get committed => totals['committedCents'] as int;
  List<DueBill> get dueSoon => _list(json['dueSoon'], DueBill.new);
  List<DueBill> get upcoming => _list(json['upcoming'], DueBill.new);
  List<PaidBill> get paidThisMonth => _list(json['paidThisMonth'], PaidBill.new);

  /// Bills with nothing due or paid this month.
  List<Bill> get others => [
    for (final bill in _list(json['otherBills'], Bill.new))
      if (bill.json['amountCents'] as int < 0) bill,
  ];
}

/// A bill's schedule.
extension type Bill(Json json) {
  String get id => json['id'] as String;
  String get name => json['name'] as String;
  int get amount => (json['amountCents'] as int).abs();
  String get cadence => json['cadence'] as String;
  String get nextDueDate => json['nextDueDate'] as String;
  String get accountId => json['accountId'] as String;
  String? get accountName => json['accountName'] as String?;
  String? get categoryId => json['categoryId'] as String?;
  String? get categoryName => json['categoryName'] as String?;
  bool get autopay => json['autopay'] as bool;
  bool get active => json['active'] as bool;
  bool get ended => json['ended'] == true;
}

extension type DueBill(Json json) {
  Bill get bill => Bill(json['bill'] as Json);
  String get id => bill.id;
  String get name => bill.name;
  String get dueDate => json['dueDate'] as String;
  int get days => json['daysUntilDue'] as int;
  int get amount => json['amountCents'] as int;
  int get short => json['shortCents'] as int;
  bool get covered => json['covered'] as bool;
  bool get canMarkPaid => json['canMarkPaid'] as bool;
  bool get autopay => bill.autopay;
  String? get accountName => json['accountName'] as String?;
  String? get categoryName => json['categoryName'] as String?;

  /// Purchases already logged that could be this payment.
  List<Entry> get matches => _list(json['paymentOptions'], Entry.new);
}

extension type PaidBill(Json json) {
  Bill get bill => Bill(json['bill'] as Json);
  String get name => bill.name;
  String get paidDate => json['paidDate'] as String;
  int get amount => json['paidAmountCents'] as int;
}

/// One row of a list: an entry, or a transfer whose two halves are shown together.
class ListRow {
  const ListRow(this.entry, [this.other]);
  final Entry entry;
  final Entry? other;
}

/// Shows a transfer once, as the side the money left. A half whose partner is not on this page is shown alone.
List<ListRow> foldTransfers(List<Entry> entries) {
  final halves = <String, List<Entry>>{};
  for (final entry in entries) {
    if (entry.transferGroup case final group?) (halves[group] ??= []).add(entry);
  }
  final shown = <String>{};
  return [
    for (final entry in entries)
      if (entry.transferGroup case final group?)
        if (shown.add(group))
          if (halves[group]! case [final a, final b]) ListRow(a.amount < 0 ? a : b, a.amount < 0 ? b : a) else ListRow(entry)
        else
          ...const []
      else
        ListRow(entry),
  ];
}
