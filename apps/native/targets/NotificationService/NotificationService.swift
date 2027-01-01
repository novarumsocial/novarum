import NovarumWebPush
import UserNotifications

/// Puts the real text in a notification before iOS shows it. Without it, it stays "New notification".
class NotificationService: UNNotificationServiceExtension {
  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent,
      let message = WebPush.open(content.userInfo)
    else { return contentHandler(request.content) }

    content.title = message["title"] as? String ?? ""
    content.body = message["body"] as? String ?? ""
    content.threadIdentifier = message["channelId"] as? String ?? ""
    // where expo-notifications looks for a push's `data`
    content.userInfo["body"] = ["url": message["url"] as? String ?? ""]
    contentHandler(content)
  }
}
