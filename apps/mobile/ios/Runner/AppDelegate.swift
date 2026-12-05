import EventKit
import Flutter
import UIKit
import UserNotifications
import workmanager_apple

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    // Sideloop background check. On a fresh sideload Workmanager has no saved task list, so register a launch handler
    // for every permitted identifier before didFinishLaunching ends (handler only; Dart submits the request).
    let permitted = Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String] ?? []
    for identifier in Set(permitted) { WorkmanagerPlugin.registerPeriodicTask(withIdentifier: identifier) }
    WorkmanagerPlugin.registerLaunchHandlers()
    // The background engine needs plugins too (Keychain, notifications, network).
    WorkmanagerPlugin.setPluginRegistrantCallback { registry in GeneratedPluginRegistrant.register(with: registry) }
    // Sideloop failure alerts show as banners while AadOS is open (flutter_local_notifications).
    UNUserNotificationCenter.current().delegate = self
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    guard let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "AadOSAppleCalendar") else { return }
    let channel = FlutterMethodChannel(name: "com.aadnanda.aados/apple_calendar", binaryMessenger: registrar.messenger())
    channel.setMethodCallHandler { [weak self] call, result in
      switch call.method {
      case "calendars": self?.listCalendars(result: result)
      case "createEvent":
        guard let values = call.arguments as? [String: Any] else { result(FlutterMethodNotImplemented); return }
        self?.createCalendarEvent(values, result: result)
      case "open":
        // Opens Apple Calendar on the event's day (calshow: takes seconds since 2001-01-01).
        let ms = (call.arguments as? NSNumber)?.doubleValue ?? Date().timeIntervalSince1970 * 1000
        let date = Date(timeIntervalSince1970: ms / 1000)
        if let url = URL(string: "calshow:\(Int(date.timeIntervalSinceReferenceDate))") { UIApplication.shared.open(url) }
        result(true)
      default: result(FlutterMethodNotImplemented)
      }
    }

    // Unread-mail count on the home-screen icon. iOS shows a badge only after the user allows badges (no alerts or
    // sounds are requested; there are no push notifications).
    guard let badgeRegistrar = engineBridge.pluginRegistry.registrar(forPlugin: "AadOSBadge") else { return }
    let badge = FlutterMethodChannel(name: "com.aadnanda.aados/badge", binaryMessenger: badgeRegistrar.messenger())
    badge.setMethodCallHandler { call, result in
      guard call.method == "set", let count = (call.arguments as? NSNumber)?.intValue else {
        result(FlutterMethodNotImplemented)
        return
      }
      UNUserNotificationCenter.current().requestAuthorization(options: [.badge]) { granted, _ in
        DispatchQueue.main.async {
          guard granted else { result(false); return }
          if #available(iOS 16.0, *) {
            UNUserNotificationCenter.current().setBadgeCount(max(0, count)) { _ in result(true) }
          } else {
            UIApplication.shared.applicationIconBadgeNumber = max(0, count)
            result(true)
          }
        }
      }
    }
  }

  private let eventStore = EKEventStore()

  /// Asks for calendar access once, then runs `work` on the main queue (or reports the denial).
  private func withCalendarAccess(result: @escaping FlutterResult, _ work: @escaping () -> Void) {
    let done: (Bool, Error?) -> Void = { granted, error in
      DispatchQueue.main.async {
        if granted { work() }
        else { result(FlutterError(code: "calendar_denied", message: error?.localizedDescription ?? "Apple Calendar access was not granted. Allow it in Settings › AadOS › Calendars.", details: nil)) }
      }
    }
    if #available(iOS 17.0, *) { eventStore.requestFullAccessToEvents(completion: done) }
    else { eventStore.requestAccess(to: .event, completion: done) }
  }

  /// Writable calendars, grouped by account (iCloud, Google, Exchange…), the iOS default marked.
  private func listCalendars(result: @escaping FlutterResult) {
    withCalendarAccess(result: result) { [self] in
      let def = eventStore.defaultCalendarForNewEvents?.calendarIdentifier
      let list = eventStore.calendars(for: .event).filter { $0.allowsContentModifications }.map { c -> [String: Any] in
        // Separate variables: inout access to elements of one array overlaps (Swift exclusivity error).
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 1
        UIColor(cgColor: c.cgColor).getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        let hex = String(format: "#%02X%02X%02X", Int(max(0, min(1, red)) * 255), Int(max(0, min(1, green)) * 255), Int(max(0, min(1, blue)) * 255))
        return ["id": c.calendarIdentifier, "title": c.title, "account": c.source.title, "color": hex, "isDefault": c.calendarIdentifier == def]
      }
      result(list)
    }
  }

  private func createCalendarEvent(_ values: [String: Any], result: @escaping FlutterResult) {
    let store = eventStore
    let save: () -> Void = {
      // The calendar chosen in the app; the iOS default only when none was sent (or it no longer exists).
      let chosen = (values["calendarId"] as? String).flatMap { store.calendar(withIdentifier: $0) }
      guard let calendar = chosen ?? store.defaultCalendarForNewEvents, calendar.allowsContentModifications else {
        result(FlutterError(code: "no_calendar", message: "That calendar cannot be written to. Pick another one.", details: nil))
        return
      }
      guard
        let title = values["title"] as? String,
        let startMs = values["start"] as? NSNumber,
        let endMs = values["end"] as? NSNumber
      else {
        result(FlutterError(code: "invalid_event", message: "The event title or dates are missing.", details: nil))
        return
      }
      let event = EKEvent(eventStore: store)
      event.calendar = calendar
      event.title = title
      event.startDate = Date(timeIntervalSince1970: startMs.doubleValue / 1000)
      event.endDate = Date(timeIntervalSince1970: endMs.doubleValue / 1000)
      event.isAllDay = values["allDay"] as? Bool ?? false
      event.location = values["location"] as? String
      event.notes = values["notes"] as? String
      // Online meeting link (Zoom/Teams/Meet): Calendar shows it on the event.
      if let link = values["url"] as? String, !link.isEmpty, let url = URL(string: link) { event.url = url }
      do {
        try store.save(event, span: .thisEvent, commit: true)
        // Tell the app exactly where it went, so it can say so and open Calendar on that day.
        result(["calendar": calendar.title, "account": calendar.source.title, "start": startMs, "allDay": event.isAllDay])
      } catch {
        result(FlutterError(code: "save_failed", message: error.localizedDescription, details: nil))
      }
    }

    withCalendarAccess(result: result, save)
  }
}

