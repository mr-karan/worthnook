import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_timezone/flutter_timezone.dart';
import 'package:timezone/data/latest_10y.dart';
import 'package:timezone/timezone.dart';

import 'api.dart';
import 'dates.dart';

/// A notification the phone will show by itself, at a local time.
@immutable
class Reminder {
  const Reminder(this.day, this.time, this.title, this.text, this.page);
  final String day, time, title, page;
  final String? text;

  @override
  bool operator ==(Object other) =>
      other is Reminder && other.day == day && other.time == time && other.title == title && other.text == text && other.page == page;
  @override
  int get hashCode => Object.hash(day, time, title, text, page);
  @override
  String toString() => '$day $time $title | $text';
}

/// iOS keeps the next 64 notifications of an app. Later ones come with a later plan.
const _most = 40;

/// Everything to say from now on. [server] is the server's `reminders` reply, and null when those are off.
///
/// With [private], amounts stay out, because a notification shows on a locked phone.
List<Reminder> planReminders({
  List<Json>? server,
  String? evening,
  required String today,
  required bool loggedToday,
  required int waiting,
  required bool private,
}) {
  String after(int days) => formatDay(parseDay(today).add(Duration(days: days)));
  return [
    if (server != null)
      for (final item in server)
        Reminder(item['date'] as String, item['time'] as String, item['title'] as String, private ? null : item['text'] as String, item['page'] as String),
    if (waiting > 0)
      Reminder(
        after(1),
        '09:30',
        waiting == 1 ? 'An expense is still only on this phone' : '$waiting expenses are still only on this phone',
        'Open Worthnook when your server is in reach, and it sends them.',
        'overview',
      ),
    // Opening the app plans these again. Somebody who never does is asked three times, then once more, and then left alone.
    if (evening != null)
      for (final days in [if (!loggedToday) 0, 1, 2, 6])
        Reminder(
          after(days),
          evening,
          days == 6 ? 'Is your budget up to date?' : 'Did you spend anything today?',
          days == 6 ? 'Log what you remember. Your balances do the rest.' : 'It takes a few seconds while you still remember.',
          'log',
        ),
  ]..sort((a, b) => '${a.day} ${a.time}'.compareTo('${b.day} ${b.time}'));
}

const _look = NotificationDetails(
  android: AndroidNotificationDetails('reminders', 'Reminders', channelDescription: 'Bills, loose ends and the evening check-in'),
  iOS: DarwinNotificationDetails(threadIdentifier: 'reminders'),
);

/// The phone's own notifications. Nothing is sent through Apple, Google or anybody else.
class Notifications {
  final _phone = FlutterLocalNotificationsPlugin();
  Future<void>? _ready;

  /// The screen of the reminder somebody tapped.
  final tapped = ValueNotifier<String?>(null);

  Future<void> _start() => _ready ??= () async {
    initializeTimeZones();
    await _phone.initialize(
      settings: const InitializationSettings(
        android: AndroidInitializationSettings('ic_notification'),
        iOS: DarwinInitializationSettings(requestAlertPermission: false, requestBadgePermission: false, requestSoundPermission: false),
      ),
      onDidReceiveNotificationResponse: (answer) => tapped.value = answer.payload,
    );
    final launch = await _phone.getNotificationAppLaunchDetails();
    if (launch?.didNotificationLaunchApp ?? false) tapped.value = launch!.notificationResponse?.payload;
  }();

  Future<bool> allow() async {
    await _start();
    final answer = Platform.isIOS
        ? await _phone.resolvePlatformSpecificImplementation<IOSFlutterLocalNotificationsPlugin>()?.requestPermissions(alert: true, sound: true)
        : await _phone.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()?.requestNotificationsPermission();
    return answer ?? false;
  }

  /// Replaces every reminder the phone was going to show.
  Future<void> plan(List<Reminder> reminders) async {
    await _start();
    await _phone.cancelAllPendingNotifications();
    if (reminders.isEmpty) return;
    final zone = getLocation((await FlutterTimezone.getLocalTimezone()).identifier);
    final now = TZDateTime.now(zone);
    var id = 0;
    for (final reminder in reminders) {
      final day = parseDay(reminder.day), clock = reminder.time.split(':').map(int.parse).toList();
      final at = TZDateTime(zone, day.year, day.month, day.day, clock[0], clock[1]);
      if (!at.isAfter(now)) continue;
      if (id == _most) break;
      await _phone.zonedSchedule(
        id: id++,
        scheduledDate: at,
        title: reminder.title,
        body: reminder.text,
        payload: reminder.page,
        // A few minutes late is fine, and exact alarms need another permission.
        androidScheduleMode: AndroidScheduleMode.inexactAllowWhileIdle,
        notificationDetails: _look,
      );
    }
  }

  /// Shows one now, so that somebody who turned reminders on sees that they work.
  Future<void> sample() async {
    await _start();
    await _phone.show(id: _most, title: 'Reminders are on', body: 'This is what one looks like.', payload: 'overview', notificationDetails: _look);
  }

  Future<List<PendingNotificationRequest>> pending() => _phone.pendingNotificationRequests();
}
