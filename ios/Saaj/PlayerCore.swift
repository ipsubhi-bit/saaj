import AVFoundation
import MediaPlayer
import os
import UIKit

/// Plays the listener's own files: with the screen locked, from headphones and in the car.
/// While Saaj is on screen the shared queue is in charge. Once it is hidden, iOS may freeze the page, so this carries on alone, talks to the account over its own link, and hands back afterwards.
@MainActor final class PlayerCore: NSObject {
    static let shared = PlayerCore()
    struct Next { let qid, id: String; let song: Song }
    /// What the account last said, and what this app has told it but not yet seen come back.
    private struct Heard { var qid = "", playing = true, elsewhere = false, cue: Double? }
    private struct Told { let qid, id: String; let playing: Bool; let at = Date() }
    private enum Owner { case page, car }

    var send: (([String: Any]) -> Void)?
    let link = Link()
    private let player = AVPlayer()
    private var owner = Owner.page, turn = 0, playing: Song?, qid = "", trackId = "", from = "", upNext: [Next] = [], standby: [Next] = [], carQueue: [Song] = [], carIndex = 0
    private var ids: [String: String] = [:], last = Heard(), met = false, told: Told?, saidAt = Date.distantPast, addedAt = Date.distantPast, settle: Task<Void, Never>?, extra = UIBackgroundTaskIdentifier.invalid
    /// Set when somebody asked for silence, so a song that is only cut off can be told apart from one that was paused.
    /// True from the moment a song here replaces an online one until the account has heard of it.
    private var replacing = false
    private var stopped = false, starting: Task<Void, Never>?
    private var holding = false { didSet { if oldValue, !holding { link.close(); met = false; told = nil } } }
    private var visible = true, failed = false, watches: [NSKeyValueObservation] = [], itemWatch: NSKeyValueObservation?, sleep: Task<Void, Never>?

