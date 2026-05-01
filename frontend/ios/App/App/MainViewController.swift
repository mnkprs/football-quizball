import UIKit
import Capacitor

/// Custom bridge view controller used by Main.storyboard.
///
/// Enables WKWebView's left-edge swipe-back gesture (and right-edge
/// swipe-forward). The gesture invokes the WebView's history navigation,
/// which fires `popstate` and is picked up by the Angular Router — giving
/// users the standard iOS "swipe from the left edge to go back" UX without
/// any device-side configuration.
class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        // Custom JS-driven tab-swipe lives in the Angular shell so the top/bottom
        // nav stay stationary. WKWebView's native edge-swipe-back would animate
        // the entire WebView (chrome included) and only steps through history,
        // so we leave it disabled.
        webView?.allowsBackForwardNavigationGestures = false
    }
}
