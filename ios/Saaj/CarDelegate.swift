import CarPlay

/// Saaj in the car. Apple draws these screens; Saaj supplies the lists.
final class CarDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
    private var car: CPInterfaceController?

    func templateApplicationScene(_ s: CPTemplateApplicationScene, didConnect c: CPInterfaceController) {
        car = c
        Task { let songs = await Library.shared.scan(); show(songs) }
    }
    func templateApplicationScene(_ s: CPTemplateApplicationScene, didDisconnectInterfaceController c: CPInterfaceController) { car = nil }

    private func show(_ songs: [Song]) {
        let all = list("Songs", songs, icon: "music.note")
        let artists = groups("Artists", songs, by: \.artist, icon: "music.microphone")
        let albums = groups("Albums", songs.filter { !$0.album.isEmpty }, by: \.album, icon: "square.stack")
        car?.setRootTemplate(CPTabBarTemplate(templates: [all, artists, albums]), animated: false, completion: nil)
    }

    private func list(_ title: String, _ songs: [Song], icon: String? = nil) -> CPListTemplate {
        var rows: [CPListItem] = []
        let max = Swift.max(1, CPListTemplate.maximumItemCount - 1)
        if songs.count > 1 {
            let mix = CPListItem(text: "Shuffle", detailText: "\(songs.count) songs", image: UIImage(systemName: "shuffle"))
            mix.handler = { [weak self] _, done in self?.play(songs.shuffled(), 0); done() }
            rows.append(mix)
        }
        for (i, s) in songs.prefix(max).enumerated() {
            let row = CPListItem(text: s.title, detailText: s.artist)
            row.handler = { [weak self] _, done in self?.play(songs, i); done() }
            rows.append(row)
        }
        return template(title, rows, icon)
    }

    private func groups(_ title: String, _ songs: [Song], by key: KeyPath<Song, String>, icon: String) -> CPListTemplate {
        let sorted = Dictionary(grouping: songs, by: { $0[keyPath: key] }).sorted { $0.key.localizedCaseInsensitiveCompare($1.key) == .orderedAscending }
        let rows = sorted.prefix(CPListTemplate.maximumItemCount).map { name, group in
            let row = CPListItem(text: name, detailText: group.count == 1 ? "1 song" : "\(group.count) songs")
            row.accessoryType = .disclosureIndicator
            row.handler = { [weak self] _, done in
                guard let self else { return done() }
                self.car?.pushTemplate(self.list(name, group), animated: true) { _, _ in done() }
            }
            return row
        }
        return template(title, rows, icon)
    }

    private func template(_ title: String, _ rows: [CPListItem], _ icon: String?) -> CPListTemplate {
        let t = CPListTemplate(title: title, sections: [CPListSection(items: rows)])
        t.emptyViewTitleVariants = ["No music yet"]; t.emptyViewSubtitleVariants = ["Add songs in Saaj on your iPhone, under Library, My files."]
        if let icon { t.tabTitle = title; t.tabImage = UIImage(systemName: icon) }
        return t
    }

    private func play(_ songs: [Song], _ i: Int) {
        PlayerCore.shared.playInCar(songs, from: i)
        guard let car, car.topTemplate !== CPNowPlayingTemplate.shared else { return }
        car.pushTemplate(CPNowPlayingTemplate.shared, animated: true, completion: nil)
    }
}
