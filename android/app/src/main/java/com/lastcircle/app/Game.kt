package com.lastcircle.app

import android.location.Location
import org.json.JSONObject

/** What the page last told us about the match. Times are phone clock milliseconds. */
data class Game(
    val phase: String,
    val role: String?,
    val out: Boolean,
    val reason: String?,
    val zone: String?,
    val until: Long?,
    val outside: Long?,
    val claim: String?,
    val paused: String?,
    val winner: String?,
    val flash: Boolean,
) {
    val playing get() = phase == "hiding" || phase == "seeking"

    companion object {
        fun from(m: JSONObject): Game? {
            fun text(k: String) = if (m.isNull(k)) null else m.getString(k)
            fun time(k: String) = if (m.isNull(k)) null else m.getLong(k)
            return Game(
                phase = text("phase") ?: return null,
                role = text("role"), out = m.optBoolean("out"), reason = text("reason"), zone = text("zone"),
                until = time("until"), outside = time("outside"), claim = text("claim"), paused = text("paused"),
                winner = text("winner"), flash = m.optBoolean("flash"),
            )
        }
    }
}

/** Shared by the screen and the location service, which live in the same process. Main thread only. */
object Session {
    var game: Game? = null
    var visible = false
    var lastFix: Location? = null
    var onFix: ((Location) -> Unit)? = null
    var service: GameService? = null
}
