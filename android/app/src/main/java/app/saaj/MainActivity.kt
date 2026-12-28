package app.saaj

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.SearchManager
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.view.ViewGroup
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executor

class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var link: ListenableFuture<MediaController>
    private val main = Handler(Looper.getMainLooper())
    private val onMain = Executor { main.post(it) }
    private var reply: JavaScriptReplyProxy? = null
    private var startScript: ScriptHandler? = null
    private var turn = 0
    private val prefs by lazy { getSharedPreferences("saaj", MODE_PRIVATE) }
    private val server get() = prefs.getString("server", null) ?: BuildConfig.SERVER
    private val askSongs = registerForActivityResult(ActivityResultContracts.RequestPermission()) { sendFiles() }

    private fun origin(s: String): String? = Uri.parse(s.trim()).let { u -> if (u.host != null && (u.scheme == "https" || (u.scheme == "http" && u.host == "localhost"))) "${u.scheme}://${u.authority}" else null }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        web = WebView(this).apply {
            setBackgroundColor(getColor(R.color.ink))
            settings.javaScriptEnabled = true; settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false // lets another device start music here
            settings.allowFileAccess = false; settings.allowContentAccess = false
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
                    if (!r.isForMainFrame || origin(r.url.toString()) == origin(server)) return false
                    if (r.url.scheme == "https") runCatching { startActivity(Intent(Intent.ACTION_VIEW, r.url)) }
                    return true
                }
                override fun onReceivedError(v: WebView, r: WebResourceRequest, e: WebResourceError) { if (r.isForMainFrame) { v.loadUrl("about:blank"); askServer() } }
            }
        }
        val root = FrameLayout(this).apply { setBackgroundColor(getColor(R.color.ink)); addView(web, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT) }
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, i -> val b = i.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()); v.setPadding(b.left, b.top, b.right, b.bottom); WindowInsetsCompat.CONSUMED }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) { override fun handleOnBackPressed() { web.evaluateJavascript("window.saajBack?.() === true") { if (it != "true") moveTaskToBack(true) } } })

        link = MediaController.Builder(this, SessionToken(this, ComponentName(this, PlaybackService::class.java))).buildAsync()
        link.addListener({ runCatching { link.get() }.getOrNull()?.addListener(object : Player.Listener { override fun onEvents(p: Player, e: Player.Events) = sendState(e.contains(Player.EVENT_PLAYER_ERROR)) }) }, onMain)
        PlaybackService.onButton = { n -> main.post { send(JSONObject().put("t", "button").put("name", n)) } }
        main.post(tick)
        open()
        playSearch(intent)
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); playSearch(intent) }

    /** "Play … on Saaj" said to the phone: plays matching music stored here. */
    private fun playSearch(i: Intent?) {
        if (i?.action != MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH) return
        val q = i.getStringExtra(SearchManager.QUERY) ?: ""
        i.action = null
        link.addListener({ player?.run { setMediaItem(MediaItem.Builder().setRequestMetadata(MediaItem.RequestMetadata.Builder().setSearchQuery(q).build()).build()); prepare(); play() } }, onMain)
    }

    private fun open() {
        val o = origin(server) ?: return askServer()
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            AlertDialog.Builder(this).setMessage("Update Android System WebView in the Play Store, then open Saaj again.").setPositiveButton("Close") { _, _ -> finish() }.setCancelable(false).show(); return
        }
        // Only Saaj's own page can talk to the app; the YouTube and SoundCloud frames inside it cannot.
        startScript?.remove(); runCatching { WebViewCompat.removeWebMessageListener(web, "saajNative") }
        startScript = WebViewCompat.addDocumentStartJavaScript(web, "window.saajShell='android'", setOf(o))
        WebViewCompat.addWebMessageListener(web, "saajNative", setOf(o)) { _, m, _, isMain, r -> if (isMain) { reply = r; m.data?.let { receive(JSONObject(it)) } } }
        web.loadUrl(o)
    }

    private fun askServer() {
        if (isFinishing) return
        val box = EditText(this).apply { setText(server); setSingleLine() }
        AlertDialog.Builder(this).setTitle("Can't reach Saaj").setMessage("Check your connection, or enter the address of your Saaj server. It starts with https://").setView(box).setCancelable(false)
            .setPositiveButton("Connect") { _, _ -> origin(box.text.toString())?.let { prefs.edit().putString("server", it).apply() }; open() }.show()
    }

    private val player get() = if (link.isDone) runCatching { link.get() }.getOrNull() else null
    private fun send(o: JSONObject) { reply?.postMessage(o.toString()) }

    private fun receive(m: JSONObject) {
        when (m.getString("t")) {
            "list" -> sendFiles()
            "pick" -> if (Songs.allowed(this)) sendFiles() else askSongs.launch(Songs.permission)
            "load" -> link.addListener({ player?.run {
                turn = m.getInt("turn")
                val going = PlaybackService.alone != null && mine() && currentMediaItem?.mediaId == "$FROM_APP|${m.getString("uri")}"
                PlaybackService.alone = null
                // The page has caught up with the song that kept playing while the screen was closed, so leave it running.
                if (going) { removeMediaItems(currentMediaItemIndex + 1, mediaItemCount); removeMediaItems(0, currentMediaItemIndex); if (!m.getBoolean("play")) pause(); sendState(); return@run }
                setMediaItem(MediaItem.Builder().setMediaId("$FROM_APP|${m.getString("uri")}").build(), m.getLong("ms")); prepare(); playWhenReady = m.getBoolean("play")
            } }, onMain)
            "upnext" -> { val a = m.getJSONArray("items"); PlaybackService.current = m.getString("qid"); PlaybackService.upNext = (0 until a.length()).map { a.getJSONObject(it).run { getString("qid") to getString("uri") } } }
            "ready" -> link.addListener({ val ids = PlaybackService.alone; val p = player
                if (ids != null && p != null && mine()) send(JSONObject().put("t", "caught").put("qid", ids[p.currentMediaItem!!.mediaId.substringAfter('|')] ?: "").put("ms", p.currentPosition).put("playing", p.isPlaying)) }, onMain)
            "sleep" -> PlaybackService.sleepAt = m.getLong("ms").let { if (it > 0) System.currentTimeMillis() + it else 0 }
            "settled" -> PlaybackService.alone = null
            "play" -> if (mine()) player?.play()
            "pause" -> if (mine()) player?.pause()
            "seek" -> if (mine()) player?.seekTo(m.getLong("ms"))
            "volume" -> player?.volume = m.getInt("value") / 100f
        }
    }
    /** False once something was picked in the car, which then has its own queue. */
    private fun mine() = player?.currentMediaItem?.mediaId?.startsWith("$FROM_APP|") == true

    private fun sendFiles() {
        if (!Songs.allowed(this)) return send(JSONObject().put("t", "files").put("files", JSONObject.NULL))
        Thread {
            val list = JSONArray(); Songs.all(this).forEach { list.put(JSONObject().put("key", it.key).put("title", it.title).put("artist", it.artist).put("genre", it.genre).put("durationMs", it.durationMs).put("uri", it.uri.toString())) }
            main.post { send(JSONObject().put("t", "files").put("files", list)) }
        }.start()
    }

    private fun sendState(failed: Boolean = false) {
        val p = player ?: return; val own = mine()
        send(JSONObject().put("t", "state").put("turn", turn).put("playing", own && p.isPlaying).put("buffering", own && p.playWhenReady && p.playbackState == Player.STATE_BUFFERING)
            .put("ms", if (own) p.currentPosition else 0).put("durationMs", if (own) p.duration.coerceAtLeast(0) else 0).put("ended", own && p.playbackState == Player.STATE_ENDED).put("error", own && failed))
    }
    private val tick = object : Runnable { override fun run() { if (player?.isPlaying == true && mine()) sendState(); main.postDelayed(this, 1000) } }

    override fun onDestroy() { main.removeCallbacks(tick); PlaybackService.onButton = null; MediaController.releaseFuture(link); web.destroy(); super.onDestroy() }
}
