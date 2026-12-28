package app.saaj

import android.app.PendingIntent
import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionError
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import java.util.concurrent.Executors

/** Songs loaded by the app's own screen start with this; anything else was picked in the car. */
const val FROM_APP = "app"

/** Plays the phone's own music with the screen off, on the lock screen, over Bluetooth and in Android Auto. */
@OptIn(UnstableApi::class)
class PlaybackService : MediaLibraryService() {
    companion object { /** Next and previous belong to the shared queue while the app is in charge. */ var onButton: ((String) -> Unit)? = null
        /** The listener's files that follow the current one, as (queue id, address), kept in case the app's screen is closed. */
        var current = ""; var upNext: List<Pair<String, String>> = emptyList()
        /** Queue ids by address while the music carries on without the app's screen, or null while the screen is in charge. */
        var alone: Map<String, String>? = null
        /** When the sleep timer ends, or 0. The page keeps it while open; this covers the time it is closed. */
        var sleepAt = 0L
    }

    private lateinit var session: MediaLibrarySession
    private val io = MoreExecutors.listeningDecorator(Executors.newSingleThreadExecutor())

    private class QueuePlayer(player: Player) : ForwardingSimpleBasePlayer(player) {
        private fun byApp() = onButton != null && player.currentMediaItem?.mediaId?.startsWith("$FROM_APP|") == true
        override fun getState(): State {
            val s = super.getState()
            if (!byApp()) return s
            return s.buildUpon().setAvailableCommands(s.availableCommands.buildUpon().addAll(Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM).build()).build()
        }
        override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> {
            if (byApp()) when (seekCommand) {
                Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> { onButton?.invoke("next"); return Futures.immediateVoidFuture() }
                Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> { onButton?.invoke("prev"); return Futures.immediateVoidFuture() }
            }
            return super.handleSeek(mediaItemIndex, positionMs, seekCommand)
        }
    }

    override fun onCreate() {
        super.onCreate()
        val exo = ExoPlayer.Builder(this)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
            .setHandleAudioBecomingNoisy(true).setWakeMode(C.WAKE_MODE_LOCAL).build()
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        session = MediaLibrarySession.Builder(this, QueuePlayer(exo), Browse()).setSessionActivity(open).build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo) = session
    override fun onTaskRemoved(rootIntent: Intent?) {
        val p = session.player
        if (!p.isPlaying) { p.stop(); return stopSelf() }
        val now = p.currentMediaItem?.mediaId ?: return
        if (!now.startsWith("$FROM_APP|") || alone != null) return
        // The page is gone, so play through the songs it had lined up.
        val next = upNext; alone = mapOf(now.substringAfter('|') to current) + next.associate { it.second to it.first }; onButton = null
        val main = Handler(Looper.getMainLooper())
        if (sleepAt > 0) main.postDelayed({ if (alone != null) p.pause() }, (sleepAt - System.currentTimeMillis()).coerceAtLeast(0))
        io.execute {
            val all = Songs.all(this).associateBy { it.uri.toString() }; val items = next.mapNotNull { all[it.second] }.map { Songs.item(it, FROM_APP) }
            main.post { if (alone != null) p.addMediaItems(items) }
        }
    }
    override fun onDestroy() { alone = null; session.player.release(); session.release(); io.shutdown(); super.onDestroy() }

