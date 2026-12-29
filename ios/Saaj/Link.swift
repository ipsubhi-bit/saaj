import Foundation

/// The app's own line to the listener's account, for the time iOS keeps the page asleep.
/// It joins as the same device as the page, so other devices notice no difference.
@MainActor final class Link {
    var heard: (([String: Any]) -> Void)?, opened: (() -> Void)?
    private(set) var device = ""
    private var base: URL?, token = "", name = "", task: URLSessionWebSocketTask?, run: Task<Void, Never>?, heardAt = Date()

    var ready: Bool { base != nil && !token.isEmpty && !device.isEmpty }

    /// The page hands these over while it is awake. They stay in memory only.
    func set(base: URL?, token: String, device: String, name: String) {
        self.base = base; self.token = token; self.device = device; self.name = name
        if !ready { close() }
    }

    func open() {
        guard run == nil, ready else { return }
        run = Task { [weak self] in
            var tries = 0
            while !Task.isCancelled {
                guard let self, self.ready else { return }
                tries = await self.talk() ? 0 : tries + 1
                try? await Task.sleep(for: .milliseconds(min(15_000, 500 << min(tries, 5))))
            }
        }
    }

    func close() { run?.cancel(); run = nil; task?.cancel(with: .goingAway, reason: nil); task = nil }

    func send(_ m: [String: Any]) {
        guard let task, let d = try? JSONSerialization.data(withJSONObject: m), let s = String(data: d, encoding: .utf8) else { return }
        task.send(.string(s)) { _ in }
    }

    /// One connection, until it drops. True if the server ever answered.
    private func talk() async -> Bool {
        guard let base, var c = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return false }
        c.scheme = c.scheme == "https" ? "wss" : "ws"; c.path = "/api/ws"
        guard let url = c.url else { return false }
        let t = URLSession.shared.webSocketTask(with: url, protocols: ["saaj", token])
        t.maximumMessageSize = 4_000_000
        task = t; heardAt = Date(); opened?(); t.resume()
        send(["type": "hello", "device": ["id": device, "name": name, "kind": "iphone"]])
        let beat = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(20))
                guard !Task.isCancelled, let self else { return }
                if Date().timeIntervalSince(self.heardAt) > 50 { t.cancel(with: .goingAway, reason: nil) } else { t.send(.string("ping")) { _ in } }
            }
        }
        defer { beat.cancel(); if task === t { task = nil } }
        var answered = false
        while !Task.isCancelled, let m = try? await t.receive() {
            heardAt = Date()
            guard !Task.isCancelled, case .string(let s) = m, s != "pong", let j = try? JSONSerialization.jsonObject(with: Data(s.utf8)) as? [String: Any] else { continue }
            answered = true; heard?(j)
        }
        // Signed out elsewhere: the page will ask to sign in again when it is opened.
        if (t.response as? HTTPURLResponse)?.statusCode == 401 { token = "" }
        return answered
    }
}
