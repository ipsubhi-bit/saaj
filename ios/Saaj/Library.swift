import AVFoundation

struct Song: Equatable {
    let name: String // path inside the app's Documents folder
    let url: URL
    let title, artist, album, genre: String
    let durationMs, size: Int
    var uri: String { "saaj-ios:" + name }
    /// Must match the Windows and Android apps, so one song on two devices counts as one song.
    var key: String { "\(title)|\(artist)|\(Int((Double(durationMs) / 1000).rounded()))|\(size)" }
}

/// Music the listener has copied into Saaj, from the Files app or a computer.
@MainActor final class Library {
    static let shared = Library()
    private(set) var songs: [Song] = [] { didSet { byUri = Dictionary(songs.map { ($0.uri, $0) }, uniquingKeysWith: { a, _ in a }) } }
    private var byUri: [String: Song] = [:]
    private var cache: [String: Song] = [:]
    private static let types: Set<String> = ["mp3", "m4a", "aac", "flac", "wav", "aif", "aiff", "caf"]
    private let folder = URL.documentsDirectory.resolvingSymlinksInPath()

    func song(_ uri: String) -> Song? { byUri[uri] }

    func scan() async -> [Song] {
        var found: [Song] = [], next: [String: Song] = [:]
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
        let files = (FileManager.default.enumerator(at: folder, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles])?.allObjects as? [URL]) ?? []
        for raw in files where Self.types.contains(raw.pathExtension.lowercased()) {
            let url = raw.resolvingSymlinksInPath()
            guard let v = try? url.resourceValues(forKeys: Set(keys)), let size = v.fileSize, url.path.hasPrefix(folder.path) else { continue }
            let name = String(url.path.dropFirst(folder.path.count + 1)), tag = "\(name)|\(size)|\(v.contentModificationDate?.timeIntervalSince1970 ?? 0)"
            guard let song = await read(url, name, size, tag) else { continue }
            next[tag] = song; found.append(song)
        }
        cache = next
        songs = found.sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
        return songs
    }

    private func read(_ url: URL, _ name: String, _ size: Int, _ tag: String) async -> Song? {
        if let s = cache[tag] { return s }
        let asset = AVURLAsset(url: url)
        guard let length = try? await asset.load(.duration), length.isNumeric else { return nil }
        let meta = (try? await asset.load(.metadata)) ?? []
        func text(_ ids: [AVMetadataIdentifier]) async -> String {
            for id in ids {
                if let item = AVMetadataItem.metadataItems(from: meta, filteredByIdentifier: id).first, let s = try? await item.load(.stringValue), !s.isEmpty { return s }
            }
            return ""
        }
        let title = await text([.commonIdentifierTitle]), artist = await text([.commonIdentifierArtist])
        return Song(name: name, url: url, title: title.isEmpty ? url.deletingPathExtension().lastPathComponent : title, artist: artist.isEmpty ? "Unknown artist" : artist,
                    album: await text([.commonIdentifierAlbumName]), genre: await text([.iTunesMetadataUserGenre, .id3MetadataContentType]), durationMs: Int((length.seconds * 1000).rounded()), size: size)
    }

    /// Copies picked files in, keeping any file that is already there.
    func add(_ urls: [URL]) {
        for u in urls {
            let access = u.startAccessingSecurityScopedResource()
            defer { if access { u.stopAccessingSecurityScopedResource() } }
            let to = folder.appendingPathComponent(u.lastPathComponent)
            if !FileManager.default.fileExists(atPath: to.path) { try? FileManager.default.copyItem(at: u, to: to) }
        }
    }
}
