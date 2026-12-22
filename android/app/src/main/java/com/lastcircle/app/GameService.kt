package com.lastcircle.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.location.LocationListenerCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority

/** Reads GPS while the player is in a room, also with the phone locked, and shows the match as a notification. */
class GameService : Service() {
    private lateinit var fused: FusedLocationProviderClient
    private lateinit var locations: LocationManager
    private lateinit var notes: NotificationManager
    private var wake: PowerManager.WakeLock? = null
    private var shown: Game? = null
    private val main = Handler(Looper.getMainLooper())
    private val idleStop = Runnable { stopSelf() }
    private val callback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            fusedAt = SystemClock.elapsedRealtime()
            deliver(result.lastLocation ?: return, "fused")
        }
    }
    // Google Play services gives the best positions but can go quiet, so the phone's own GPS fills any silence.
    private val gps = LocationListenerCompat { fix -> if (SystemClock.elapsedRealtime() - fusedAt > QUIET_MS) deliver(fix, "gps") }
    private var fusedAt = 0L
    private var fixAt = 0L
    private val watchdog = object : Runnable {
        override fun run() {
            if (SystemClock.elapsedRealtime() - maxOf(fusedAt, fixAt) > STALLED_MS) listen()
            main.postDelayed(this, STALLED_MS)
        }
    }

    private fun deliver(fix: Location, from: String) {
        fixAt = SystemClock.elapsedRealtime()
        if (BuildConfig.DEBUG) android.util.Log.d("LastCircle", "fix ${fix.latitude} from $from")
        Session.lastFix = fix
        Session.onFix?.invoke(fix)
    }

    @SuppressLint("MissingPermission") // checked in start()
    private fun listen() {
        if (BuildConfig.DEBUG) android.util.Log.d("LastCircle", "listening for positions")
        silence()
        val every = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 1500).setMinUpdateIntervalMillis(1000).build()
        try {
            fused.requestLocationUpdates(every, callback, Looper.getMainLooper())
            if (LocationManager.GPS_PROVIDER in locations.allProviders) {
                locations.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1500, 0f, gps, Looper.getMainLooper())
            }
        } catch (e: SecurityException) { stopSelf() } // permission taken away during the match
    }
    private fun silence() {
        fused.removeLocationUpdates(callback)
        locations.removeUpdates(gps)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        fused = LocationServices.getFusedLocationProviderClient(this)
        locations = getSystemService(LocationManager::class.java)
        notes = getSystemService(NotificationManager::class.java)
        notes.createNotificationChannel(NotificationChannel(MATCH, "Match in progress", NotificationManager.IMPORTANCE_LOW))
        // Silent on purpose: a sound would give a hiding player away. The game page does the vibrating.
        notes.createNotificationChannel(
            NotificationChannel(ALERTS, "Match alerts", NotificationManager.IMPORTANCE_HIGH).apply { setSound(null, null) },
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            ServiceCompat.startForeground(this, MATCH_ID, matchNote(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        } catch (e: RuntimeException) { // permission taken away, or Android no longer counts the app as open
            stopSelf()
            return START_NOT_STICKY
        }
        if (Session.service == null) {
            Session.service = this
            listen()
            main.postDelayed(watchdog, STALLED_MS)
        }
        update()
        return START_NOT_STICKY
    }

    /** Called when the match changes, and when the app goes to or leaves the screen. */
    fun update() {
        val game = Session.game
        holdCpu(game?.playing == true)
        main.removeCallbacks(idleStop)
        // Outside a match nobody needs a locked phone's position for long.
        if (!Session.visible && game?.playing != true) main.postDelayed(idleStop, IDLE_MS)
        notes.notify(MATCH_ID, matchNote())
        alerts(shown, game)
        shown = game
    }

    @SuppressLint("WakelockTimeout")
    private fun holdCpu(on: Boolean) {
        if (on && wake == null) {
            wake = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "lastcircle:match").apply { acquire(3 * 60 * 60_000L) }
        } else if (!on) {
            wake?.let { if (it.isHeld) it.release() }
            wake = null
        }
    }

    private fun base(channel: String): NotificationCompat.Builder {
        val open = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return NotificationCompat.Builder(this, channel)
            .setSmallIcon(R.drawable.ic_note)
            .setColor(0xFFFF4A3D.toInt())
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
    }

    private fun matchNote(): Notification {
        val g = Session.game
        val role = when { g == null -> ""; g.out -> "You are out"; g.role == "seeker" -> "You are a seeker"; else -> "You are a hider" }
        val (title, line) = when {
            g == null || g.phase == "lobby" -> "In a room" to "Sharing your location with the game until you leave."
            g.phase == "ended" -> "Game over" to "Tap to see the results."
            g.paused != null -> "Game stopped by ${g.paused}" to "Tap for details."
            g.zone == "hiding" -> "Time left to hide" to role
            g.zone == "hold" -> "Zone shrinks in" to role
            g.zone == "shrink" -> "Zone is shrinking" to role
            else -> "Last zone" to role
        }
        val n = base(MATCH).setContentTitle(title).setContentText(line).setOngoing(true).setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        if (g?.playing == true && g.until != null) n.setWhen(g.until).setUsesChronometer(true).setChronometerCountDown(true)
        else n.setShowWhen(false)
        return n.build()
    }

    /** Things a player must notice with the phone in a pocket. */
    private fun alerts(was: Game?, now: Game?) {
        if (Session.visible || now == null) { notes.cancel(ALERT_ID); return }
        val (title, line, until) = when {
            now.paused != null && was?.paused == null -> Triple("Emergency stop", "${now.paused} stopped the game. Check on them.", null)
            now.claim != null && was?.claim == null -> Triple("${now.claim} says they caught you", "Open the game and answer. No answer counts as caught.", null)
            now.outside != null && was?.outside == null -> Triple("You are outside the circle", "Get back in before time runs out.", now.outside)
            now.out && was?.out == false -> Triple("You are out", now.reason ?: "", null)
            now.phase == "seeking" && was?.phase == "hiding" -> Triple(if (now.role == "seeker") "Go find them" else "Seekers are out", "", null)
            now.flash && was?.flash == false -> Triple("Seekers can see you", "For 10 seconds.", null)
            now.zone == "shrink" && was?.zone == "hold" -> Triple("Zone is shrinking", "Get to the dashed circle.", null)
            now.phase == "ended" && was?.playing == true ->
                Triple(when (now.winner) { "hiders" -> "Hiders win"; "seekers" -> "Seekers win"; else -> "Game over" }, "Tap to see the results.", null)
            else -> {
                // Take down a warning that no longer applies.
                if ((was?.claim != null && now.claim == null) || (was?.outside != null && now.outside == null)) notes.cancel(ALERT_ID)
                return
            }
        }
        val n = base(ALERTS).setContentTitle(title).setContentText(line).setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH).setCategory(NotificationCompat.CATEGORY_ALARM)
        if (until != null) n.setWhen(until).setUsesChronometer(true).setChronometerCountDown(true)
        notes.notify(ALERT_ID, n.build())
    }

    override fun onTaskRemoved(rootIntent: Intent?) = stopSelf() // swiped away from recent apps

    override fun onDestroy() {
        silence()
        main.removeCallbacksAndMessages(null)
        holdCpu(false)
        notes.cancel(ALERT_ID)
        if (Session.service === this) Session.service = null
        super.onDestroy()
    }

    companion object {
        private const val MATCH = "match"
        private const val ALERTS = "alerts"
        private const val MATCH_ID = 1
        private const val ALERT_ID = 2
        private const val QUIET_MS = 4000L
        private const val STALLED_MS = 15_000L
        private const val IDLE_MS = 10 * 60_000L

        fun allowed(c: Context) =
            ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

        /** Android only lets this start while the app is on screen. */
        fun start(c: Context) {
            if (!allowed(c) || Session.service != null) return
            try { c.startForegroundService(Intent(c, GameService::class.java)) } catch (e: IllegalStateException) { /* not on screen; onStart tries again */ }
        }
        fun stop(c: Context) { c.stopService(Intent(c, GameService::class.java)) }
    }
}
