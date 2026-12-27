package app.saaj

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata

data class Song(val uri: Uri, val title: String, val artist: String, val album: String, val durationMs: Long, val size: Long, val genre: String) {
    /** Must match the Windows app, so one song on two devices counts as one song. */
    val key get() = "$title|$artist|${Math.round(durationMs / 1000.0)}|$size"
}

/** Music stored on this phone. */
object Songs {
    val permission = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_AUDIO else Manifest.permission.READ_EXTERNAL_STORAGE
    fun allowed(c: Context) = c.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    fun all(c: Context): List<Song> {
        if (!allowed(c)) return emptyList()
        val m = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
        val cols = mutableListOf(MediaStore.Audio.Media._ID, MediaStore.Audio.Media.TITLE, MediaStore.Audio.Media.ARTIST, MediaStore.Audio.Media.ALBUM, MediaStore.Audio.Media.DURATION, MediaStore.Audio.Media.SIZE)
        if (Build.VERSION.SDK_INT >= 30) cols += MediaStore.Audio.Media.GENRE
        val out = mutableListOf<Song>()
        c.contentResolver.query(m, cols.toTypedArray(), "${MediaStore.Audio.Media.IS_MUSIC}!=0 AND ${MediaStore.Audio.Media.DURATION}>30000", null, "${MediaStore.Audio.Media.TITLE} COLLATE NOCASE")?.use { q ->
            while (q.moveToNext()) {
                val artist = q.getString(2)?.takeIf { it != MediaStore.UNKNOWN_STRING } ?: "Unknown artist"
                out += Song(ContentUris.withAppendedId(m, q.getLong(0)), q.getString(1) ?: "Untitled", artist, q.getString(3) ?: "", q.getLong(4), q.getLong(5), if (cols.size > 6) q.getString(6) ?: "" else "")
            }
        }
        return out
    }

    /** `from` remembers which list a song was picked in, so the rest of that list plays after it. */
    fun item(s: Song, from: String): MediaItem = MediaItem.Builder().setMediaId("$from|${s.uri}").setUri(s.uri).setMediaMetadata(
        MediaMetadata.Builder().setTitle(s.title).setArtist(s.artist).setAlbumTitle(s.album).setDurationMs(s.durationMs).setIsPlayable(true).setIsBrowsable(false).setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC).build()
    ).build()

    fun folder(id: String, title: String, subtitle: String? = null): MediaItem = MediaItem.Builder().setMediaId(id).setMediaMetadata(
        MediaMetadata.Builder().setTitle(title).setSubtitle(subtitle).setIsPlayable(false).setIsBrowsable(true).setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED).build()
    ).build()
}
