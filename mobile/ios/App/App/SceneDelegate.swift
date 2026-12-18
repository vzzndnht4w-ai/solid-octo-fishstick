import UIKit
import Capacitor
import Security

private enum WeMoneyEmailReturn {
    static var scheme: String? { Bundle.main.bundleIdentifier.map { $0.lowercased() + ".auth" } }
    static let notification = Notification.Name("WeMoneyEmailReturn")
    @MainActor private static var pending = false

    @MainActor static func receive(_ url: URL) {
        // A return is a navigation hint only. Never accept email, code or tokens from the URL.
        guard let scheme, url.absoluteString == "\(scheme)://auth/email-confirmed" else { return }
        pending = true
        NotificationCenter.default.post(name: notification, object: nil)
    }

    @MainActor static func consume() -> Bool {
        let value = pending
        pending = false
        return value
    }

    static func handles(_ url: URL) -> Bool {
        guard let scheme else { return false }
        return url.scheme?.lowercased() == scheme
    }
}

@objc(WeMoneyAuthPlugin)
public final class WeMoneyAuthPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WeMoneyAuthPlugin"
    public let jsName = "WeMoneyAuth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "readSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "consumeEmailReturn", returnType: CAPPluginReturnPromise)
    ]

    private var item: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "com.wemoney.preview") + ".secure-auth",
         kSecAttrAccount as String: "session-v1",
         kSecAttrSynchronizable as String: false]
    }

    public override func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(emailReturned(_:)),
                                               name: WeMoneyEmailReturn.notification, object: nil)
    }

    deinit { NotificationCenter.default.removeObserver(self) }

    @objc private func emailReturned(_ notification: Notification) {
        notifyListeners("emailReturn", data: [:])
    }

    @objc public func consumeEmailReturn(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(["received": WeMoneyEmailReturn.consume()])
        }
    }

    @objc public func readSession(_ call: CAPPluginCall) {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var entry: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &entry)
        if status == errSecItemNotFound {
            call.resolve()
            return
        }
        guard status == errSecSuccess, let data = entry as? Data,
              let value = String(data: data, encoding: .utf8) else {
            call.reject("Keychain session could not be read", "SECURE_STORAGE")
            return
        }
        call.resolve(["value": value])
    }

    @objc public func writeSession(_ call: CAPPluginCall) {
        guard let value = call.getString("value"), let data = value.data(using: .utf8),
              !data.isEmpty, data.count <= 64 * 1024 else {
            call.reject("Invalid session data", "SECURE_STORAGE")
            return
        }
        let attributes: [String: Any] = [kSecValueData as String: data,
                                         kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        var status = SecItemUpdate(item as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            let newItem = item.merging(attributes) { _, value in value }
            status = SecItemAdd(newItem as CFDictionary, nil)
        }
        if status == errSecSuccess { call.resolve() }
        else { call.reject("Keychain session could not be saved", "SECURE_STORAGE") }
    }

    @objc public func clearSession(_ call: CAPPluginCall) {
        let status = SecItemDelete(item as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound { call.resolve() }
        else { call.reject("Keychain session could not be cleared", "SECURE_STORAGE") }
    }
}

private final class WeMoneyBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(WeMoneyAuthPlugin())
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = WeMoneyBridgeViewController()
        window?.makeKeyAndVisible()

        let own = connectionOptions.urlContexts.filter { WeMoneyEmailReturn.handles($0.url) }
        if own.isEmpty {
            SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        } else {
            own.forEach { WeMoneyEmailReturn.receive($0.url) }
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        URLContexts.filter { WeMoneyEmailReturn.handles($0.url) }.forEach { WeMoneyEmailReturn.receive($0.url) }
        let other = Set(URLContexts.filter { !WeMoneyEmailReturn.handles($0.url) })
        if !other.isEmpty { SceneDelegateProxy.shared.scene(scene, openURLContexts: other) }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
