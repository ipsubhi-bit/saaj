package app.saaj

import android.content.ComponentName
import android.media.browse.MediaBrowser
import android.media.session.MediaController
import android.media.session.PlaybackState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit

/** Browses and plays through the same Android interface that Android Auto uses. Needs at least two songs on the device. */
@RunWith(AndroidJUnit4::class)
class CarTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private fun <T : Any> wait(start: (ArrayBlockingQueue<T>) -> Unit): T { val q = ArrayBlockingQueue<T>(4); inst.runOnMainSync { start(q) }; return q.poll(15, TimeUnit.SECONDS) ?: error("No answer from Saaj") }

    @Test fun browseAndPlay() {
        val c = inst.targetContext
        inst.uiAutomation.grantRuntimePermission(c.packageName, Songs.permission)
        lateinit var b: MediaBrowser
        assertTrue(wait<Boolean> { q -> b = MediaBrowser(c, ComponentName(c, PlaybackService::class.java), object : MediaBrowser.ConnectionCallback() { override fun onConnected() { q.add(true) }; override fun onConnectionFailed() { q.add(false) } }, null); b.connect() })
        fun children(id: String) = wait<List<MediaBrowser.MediaItem>> { q -> b.subscribe(id, object : MediaBrowser.SubscriptionCallback() { override fun onChildrenLoaded(p: String, l: MutableList<MediaBrowser.MediaItem>) { q.add(l) } }) }

        assertEquals(listOf("Songs", "Artists", "Albums", "Shuffled"), children(b.root).map { it.description.title.toString() })
        val songs = children("songs"); assertTrue(songs.size >= 2 && songs.all { it.isPlayable })
        assertTrue(children("artists").isNotEmpty())

        val m = MediaController(c, b.sessionToken)
        fun until(what: String, ok: () -> Boolean) { repeat(60) { if (ok()) return; Thread.sleep(200) }; error(what) }
        fun on(title: CharSequence?) = m.playbackState?.state == PlaybackState.STATE_PLAYING && m.metadata?.description?.title.toString() == title.toString()
        m.transportControls.playFromMediaId(songs[0].mediaId, null); until("Picked song did not play") { on(songs[0].description.title) }
        m.transportControls.skipToNext(); until("Next did not play the rest of the list") { on(songs[1].description.title) }
        m.transportControls.playFromSearch(songs[0].description.title.toString(), null); until("Voice search did not play") { on(songs[0].description.title) }
        m.transportControls.pause(); until("Pause did not work") { m.playbackState?.state == PlaybackState.STATE_PAUSED }
        inst.runOnMainSync { b.disconnect() }
    }
}
