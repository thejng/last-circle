package com.lastcircle.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.location.Location
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.Settings
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.android.gms.common.api.ResolvableApiException
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.LocationSettingsRequest
import com.google.android.gms.location.Priority
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import org.json.JSONObject
import java.io.File

/** Shows the live website and gives it the phone features a web page doesn't get: GPS while locked, alerts, Google accounts. */
class MainActivity : ComponentActivity() {
    private val site: Uri = Uri.parse(BuildConfig.SITE)
    private lateinit var root: FrameLayout
    private lateinit var cover: LinearLayout
    private lateinit var coverText: TextView
    private lateinit var retry: Button
    private var web: GameWebView? = null
    private var page: JavaScriptReplyProxy? = null
    private var watching = false
    private var askedLocation = false
    private var failed = false
    private val main = Handler(Looper.getMainLooper())
    // The page stops and restarts GPS in one go when it comes back on screen, so don't react at once.
    private val stopLater = Runnable { GameService.stop(this) }
    // Mobile data comes and goes outdoors, so keep trying while someone is looking.
    private val retryLater = Runnable { if (failed && Session.visible) tryAgain() }
    private val prefs by lazy { getSharedPreferences("app", Context.MODE_PRIVATE) }

    private val askLocation = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (GameService.allowed(this)) startWatching() else { tell("nofix") { put("code", 1) }; explainLocation() }
    }
    private val turnOnLocation = registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { }

    // ---- start and stop ----
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(SystemBarStyle.dark(0), SystemBarStyle.dark(0))
        super.onCreate(savedInstanceState)
        root = FrameLayout(this)
        root.setBackgroundResource(R.color.night)
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, all ->
            val i = all.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            v.setPadding(i.left, i.top, i.right, i.bottom)
            WindowInsetsCompat.CONSUMED
        }
        buildCover()
        setContentView(root)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // Going back must never drop someone out of a game.
                if (Session.game == null && web?.canGoBack() == true) web?.goBack() else moveTaskToBack(true)
            }
        })
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            showCover("Last Circle needs a newer Android System WebView. Update it in the Play Store, then open the app again.")
            return
        }
        Session.onFix = ::sendFix
        openPage(startAddress(intent))
        warnIfKilled()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val link = intent.data ?: return
        if (link.getQueryParameter("room") == null) return
        if (Session.game != null) Toast.makeText(this, "Leave your current room first, then open the invite again.", Toast.LENGTH_LONG).show()
        else web?.loadUrl(startAddress(intent))
    }

    // Only the room code is taken from a link, never the rest of the address.
    private fun startAddress(intent: Intent?): String {
        val room = intent?.data?.takeIf { it.isHierarchical }?.getQueryParameter("room")?.filter(Char::isDigit)?.take(6)
        return if (room.isNullOrEmpty()) "$site/" else "$site/?room=$room"
    }

    override fun onStart() {
        super.onStart()
        Session.visible = true
        if (watching) GameService.start(this)
        if (failed) tryAgain()
        Session.service?.update()
    }

    override fun onStop() {
        super.onStop()
        Session.visible = false
        Session.service?.update()
    }

    override fun onDestroy() {
        if (isFinishing) { GameService.stop(this); inGame(false) }
        Session.onFix = null
        Session.game = null
        main.removeCallbacksAndMessages(null)
        web?.destroy()
        super.onDestroy()
    }

    // ---- the page ----
    @SuppressLint("SetJavaScriptEnabled")
    private fun openPage(address: String) {
        val view = GameWebView(this)
        web = view
        view.setBackgroundColor(getColor(R.color.night))
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            textZoom = 100
            allowFileAccess = false
            allowContentAccess = false
            userAgentString += " LastCircleAndroid/${BuildConfig.VERSION_NAME}"
        }
        // Keep the page running at full priority behind the lock screen.
        view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        val origin = setOf(BuildConfig.SITE)
        WebViewCompat.addWebMessageListener(view, "LastCircleNative", origin) { _, message, _, isMainFrame, reply ->
            if (isMainFrame) { page = reply; message.data?.let { hear(JSONObject(it)) } }
        }
        WebViewCompat.addDocumentStartJavaScript(view, assets.open("shim.js").bufferedReader().use { it.readText() }, origin)
        view.webViewClient = Client()
        root.addView(view, 0, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        showCover("Waking up the server. This can take a minute.")
        view.loadUrl(address)
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val to = request.url
            if (to.scheme == site.scheme && to.authority == site.authority) return false
            open(Intent(Intent.ACTION_VIEW, to))
            return true
        }
        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
            // A new page knows nothing yet. It asks for GPS again as soon as it is back in its room.
            failed = false; page = null; setWatching(false)
        }
        override fun onPageCommitVisible(view: WebView, url: String) { if (!failed) cover.visibility = View.GONE }
        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) { if (request.isForMainFrame) fail(error.description.toString()) }
        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) { if (request.isForMainFrame) fail("error ${response.statusCode}") }
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            root.removeView(view); view.destroy(); web = null; page = null
            openPage("$site/")
            return true
        }
        private fun fail(why: String) {
            failed = true
            showCover("Can't reach the game. Check your internet connection.\n\n$why", true)
            main.removeCallbacks(retryLater)
            main.postDelayed(retryLater, 5000)
        }
    }

    private fun tryAgain() {
        main.removeCallbacks(retryLater)
        showCover("Connecting")
        web?.reload()
    }

    private fun buildCover() {
        val px = resources.displayMetrics.density
        coverText = TextView(this).apply { setTextColor(0xFFF3F7F2.toInt()); textSize = 17f; gravity = Gravity.CENTER }
        retry = Button(this).apply { text = "Try again"; setOnClickListener { tryAgain() } }
        cover = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding((32 * px).toInt(), 0, (32 * px).toInt(), 0)
            setBackgroundResource(R.color.night)
            isClickable = true
            addView(android.widget.ImageView(context).apply { setImageResource(R.drawable.launcher) }, LinearLayout.LayoutParams((200 * px).toInt(), (200 * px).toInt()))
            addView(coverText, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
            addView(retry, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { topMargin = (24 * px).toInt() })
        }
        root.addView(cover, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }
    private fun showCover(line: String, canRetry: Boolean = false) {
        coverText.text = line
        retry.visibility = if (canRetry) View.VISIBLE else View.GONE
        cover.visibility = View.VISIBLE
    }

    // ---- messages from shim.js ----
    private fun hear(m: JSONObject) {
        when (m.getString("type")) {
            "watch" -> if (m.getBoolean("on")) needLocation() else setWatching(false)
            "vibrate" -> vibrate(m.getJSONArray("pattern").let { a -> LongArray(a.length()) { a.getLong(it) } })
            "awake" -> window.run {
                if (m.getBoolean("on")) addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
            "share" -> share(m)
            "signin" -> signIn(m.getInt("id"))
            "game" -> {
                Session.game = Game.from(m)
                web?.keepRunning = Session.game != null
                inGame(Session.game?.playing == true)
                if (Session.game == null) window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                Session.service?.update()
            }
        }
    }
    private fun tell(type: String, fill: JSONObject.() -> Unit) { page?.postMessage(JSONObject().put("type", type).apply(fill).toString()) }

    // ---- location ----
    private fun setWatching(on: Boolean) {
        watching = on
        main.removeCallbacks(stopLater)
        if (!on) main.postDelayed(stopLater, 3000)
    }
    private fun needLocation() {
        if (GameService.allowed(this)) return startWatching()
        if (askedLocation && !shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION)) {
            tell("nofix") { put("code", 1) }
            return explainLocation()
        }
        askedLocation = true
        val ask = mutableListOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        if (Build.VERSION.SDK_INT >= 33) ask += Manifest.permission.POST_NOTIFICATIONS
        askLocation.launch(ask.toTypedArray())
    }
    private fun startWatching() {
        setWatching(true)
        GameService.start(this)
        Session.lastFix?.let { if (System.currentTimeMillis() - it.time < 5000) sendFix(it) }
        val high = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 1500).build()
        LocationServices.getSettingsClient(this)
            .checkLocationSettings(LocationSettingsRequest.Builder().addLocationRequest(high).build())
            .addOnFailureListener(this) { e ->
                tell("nofix") { put("code", 2) }
                if (e is ResolvableApiException && Session.visible) turnOnLocation.launch(IntentSenderRequest.Builder(e.resolution).build())
            }
    }
    private fun sendFix(f: Location) = tell("fix") { put("lat", f.latitude); put("lng", f.longitude); put("acc", f.accuracy.toDouble()); put("at", f.time) }

    private fun explainLocation() {
        if (isFinishing) return
        AlertDialog.Builder(this)
            .setMessage("The game needs your precise location to know if you are inside the circle. In the app settings, open Permissions, then Location, choose \"While using the app\" and turn on precise location.")
            .setPositiveButton("Open settings") { _, _ -> appSettings() }
            .setNegativeButton("Not now", null)
            .show()
    }
    private fun appSettings() = open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))

    // Some phone brands close apps behind the lock screen to save battery. Notice it, and say what helps.
    private fun inGame(on: Boolean) {
        val since = prefs.getLong("game", 0)
        if (on && since == 0L) prefs.edit().putLong("game", System.currentTimeMillis()).apply()
        if (!on && since != 0L) prefs.edit().remove("game").apply()
    }
    private fun warnIfKilled() {
        val since = prefs.getLong("game", 0)
        inGame(false)
        if (since == 0L || System.currentTimeMillis() - since > 2 * 60 * 60_000L) return
        AlertDialog.Builder(this)
            .setMessage("The app closed during your last game. Your phone may have done this to save battery. To stop it, open the app settings, then Battery, and choose \"Unrestricted\" or \"No restrictions\".")
            .setPositiveButton("Open settings") { _, _ -> appSettings() }
            .setNegativeButton("Not now", null)
            .show()
    }

    // ---- phone features ----
    @Suppress("DEPRECATION")
    private fun vibrate(pattern: LongArray) {
        val v = getSystemService(Vibrator::class.java) ?: return
        if (pattern.none { it > 0 }) return v.cancel()
        // Android starts with a pause, the web starts with a buzz.
        val effect = VibrationEffect.createWaveform(longArrayOf(0) + pattern.map { it.coerceIn(0, 5000) }, -1)
        // Marked as an alarm because Android ignores other vibrations from an app that is not on screen.
        if (Build.VERSION.SDK_INT >= 33) v.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_ALARM))
        else v.vibrate(effect, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
    }

    private fun share(m: JSONObject) {
        val send = Intent(Intent.ACTION_SEND)
        if (m.has("data")) {
            val dir = File(cacheDir, "share").apply { mkdirs() }
            val file = File(dir, "last-circle-results.png").apply { writeBytes(Base64.decode(m.getString("data"), Base64.DEFAULT)) }
            send.setType("image/png").putExtra(Intent.EXTRA_STREAM, FileProvider.getUriForFile(this, "$packageName.files", file))
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } else send.setType("text/plain").putExtra(Intent.EXTRA_TEXT, m.getString("text"))
        open(Intent.createChooser(send, null))
    }

    private fun open(intent: Intent) {
        try { startActivity(intent) } catch (e: ActivityNotFoundException) { Toast.makeText(this, "No app can open this.", Toast.LENGTH_SHORT).show() }
    }

    private fun signIn(id: Int) {
        fun fail(code: String) = tell("reply") { put("id", id); put("error", code) }
        val option = GetSignInWithGoogleOption.Builder(BuildConfig.GOOGLE_CLIENT_ID).build()
        CredentialManager.create(this).getCredentialAsync(
            this, GetCredentialRequest.Builder().addCredentialOption(option).build(), CancellationSignal(), ContextCompat.getMainExecutor(this),
            object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
                override fun onResult(result: GetCredentialResponse) {
                    val c = result.credential
                    if (c is CustomCredential && c.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                        tell("reply") { put("id", id); put("value", GoogleIdTokenCredential.createFrom(c.data).idToken) }
                    } else fail("failed")
                }
                override fun onError(e: GetCredentialException) {
                    android.util.Log.w("LastCircle", "Google sign-in: ${e.type} ${e.message}")
                    fail(if (e is GetCredentialCancellationException) "cancelled" else "failed")
                }
            },
        )
    }
}

/** A web view that keeps the game's clocks and connection at full speed while the phone is locked. */
class GameWebView(context: Context) : WebView(context) {
    var keepRunning = false
        set(on) { field = on; if (!on && !Session.visible) super.onWindowVisibilityChanged(View.GONE) }

    override fun onWindowVisibilityChanged(visibility: Int) {
        if (visibility == View.VISIBLE || !keepRunning) super.onWindowVisibilityChanged(visibility)
    }
}
