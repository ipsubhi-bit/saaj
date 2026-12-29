import UIKit
import UniformTypeIdentifiers
import WebKit

/// Shows Saaj, links it to this phone's music, and tells it how an iPhone Duo is folded.
final class WebController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, UIDocumentPickerDelegate {
    private var web: WKWebView!
    private var fold = ""
    private var server: String { UserDefaults.standard.string(forKey: "server") ?? Bundle.main.object(forInfoDictionaryKey: "SaajServer") as? String ?? "http://localhost:8787" }

    /// Only secure addresses, or this computer while testing in the simulator.
    private func origin(_ s: String) -> URL? {
        guard let c = URLComponents(string: s.trimmingCharacters(in: .whitespaces)), let host = c.host, c.scheme == "https" || (c.scheme == "http" && host == "localhost") else { return nil }
        var o = URLComponents(); o.scheme = c.scheme; o.host = host; o.port = c.port
        return o.url
    }
    private func trusted(_ f: WKFrameInfo) -> Bool {
        guard f.isMainFrame, let s = origin(server) else { return false }
        let o = f.securityOrigin, port = s.port ?? (s.scheme == "https" ? 443 : 80)
        return o.protocol == s.scheme && o.host == s.host && (o.port == 0 ? port == (s.scheme == "https" ? 443 : 80) : o.port == port)
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .default }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "Ink")
        let c = WKWebViewConfiguration()
        c.allowsInlineMediaPlayback = true
        c.mediaTypesRequiringUserActionForPlayback = [] // lets another device start music here
        c.userContentController.addUserScript(WKUserScript(source: "window.saajShell='iphone';window.saajLink=true;window.saajNative={onmessage:null,postMessage:m=>webkit.messageHandlers.saaj.postMessage(m)};", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        c.userContentController.add(self, name: "saaj")
        #if DEBUG
        // Lets the automated simulator test start already signed in to its own throwaway account.
        if let t = ProcessInfo.processInfo.environment["SAAJ_TEST_TOKEN"], t.allSatisfy({ $0.isLetter || $0.isNumber || "-_".contains($0) }) {
            c.userContentController.addUserScript(WKUserScript(source: "localStorage.setItem('saaj.token','\(t)');localStorage.setItem('saaj.email','test');", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        #endif
        web = WKWebView(frame: view.bounds, configuration: c)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.navigationDelegate = self; web.uiDelegate = self
        web.isOpaque = false; web.backgroundColor = .clear
        web.scrollView.contentInsetAdjustmentBehavior = .never; web.scrollView.bounces = false
        view.addSubview(web)
        PlayerCore.shared.send = { [weak self] in self?.send($0) }
        if #available(iOS 27.1, *) { view.addInteraction(UIHingeInteraction { [weak self] _, _ in self?.updateFold() }) }
        open()
    }
    override func viewDidLayoutSubviews() { super.viewDidLayoutSubviews(); updateFold() }

    /// iPhone Duo: a fold that splits the screen side by side is "book", one above the other is "table".
    private func updateFold(force: Bool = false) {
        var now = "flat"
        if #available(iOS 27.1, *), let r = view.reservedRegions(kind: .division).first { now = r.frame.width > r.frame.height ? "table" : "book" }
        guard force || now != fold else { return }
        fold = now
        web.evaluateJavaScript("window.saajFold&&window.saajFold('\(now)')")
    }

    private func open() { if let u = origin(server) { web.load(URLRequest(url: u)) } else { askServer() } }

    private func askServer() {
        guard presentedViewController == nil else { return }
        let a = UIAlertController(title: "Can't reach Saaj", message: "Check your connection, or enter the address of your Saaj server. It starts with https://", preferredStyle: .alert)
        a.addTextField { $0.text = self.server; $0.keyboardType = .URL; $0.autocapitalizationType = .none; $0.autocorrectionType = .no }
        a.addAction(UIAlertAction(title: "Connect", style: .default) { [weak self, weak a] _ in
            guard let self else { return }
            if let t = a?.textFields?.first?.text, let o = self.origin(t) { UserDefaults.standard.set(o.absoluteString, forKey: "server") }
            self.open()
        })
        present(a, animated: true)
    }

    // MARK: Messages

    private func send(_ m: [String: Any]) {
        guard let d = try? JSONSerialization.data(withJSONObject: m), let s = String(data: d, encoding: .utf8) else { return }
        // Written as a JSON string, so nothing in a song's name can be read as code. Not callAsyncJavaScript: that needs a library iOS 18 lacks, and the app would not open there.
        guard let q = try? JSONSerialization.data(withJSONObject: [s]), let text = String(data: q, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.saajNative?.onmessage?.({data:\(text)[0]});0")
    }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard trusted(message.frameInfo), let s = message.body as? String, let m = try? JSONSerialization.jsonObject(with: Data(s.utf8)) as? [String: Any] else { return }
        switch m["t"] as? String {
        case "list": sendFiles()
        // Lets the app keep in touch with the account while iOS has the page asleep. The address is always this app's own server.
        case "link": PlayerCore.shared.link.set(base: origin(server), token: m["token"] as? String ?? "", device: m["id"] as? String ?? "", name: m["name"] as? String ?? "iPhone app")
        case "pick":
            let p = UIDocumentPickerViewController(forOpeningContentTypes: [.audio], asCopy: true)
            p.allowsMultipleSelection = true; p.delegate = self; present(p, animated: true)
        default: PlayerCore.shared.receive(m)
        }
    }
    private func sendFiles() {
        Task {
            let songs = await Library.shared.scan()
            send(["t": "files", "files": songs.map { ["key": $0.key, "title": $0.title, "artist": $0.artist, "genre": $0.genre, "durationMs": $0.durationMs, "uri": $0.uri] as [String: Any] }])
        }
    }
    func documentPicker(_ c: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { Library.shared.add(urls); sendFiles() }
    func documentPickerWasCancelled(_ c: UIDocumentPickerViewController) { sendFiles() }

    // MARK: Pages

    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = a.request.url, a.targetFrame?.isMainFrame ?? true else { return decisionHandler(.allow) }
        if a.targetFrame != nil, origin(url.absoluteString) == origin(server) { return decisionHandler(.allow) }
        if url.scheme == "https", a.navigationType == .linkActivated { UIApplication.shared.open(url) }
        decisionHandler(.cancel)
    }
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) { updateFold(force: true) }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { if (e as NSError).code != NSURLErrorCancelled { askServer() } }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { w.reload() }
}