    override private init() {
        super.init()
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
        player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 1), queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.report() } }
        watches = [player.observe(\.timeControlStatus) { [weak self] _, _ in Task { @MainActor in self?.report(); self?.showNow(); self?.changed() } }]
        link.heard = { [weak self] in self?.follow($0) }
        // Whatever was said on a line that dropped may be lost, so compare afresh.
        link.opened = { [weak self] in self?.told = nil; self?.met = false }
        let c = NotificationCenter.default
        c.addObserver(self, selector: #selector(itemEnded), name: AVPlayerItem.didPlayToEndTimeNotification, object: nil)
        c.addObserver(self, selector: #selector(interrupted), name: AVAudioSession.interruptionNotification, object: nil)
        let r = MPRemoteCommandCenter.shared()
        r.playCommand.addTarget { [weak self] _ in self?.button("play") ?? .commandFailed }
        r.pauseCommand.addTarget { [weak self] _ in self?.button("pause") ?? .commandFailed }
        r.togglePlayPauseCommand.addTarget { [weak self] _ in self.map { $0.button($0.player.rate > 0 ? "pause" : "play") } ?? .commandFailed }
        r.nextTrackCommand.addTarget { [weak self] _ in self?.button("next") ?? .commandFailed }
        r.previousTrackCommand.addTarget { [weak self] _ in self?.button("prev") ?? .commandFailed }
        r.changePlaybackPositionCommand.addTarget { [weak self] e in
            guard let self, let e = e as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            self.seek(Int(e.positionTime * 1000)); return .success
        }
    }

    // MARK: From the page

    func receive(_ m: [String: Any]) {
        if !visible { note("page says \(m["t"] ?? "?") qid=\(m["qid"] ?? "-")") }
        switch m["t"] as? String {
        case "load":
            guard let uri = m["uri"] as? String, let song = Library.shared.song(uri) else { return }
            turn = m["turn"] as? Int ?? 0
            // Hidden and playing alone: the account is followed over the app's own link, not through a page that may be out of date.
            if holding, !visible, link.ready { return }
            // The page has caught up with the song already playing here, so leave it running.
            if holding, song == playing { holding = false; report(); return }
            holding = false; owner = .page
            start(song, at: m["ms"] as? Double ?? 0, play: m["play"] as? Bool ?? false)
        case "play": if owner == .page, !holding { resume() }
        case "pause": if owner == .page, !holding { player.pause() }
        case "seek": if owner == .page, !holding, let ms = m["ms"] as? Double { seek(Int(ms)) }
        case "volume": player.volume = Float((m["value"] as? Double ?? 100) / 100)
        case "upnext":
            let q = m["qid"] as? String ?? ""
            if holding, !visible, link.ready { return }
            qid = q; trackId = m["id"] as? String ?? ""
            upNext = songs(m)
        // Songs to start if Saaj is hidden while the page plays something that has to stay on screen. Empty when there is none.
        case "standby":
            // Once hidden the choice is made. The page still sends an empty list as its own player closes.
            if holding, !visible { return }
            standby = songs(m); from = m["from"] as? String ?? ""
        // Which of the account's songs are files on this phone.
        case "ids": ids = m["ids"] as? [String: String] ?? [:]
        // The page keeps this timer too; here it covers the time the page is frozen.
        case "sleep":
            sleep?.cancel(); sleep = nil
            if let ms = m["ms"] as? Double, ms > 0 { sleep = Task { try? await Task.sleep(for: .milliseconds(Int(ms))); if !Task.isCancelled, alone, owner == .page { stopped = true; player.pause() } } }
        case "settled": holding = false; report()
        default: break
        }
    }

    private func songs(_ m: [String: Any]) -> [Next] {
        (m["items"] as? [[String: String]] ?? []).compactMap { i in Library.shared.song(i["uri"] ?? "").map { Next(qid: i["qid"] ?? "", id: i["id"] ?? "", song: $0) } }
    }

    /// The phone screen showed or hid Saaj.
    func setVisible(_ now: Bool) {
        guard now != visible else { return }
        visible = now
        guard owner == .page else { return }
        if !now {
            holding = player.rate > 0
            last = Heard(qid: holding ? qid : from); replacing = false
            if !holding, let first = standby.first { holding = true; qid = first.qid; trackId = first.id; upNext = Array(standby.dropFirst()); start(first.song, at: 0, play: true); replacing = true; ensure() }
            standby = []
            if holding { link.open() }
        } else if holding {
            send?(["t": "caught", "qid": qid, "ms": ms, "playing": player.rate > 0])
            // If the page cannot reconnect, hand control back anyway.
            Task { try? await Task.sleep(for: .seconds(12)); if visible { holding = false; report() } }
        }
    }

    /// Closing YouTube or SoundCloud can take the phone's sound away from the song that has just taken over, so make sure it is really heard.
    private func ensure() {
        stopped = false; keepAwake()
        starting?.cancel()
        starting = Task {
            var before = -1, stuck = 0
            for _ in 0..<20 {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, holding, !visible, !stopped else { break }
                let now = ms, moving = player.timeControlStatus == .playing && now != before
                note("takeover status=\(player.timeControlStatus.rawValue) rate=\(player.rate) ms=\(now) waiting=\(player.reasonForWaitingToPlay?.rawValue ?? "-")")
                before = now
                if moving { stuck = 0; continue }
                stuck += 1
                // The first look may only be early. After that ask for the sound again, and then open the file afresh.
                if stuck == 2 { player.pause(); resume() } else if stuck > 2, let song = playing { start(song, at: Double(now), play: true) }
            }
            if !Task.isCancelled { starting = nil; changed() }
        }
    }
    private func note(_ s: String) {
        #if DEBUG
        Logger(subsystem: "app.saaj", category: "player").error("SAAJ \(s, privacy: .public)")
        #endif
    }

    // MARK: From the car

    func playInCar(_ list: [Song], from i: Int) {
        guard list.indices.contains(i) else { return }
        if owner == .page, player.rate > 0 { player.pause(); send?(["t": "button", "name": "pause"]) }
        owner = .car; holding = false; carQueue = list; carIndex = i
        start(list[i], at: 0, play: true)
    }

    // MARK: Playback

    private var ms: Int { let t = player.currentTime(); return t.isNumeric ? Int(t.seconds * 1000) : 0 }
    private func resume() {
        stopped = false
        do { try AVAudioSession.sharedInstance().setActive(true) } catch { note("no sound session: \(error.localizedDescription)") }
        player.play()
    }
    private func seek(_ to: Int) { player.seek(to: CMTime(value: CMTimeValue(to), timescale: 1000), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in Task { @MainActor in self?.report(); self?.showNow() } } }

    private func start(_ song: Song, at ms: Double, play: Bool) {
        playing = song; failed = false
        let item = AVPlayerItem(url: song.url)
        itemWatch = item.observe(\.status) { [weak self] i, _ in
            guard i.status == .failed else { return }
            Task { @MainActor in guard let self, self.player.currentItem === i else { return }; self.failed = true; if self.alone { self.advance() } else { self.report() } }
        }
        player.replaceCurrentItem(with: item)
        if ms > 0 { seek(Int(ms)) }
        if play { resume() }
        showNow()
    }

    /// True when the page cannot be relied on to choose the next song.
    private var alone: Bool { owner == .car || !visible || holding }

    private func advance() {
        if owner == .car {
            guard !carQueue.isEmpty else { return }
            carIndex = (carIndex + 1) % carQueue.count; start(carQueue[carIndex], at: 0, play: true)
        } else if !upNext.isEmpty {
            let n = upNext.removeFirst(); qid = n.qid; trackId = n.id; start(n.song, at: 0, play: true); changed()
        } else { stopped = true; player.pause() }
    }

    @objc private func itemEnded(_ n: Notification) {
        guard let item = n.object as? AVPlayerItem, item === player.currentItem else { return }
        if alone { advance() } else { report(ended: true) }
    }

    @objc private func interrupted(_ n: Notification) {
        note("interruption \(n.userInfo ?? [:])")
        guard let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt, AVAudioSession.InterruptionType(rawValue: raw) == .ended else { return }
        let o = AVAudioSession.InterruptionOptions(rawValue: n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
        if o.contains(.shouldResume) { resume() }
    }

    private func button(_ name: String) -> MPRemoteCommandHandlerStatus {
        guard playing != nil else { return .noSuchContent }
        if !alone { send?(["t": "button", "name": name]); return .success }
        switch name {
        case "play": resume()
        case "pause": stopped = true; player.pause()
        case "next": advance()
        default:
            if owner == .car, ms < 4000, carIndex > 0 { carIndex -= 1; start(carQueue[carIndex], at: 0, play: true) } else { seek(0) }
        }
        return .success
    }

    // MARK: The account, while the page is asleep

    private var linked: Bool { holding && !visible && owner == .page && link.ready }

    /// Another device changed something, or the account confirmed what was done here.
    private func follow(_ m: [String: Any]) {
        guard linked, let s = m["state"] as? [String: Any], let queue = s["queue"] as? [[String: Any]], let index = s["index"] as? Int else { return }
        let now = queue.indices.contains(index) ? queue[index] : [:], q = now["qid"] as? String ?? "", id = now["id"] as? String ?? ""
        let active = s["activeId"] as? String, on = s["playing"] as? Bool ?? false, cue = s["cue"] as? Double ?? 0
        let next = Heard(qid: q, playing: on, elsewhere: active != nil && active != link.device, cue: cue), before = last
        note("account q=\(q) id=\(id.prefix(8)) on=\(on) active=\(active ?? "-") me=\(link.device) cue=\(cue) here=\(qid) from=\(from) told=\(told?.qid ?? "-") rate=\(player.rate)")
        if q != from { replacing = false }
        if next.elsewhere { met = true; last = next; told = nil; stopped = true; player.pause(); return }
        if let t = told, Date().timeIntervalSince(t.at) < 4 {
            guard q == t.qid || id == t.id, on == t.playing else { return }
            // A song that was not in the queue gets its place there now.
            qid = q; told = nil; met = true; last = next; plan(queue, index, s); return
        }
        told = nil; met = true; last = next
        // The online player pausing as it closes is not somebody pausing the song that took its place.
        if replacing { tell(); return }
        player.volume = Float((s["volume"] as? Double ?? 100) / 100)
        plan(queue, index, s)
        var at = s["positionMs"] as? Double ?? 0
        if on, !(s["waiting"] as? Bool ?? false), let sent = m["now"] as? Double, let since = s["at"] as? Double { at += max(0, sent - since) }
        if before.elsewhere || (q != before.qid && q != qid) {
            // Another device chose a song. Only files on this phone can play unseen, so anything else gives way to the next one.
            if !on { if let song = local(id) { qid = q; trackId = id; stopped = true; start(song, at: at, play: false) } else { stopped = true; player.pause(); qid = q } }
            else if let song = local(id) { qid = q; trackId = id; start(song, at: at, play: true) }
            else if !upNext.isEmpty { advance() }
            else { stopped = true; player.replaceCurrentItem(with: nil); playing = nil; qid = q; MPNowPlayingInfoCenter.default().nowPlayingInfo = nil }
        } else {
            if let c = before.cue, c != cue, q == qid { seek(Int(at)) }
            // With no device in charge the account only lost touch with this phone for a while; nobody pressed pause.
            if before.playing, !on, active != nil { stopped = true; player.pause() } else if !before.playing, on, player.rate == 0 { resume() }
        }
        tell()
        // The account's clock waits until the phone confirms sound.
        if on, s["waiting"] as? Bool ?? false { say() }
    }

    private var awaiting: Bool { told.map { Date().timeIntervalSince($0.at) < 4 } ?? false }
    private func local(_ id: String) -> Song? { ids[id].flatMap { Library.shared.song($0) } }

    /// The songs that follow, from the queue as it is now, then the files the page picked to carry on with.
    private func plan(_ queue: [[String: Any]], _ index: Int, _ s: [String: Any]) {
        guard queue.indices.contains(index) else { return }
        let mode = s["repeat"] as? String ?? "off"
        let rest = mode == "one" ? Array(repeating: queue[index], count: 20) : Array(queue[(index + 1)...]) + (mode == "all" ? Array(queue[...index]) : [])
        let queued = rest.compactMap { i -> Next? in guard let q = i["qid"] as? String, let id = i["id"] as? String, let song = local(id) else { return nil }; return Next(qid: q, id: id, song: song) }
        let known = Set(queue.compactMap { $0["id"] as? String })
        let more = upNext.filter { $0.qid.hasPrefix("file:") && !known.contains($0.id) }
        upNext = Array(queued.prefix(60)) + more
        // Keep a few songs queued, so other devices can skip ahead too.
        if mode == "off", rest.count < 2, !more.isEmpty, s["playing"] as? Bool ?? false, Date().timeIntervalSince(addedAt) > 5 {
            addedAt = Date()
            link.send(["type": "add", "tracks": more.prefix(5).map { ["id": $0.id, "title": $0.song.title, "artist": $0.song.artist, "durationMs": $0.song.durationMs] as [String: Any] }])
        }
    }

    /// Something changed here: a button on the locked screen, a phone call, headphones, or the next song.
    private func changed() {
        guard linked else { return }
        // iOS lets the app run only a little longer once the music stops, so ask for time to tell the account.
        if player.rate == 0 { keepAwake() }
        settle?.cancel()
        settle = Task { try? await Task.sleep(for: .milliseconds(400)); if !Task.isCancelled { tell() } }
    }
    private func keepAwake() {
        guard extra == .invalid else { return }
        extra = UIApplication.shared.beginBackgroundTask { [weak self] in self?.rest() }
        Task { try? await Task.sleep(for: .seconds(25)); rest() }
    }
    private func rest() { if extra != .invalid { UIApplication.shared.endBackgroundTask(extra); extra = .invalid } }

    /// Brings the account in line with this phone, if they differ.
    private func tell() {
        guard linked, met, !awaiting, !last.elsewhere else { return }
        let on = player.rate > 0
        if let song = playing, qid != last.qid || (on && !last.playing) {
            told = Told(qid: qid, id: trackId, playing: on)
            note("tell here \(qid) on=\(on)")
            link.send(["type": "here", "qid": qid, "ms": ms, "durationMs": song.durationMs, "playing": on, "track": ["id": trackId, "title": song.title, "artist": song.artist, "durationMs": song.durationMs] as [String: Any]])
        } else if !on, last.playing, starting == nil || stopped { note("tell pause"); told = Told(qid: qid, id: trackId, playing: false); link.send(["type": "pause"]) }
    }
    private func say() {
        guard linked, met, !awaiting, qid == last.qid, let song = playing else { return }
        saidAt = Date(); link.send(["type": "report", "qid": qid, "ms": ms, "durationMs": song.durationMs])
    }

    // MARK: Reporting

    private func report(ended: Bool = false) {
        if linked, player.timeControlStatus == .playing, Date().timeIntervalSince(saidAt) > 5 { tell(); say() }
        guard visible, !holding else { return }
        let own = owner == .page && playing != nil
        send?(["t": "state", "turn": turn, "playing": own && player.timeControlStatus == .playing, "buffering": own && player.timeControlStatus == .waitingToPlayAtSpecifiedRate,
               "ms": own ? ms : 0, "durationMs": own ? playing?.durationMs ?? 0 : 0, "ended": own && ended, "error": own && failed])
    }

    private func showNow() {
        guard let s = playing else { return }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: s.title, MPMediaItemPropertyArtist: s.artist, MPMediaItemPropertyAlbumTitle: s.album, MPMediaItemPropertyPlaybackDuration: Double(s.durationMs) / 1000,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: Double(ms) / 1000, MPNowPlayingInfoPropertyPlaybackRate: player.timeControlStatus == .playing ? 1.0 : 0.0,
        ]
    }
}
