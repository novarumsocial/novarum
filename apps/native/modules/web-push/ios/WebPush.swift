import CryptoKit
import Foundation
import Security

/// Homeservers encrypt every push for one phone, as Web Push (RFC 8291), and our relay passes it on unread
/// (worker/src/push-relay.ts). iOS runs no JavaScript to show a push, so this has to be native.
public enum WebPush {
  /// What src/lib/push.ts saves for each homeserver
  struct Keys: Decodable {
    let privateKey: Data
    let auth: Data
  }

  /// The JSON Anchor sent (`title`, `body`, `url`, ...), or nil when it isn't for this phone
  public static func open(_ payload: [AnyHashable: Any]) -> [String: Any]? {
    guard let serverKey = payload["serverKey"] as? String,
      let data = payload["data"] as? String,
      let body = decode(base64url: data),
      let keys = savedKeys(for: serverKey),
      let text = try? decrypt(body, with: keys)
    else { return nil }
    return try? JSONSerialization.jsonObject(with: text) as? [String: Any]
  }

  /// A call push in the shape expo-callkit-telecom reads (see patches/)
  public static func openCall(_ payload: [AnyHashable: Any]) -> [AnyHashable: Any] {
    guard let call = open(payload), let channelId = call["channelId"] as? String else { return [:] }
    return [
      "incomingCall": [
        "eventId": UUID().uuidString,
        "serverCallId": channelId,
        "caller": ["id": channelId, "displayName": call["title"] as? String ?? ""],
        "supportsHolding": false,
        "supportsDTMF": false,
        "metadata": call,
      ] as [String: Any]
    ]
  }

  static func decrypt(_ body: Data, with keys: Keys) throws -> Data? {
    // RFC 8188 header: salt (16 bytes), record size (4), key id length (1), then the sender's one-time key
    let bytes = [UInt8](body)
    guard bytes.count > 21 + 65 + 16, bytes[20] == 65 else { return nil }
    let salt = bytes[0..<16]
    let sender = bytes[21..<86]
    let sealed = bytes[86...]

    let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: keys.privateKey)
    let secret = try key.sharedSecretFromKeyAgreement(
      with: P256.KeyAgreement.PublicKey(x963Representation: sender))
    let shared = secret.hkdfDerivedSymmetricKey(
      using: SHA256.self,
      salt: keys.auth,
      sharedInfo: Data("WebPush: info\0".utf8) + key.publicKey.x963Representation + sender,
      outputByteCount: 32)
    func derive(_ info: String, _ count: Int) -> SymmetricKey {
      HKDF<SHA256>.deriveKey(
        inputKeyMaterial: shared, salt: salt, info: Data(info.utf8), outputByteCount: count)
    }
    let nonce = derive("Content-Encoding: nonce\0", 12).withUnsafeBytes { Data($0) }
    let box = try AES.GCM.SealedBox(
      nonce: AES.GCM.Nonce(data: nonce), ciphertext: sealed.dropLast(16), tag: sealed.suffix(16))
    let padded = try AES.GCM.open(box, using: derive("Content-Encoding: aes128gcm\0", 16))

    // the text ends with a 2, then any number of zeros
    guard let end = padded.lastIndex(where: { $0 != 0 }), padded[end] == 2 else { return nil }
    return padded[..<end]
  }

  /// Reads what expo-secure-store wrote, so the query has to match its own
  private static func savedKeys(for serverKey: String) -> Keys? {
    let query: [CFString: Any] = [
      kSecClass: kSecClassGenericPassword,
      kSecAttrService: "push:no-auth",
      kSecAttrAccount: Data(serverKey.utf8),
      kSecReturnData: true,
    ]
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
      let data = item as? Data
    else { return nil }
    return try? JSONDecoder().decode(Keys.self, from: data)
  }

  private static func decode(base64url text: String) -> Data? {
    let base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    return Data(base64Encoded: base64 + String(repeating: "=", count: (4 - base64.count % 4) % 4))
  }
}
