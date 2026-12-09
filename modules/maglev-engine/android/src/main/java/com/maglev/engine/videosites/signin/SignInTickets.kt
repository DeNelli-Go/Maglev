package com.maglev.engine.videosites.signin

import android.content.Context

/**
 * Two small things that live in memory only, so a process that Android closed simply forgets them:
 *
 * - The Quick card's one-shot **sign-in tickets**: `issue(site)` makes 128 random bits kept for 2 minutes;
 *   `take(ticket)` answers the site once and deletes the ticket. A `maglev://` link from anywhere else has no ticket
 *   Kotlin issued, so it can't open the sign-in tab.
 * - The sign-in tab's **cookie notes** (`signInBeginTab`, `signInRecordTab`): the domain and name of each cookie the
 *   jar held for the site when the tab's first page had loaded, with a short hash of its value, so only a sign-in cookie
 *   that appeared after that counts (see `SignInCookies.signedInSince`). A site with a login cookie still answers from
 *   the jar when the note is gone (Android closed Maglev during an email or SMS check), unless its stale flag is set:
 *   then only a changed login cookie counts, and with no note there is nothing to compare against.
 */
object SignInTickets {
    const val TTL_MS = 2 * 60 * 1000L
    private const val MAX_TICKETS = 64

    private class Ticket(val site: String, val expiresAt: Long)
    private class Note(val token: String, val names: Map<String, String>)

    private val lock = Any()
    private val tickets = LinkedHashMap<String, Ticket>()
    private val notes = HashMap<String, Note>()

    internal var clock: () -> Long = { System.currentTimeMillis() }

    private fun dropExpired(now: Long) {
        tickets.entries.removeAll { it.value.expiresAt <= now }
    }

    /** A ticket for [site], good for [TTL_MS], once. */
    fun issue(site: String): String = synchronized(lock) {
        val now = clock()
        dropExpired(now)
        while (tickets.size >= MAX_TICKETS) tickets.remove(tickets.keys.first())
        val t = SignInFiles.randomHex(16)
        tickets[t] = Ticket(site, now + TTL_MS)
        t
    }

    /** The site [ticket] was issued for, once; null for an unknown, used or expired ticket. */
    fun take(ticket: String?): String? {
        if (ticket == null) return null
        return synchronized(lock) {
            dropExpired(clock())
            tickets.remove(ticket)?.site
        }
    }

    /**
     * `signInBeginTab`: notes what the jar holds for [site] now, under a new token. Opening the tab again replaces the note.
     * `SIGN_IN_BROWSER_UNSUPPORTED` without `GET_COOKIE_INFO`. Holds no lock while it reads the jar.
     */
    fun beginTab(site: String): String {
        val names = SignInCookies.noteNames(site)
        val token = SignInFiles.randomHex(16)
        synchronized(lock) { notes[site] = Note(token, names) }
        return token
    }

    /**
     * `signInRecordTab`: when the jar now holds a sign-in cookie for [site] that the note didn't, records "signed in here"
     * (and clears the site's stale flag) and returns true. A site with a login cookie answers from the jar: it counts when
     * the cookie is there and the site isn't stale; a stale site needs the cookie's value to differ from the note's. Without a
     * note (an unknown token, Android closed Maglev) a site with a login cookie counts when the cookie is there and the site
     * isn't stale; any other site records nothing. The note is dropped when the token matches.
     */
    fun recordTab(c: Context, site: String, token: String?): Boolean {
        val note = synchronized(lock) {
            val n = notes[site]
            if (n != null && n.token == token) notes.remove(site) else null
        }
        val hasLogin = SignInSites.loginCookieName(site) != null
        if (note == null && !hasLogin) return false
        val signedIn = try {
            val now = SignInCookies.jar(site)
            if (hasLogin) {
                // The jar answers. After a refusal the cookie that is still there is the refused one, so a stale site
                // needs a changed value, which a missing note can't show.
                if (SignInStore.loginStale(c, site)) note != null && SignInCookies.loginCookieChanged(note.names, now, site)
                else SignInCookies.hasLoginCookie(now, site)
            } else SignInCookies.signedInSince(note!!.names, now, site)
        } catch (_: SignInException) { return false }
        if (!signedIn) return false
        SignInStore.recordHere(c, site)
        if (site == SignInSites.YOUTUBE) SignInStore.setYtStale(c, false)
        if (hasLogin) SignInStore.setLoginStale(c, site, false)
        return true
    }
}
