import UIKit

@main final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ a: UIApplication, didFinishLaunchingWithOptions o: [UIApplication.LaunchOptionsKey: Any]?) -> Bool { _ = PlayerCore.shared; return true }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let s = scene as? UIWindowScene else { return }
        window = UIWindow(windowScene: s); window?.rootViewController = WebController(); window?.makeKeyAndVisible()
    }
    func sceneWillEnterForeground(_ s: UIScene) { PlayerCore.shared.setVisible(true) }
    func sceneDidEnterBackground(_ s: UIScene) { PlayerCore.shared.setVisible(false) }
}