    private inner class Browse : MediaLibrarySession.Callback {
        private val cars = setOf(packageName, "com.google.android.projection.gearhead", "com.google.android.googlequicksearchbox", "com.google.android.carassistant", "com.google.android.embedded.projection")

        override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult =
            if (controller.isTrusted || controller.packageName in cars) super.onConnect(session, controller) else MediaSession.ConnectionResult.reject()

        override fun onGetLibraryRoot(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, params: LibraryParams?) =
            Futures.immediateFuture(LibraryResult.ofItem(Songs.folder("root", "Saaj"), params))

        override fun onGetChildren(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, parentId: String, page: Int, pageSize: Int, params: LibraryParams?): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> = io.submit<LibraryResult<ImmutableList<MediaItem>>> {
            val all = Songs.all(this@PlaybackService)
            val list = when {
                parentId == "root" -> listOf(Songs.folder("songs", "Songs"), Songs.folder("artists", "Artists"), Songs.folder("albums", "Albums"), Songs.folder("shuffle", "Shuffled"))
                parentId == "artists" -> all.groupBy { it.artist }.toSortedMap(String.CASE_INSENSITIVE_ORDER).map { (a, s) -> Songs.folder("artist:$a", a, count(s.size)) }
                parentId == "albums" -> all.filter { it.album.isNotBlank() }.groupBy { it.album }.toSortedMap(String.CASE_INSENSITIVE_ORDER).map { (a, s) -> Songs.folder("album:$a", a, s.first().artist) }
                else -> list(all, parentId).map { Songs.item(it, parentId) }
            }
            LibraryResult.ofItemList(ImmutableList.copyOf(list.drop(page * pageSize).take(pageSize)), params)
        }

        override fun onGetItem(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, mediaId: String): ListenableFuture<LibraryResult<MediaItem>> = io.submit<LibraryResult<MediaItem>> {
            find(Songs.all(this@PlaybackService), mediaId)?.let { LibraryResult.ofItem(Songs.item(it, mediaId.substringBeforeLast('|')), null) } ?: LibraryResult.ofError(SessionError.ERROR_BAD_VALUE)
        }

        override fun onSearch(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, query: String, params: LibraryParams?): ListenableFuture<LibraryResult<Void>> = io.submit<LibraryResult<Void>> {
            session.notifySearchResultChanged(browser, query, search(Songs.all(this@PlaybackService), query).size, params); LibraryResult.ofVoid()
        }
        override fun onGetSearchResult(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, query: String, page: Int, pageSize: Int, params: LibraryParams?): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> = io.submit<LibraryResult<ImmutableList<MediaItem>>> {
            LibraryResult.ofItemList(ImmutableList.copyOf(search(Songs.all(this@PlaybackService), query).drop(page * pageSize).take(pageSize).map { Songs.item(it, "search:$query") }), params)
        }

        /** Controllers only send ids. Turn them back into songs from this phone's library, and nothing else. */
        override fun onSetMediaItems(mediaSession: MediaSession, controller: MediaSession.ControllerInfo, mediaItems: MutableList<MediaItem>, startIndex: Int, startPositionMs: Long): ListenableFuture<MediaSession.MediaItemsWithStartPosition> = io.submit<MediaSession.MediaItemsWithStartPosition> {
            val all = Songs.all(this@PlaybackService); val first = mediaItems.firstOrNull(); val spoken = first?.requestMetadata?.searchQuery; val from = first?.mediaId?.substringBeforeLast('|') ?: ""
            when {
                spoken != null -> search(all, spoken).ifEmpty { all.shuffled() }.map { Songs.item(it, "search:$spoken") }.let { MediaSession.MediaItemsWithStartPosition(it, 0, 0) }
                mediaItems.size == 1 && from != FROM_APP -> {
                    val picked = find(all, first!!.mediaId); val rest = list(all, from)
                    val queue = if (from == "shuffle") listOfNotNull(picked) + rest.filter { it != picked } else rest
                    MediaSession.MediaItemsWithStartPosition(queue.map { Songs.item(it, from) }, queue.indexOf(picked).coerceAtLeast(0), startPositionMs)
                }
                else -> MediaSession.MediaItemsWithStartPosition(mediaItems.mapNotNull { m -> find(all, m.mediaId)?.let { Songs.item(it, FROM_APP) } }, startIndex, startPositionMs)
            }
        }
        override fun onAddMediaItems(mediaSession: MediaSession, controller: MediaSession.ControllerInfo, mediaItems: MutableList<MediaItem>): ListenableFuture<MutableList<MediaItem>> = io.submit<MutableList<MediaItem>> {
            val all = Songs.all(this@PlaybackService); mediaItems.mapNotNull { m -> find(all, m.mediaId)?.let { Songs.item(it, m.mediaId.substringBeforeLast('|')) } }.toMutableList()
        }

        private fun count(n: Int) = if (n == 1) "1 song" else "$n songs"
        private fun find(all: List<Song>, id: String) = id.substringAfterLast('|').let { u -> all.find { it.uri.toString() == u } }
        private fun search(all: List<Song>, q: String) = q.lowercase().split(' ').filter { it.isNotBlank() }.let { w -> all.filter { s -> w.all { "${s.title} ${s.artist} ${s.album}".lowercase().contains(it) } } }
        private fun list(all: List<Song>, id: String) = when {
            id == "shuffle" -> all.shuffled()
            id.startsWith("artist:") -> all.filter { it.artist == id.removePrefix("artist:") }
            id.startsWith("album:") -> all.filter { it.album == id.removePrefix("album:") }
            id.startsWith("search:") -> search(all, id.removePrefix("search:"))
            else -> all
        }
    }
}
