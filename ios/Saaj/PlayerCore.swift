import AVFoundation
import MediaPlayer
import UIKit

/// Plays the listener's own files: with the screen locked, from headphones and in the car.
/// While Saaj is on screen the shared queue is in charge. Once it is hidden, iOS may freeze the page, so this carries on alone and reports back afterwards.
@MainActor final class PlayerCore: NSObject {
    static let shared = PlayerCore()
    struct Next { let qid: String; let song: Song }
    private enum Owner { case page, car }

    var send: (([String: Any]) -> Void)?
    private let player = AVPlayer()
    private var owner = Owner.page, turn = 0, playing: Song?, qid = "", upNext: [Next] = [], standby: [Next] = [], carQueue: [Song] = [], carIndex = 0
    private var visible = true, holding = false, failed = false, watches: [NSKeyValueObservation] = [], itemWatch: NSKeyValueObservation?, sleep: Task<Void, Never>?

    override private init() {
        super.init()
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
        player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 1), queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.report() } }
        watches = [player.observe(\.timeControlStatus) { [weak self] _, _ in Task { @MainActor in self?.report(); self?.showNow() } }]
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
        switch m["t"] as? String {
        case "load":
            guard let uri = m["uri"] as? String, let song = Library.shared.song(uri) else { return }
            turn = m["turn"] as? Int ?? 0
            // The page has caught up with the song already playing here, so leave it running.
            if holding, song == playing { holding = false; report(); return }
            holding = false; owner = .page
            start(song, at: m["ms"] as? Double ?? 0, play: m["play"] as? Bool ?? false)
        case "play": if owner == .page, !holding { resume() }
        case "pause": if owner == .page, !holding { player.pause() }
        case "seek": if owner == .page, !holding, let ms = m["ms"] as? Double { seek(Int(ms)) }
        case "volume": player.volume = Float((m["value"] as? Double ?? 100) / 100)
        case "upnext":
            qid = m["qid"] as? String ?? ""
            upNext = songs(m)
        // Songs to start if Saaj is hidden while the page plays something that has to stay on screen. Empty when there is none.
        case "standby": standby = songs(m)
        // The page keeps this timer too; here it covers the time the page is frozen.
        case "sleep":
            sleep?.cancel(); sleep = nil
            if let ms = m["ms"] as? Double, ms > 0 { sleep = Task { try? await Task.sleep(for: .milliseconds(Int(ms))); if !Task.isCancelled, alone, owner == .page { player.pause() } } }
        case "settled": holding = false; report()
        default: break
        }
    }

    private func songs(_ m: [String: Any]) -> [Next] {
        (m["items"] as? [[String: String]] ?? []).compactMap { i in Library.shared.song(i["uri"] ?? "").map { Next(qid: i["qid"] ?? "", song: $0) } }
    }

    /// The phone screen showed or hid Saaj.
    func setVisible(_ now: Bool) {
        guard now != visible else { return }
        visible = now
        guard owner == .page else { return }
        if !now {
            holding = player.rate > 0
            if !holding, let first = standby.first { holding = true; qid = first.qid; upNext = Array(standby.dropFirst()); start(first.song, at: 0, play: true) }
            standby = []
        } else if holding {
            send?(["t": "caught", "qid": qid, "ms": ms, "playing": player.rate > 0])
            // If the page cannot reconnect, hand control back anyway.
            Task { try? await Task.sleep(for: .seconds(12)); if visible { holding = false; report() } }
        }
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
    private func resume() { try? AVAudioSession.sharedInstance().setActive(true); player.play() }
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
            let n = upNext.removeFirst(); qid = n.qid; start(n.song, at: 0, play: true)
        } else { player.pause() }
    }

    @objc private func itemEnded(_ n: Notification) {
        guard let item = n.object as? AVPlayerItem, item === player.currentItem else { return }
        if alone { advance() } else { report(ended: true) }
    }

    @objc private func interrupted(_ n: Notification) {
        guard let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt, AVAudioSession.InterruptionType(rawValue: raw) == .ended else { return }
        let o = AVAudioSession.InterruptionOptions(rawValue: n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
        if o.contains(.shouldResume) { resume() }
    }

    private func button(_ name: String) -> MPRemoteCommandHandlerStatus {
        guard playing != nil else { return .noSuchContent }
        if !alone { send?(["t": "button", "name": name]); return .success }
        switch name {
        case "play": resume()
        case "pause": player.pause()
        case "next": advance()
        default:
            if owner == .car, ms < 4000, carIndex > 0 { carIndex -= 1; start(carQueue[carIndex], at: 0, play: true) } else { seek(0) }
        }
        return .success
    }

    // MARK: Reporting

    private func report(ended: Bool = false) {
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
