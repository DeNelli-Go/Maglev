----------------------------- MODULE ShareLinks -----------------------------
(* Cloud share links: a Google Drive, MediaFire or OneDrive link that opens the
   host's page in a browser, and that Maglev turns into the file behind it.

   The download keeps the share link as its link. Before it asks for bytes,
   Maglev reads the share link's page and finds the file's own address (the
   "direct" link). That address is only held in memory: hosts sign it, and the
   signature runs out (Drive's confirm token, MediaFire's download key). So a
   restart, a refused direct link and Change link all go back to the share
   link and read it again.

   Things the host can do at any time: start answering with another page
   (the file, Drive's "can't scan for viruses" warning, the quota page, a
   sign-in page for a private file, a Google Docs file, a deleted file, or a
   page Maglev can't read), and let a direct link run out.

   The rules worth checking: a page is never saved as the file; a link that
   can't be read ends on its own plain error, never on nothing; a download
   that Android stopped reads the share link again before it writes; the saved
   link is always the share link. *)

CONSTANTS
  DESIGN  \* "readsAgain" (ShareLinks.cfg), or one rejected design: "savesPage", "silentFail",
          \* "keepsDirect", "bindsDirect"

\* What the share link answers right now.
Pages == {"file", "warning", "quota", "private", "doc", "gone", "unreadable"}
\* The plain error each page that holds no file ends on.
ErrorFor(p) == CASE p = "quota" -> "SHARE_QUOTA"
                 [] p = "private" -> "SHARE_PRIVATE"
                 [] p = "doc" -> "SHARE_NOT_A_FILE"
                 [] p = "gone" -> "SHARE_GONE"
                 [] OTHER -> "SHARE_CHANGED"
Codes == {"none", "SHARE_QUOTA", "SHARE_PRIVATE", "SHARE_NOT_A_FILE", "SHARE_GONE", "SHARE_CHANGED"}

VARIABLES
  app,     \* "front", "back" or "closed"
  st,      \* the download: "none" (not added), "reading" (the share link is read), "downloading", "paused",
           \* "finished", "error"; saved on disk
  code,    \* the error it shows, "none" when not in error; saved
  link,    \* what is saved as the download's link: "share", or "direct" when a design saves the found address
  direct,  \* the found address: "none", "live", "stale" (it ran out) or "old" (found before Android closed Maglev)
  host,    \* what the share link answers now (one of Pages)
  disk,    \* what the part file holds: "empty", "file" (bytes of the real file) or "page" (HTML)
  added    \* you added the link; only the rules read it

vars == <<app, st, code, link, direct, host, disk, added>>

TypeOK ==
  /\ app \in {"front", "back", "closed"}
  /\ st \in {"none", "reading", "downloading", "paused", "finished", "error"}
  /\ code \in Codes
  /\ link \in {"share", "direct"}
  /\ direct \in {"none", "live", "stale", "old"}
  /\ host \in Pages
  /\ disk \in {"empty", "file", "page"}
  /\ added \in BOOLEAN

Init ==
  /\ app = "front"
  /\ st = "none"
  /\ code = "none"
  /\ link = "share"
  /\ direct = "none"
  /\ host \in Pages
  /\ disk = "empty"
  /\ added = FALSE

YouAdd ==
  /\ app = "front"
  /\ ~added
  /\ st' = "reading"
  /\ added' = TRUE
  /\ UNCHANGED <<app, code, link, direct, host, disk>>

\* Read the share link (http_dl/share_link.rs resolve). The file itself, or the warning page's form, gives a direct
\* address. Every other page ends on its own error. A download that has no address yet (it was restored after
\* Android closed Maglev, or its address was refused) reads here too before its transfer asks for bytes.
Read ==
  /\ app # "closed"
  /\ \/ st = "reading"
     \/ st = "downloading" /\ direct = "none"
  /\ IF host \in {"file", "warning"}
       THEN /\ direct' = "live"
            /\ st' = "downloading"
            /\ link' = IF DESIGN = "bindsDirect" THEN "direct" ELSE link
            /\ UNCHANGED <<code, disk, added>>
       ELSE IF DESIGN = "savesPage" /\ host = "quota"
         \* The rejected design takes the page the host answered with for the file.
         THEN /\ disk' = "page"
              /\ st' = "finished"
              /\ UNCHANGED <<code, link, direct, added>>
       ELSE IF DESIGN = "silentFail" /\ host = "unreadable"
         \* The rejected design drops a link it couldn't read, with nothing on screen.
         THEN /\ st' = "none"
              /\ UNCHANGED <<code, link, direct, disk, added>>
       ELSE /\ st' = "error"
            /\ code' = ErrorFor(host)
            /\ direct' = "none"
            /\ UNCHANGED <<link, disk, added>>
  /\ UNCHANGED <<app, host, added>>

\* The transfer asks the direct address for bytes and writes them. A design that keeps the address across a restart
\* writes with an "old" one.
Write ==
  /\ app # "closed"
  /\ st = "downloading"
  /\ direct \in {"live", "old"}
  /\ disk' = "file"
  /\ UNCHANGED <<app, st, code, link, direct, host, added>>

Finish ==
  /\ st = "downloading"
  /\ disk = "file"
  /\ direct \in {"live", "old"}
  /\ st' = "finished"
  /\ UNCHANGED <<app, code, link, direct, host, disk, added>>

\* The address ran out: the host answers 401, 403, 404 or 410, or a page instead of bytes. The transfer forgets it
\* and reads the share link again (Read). The design that saved the address as the link has nothing to read again.
DirectRefused ==
  /\ app # "closed"
  /\ st = "downloading"
  /\ direct = "stale"
  /\ IF link = "share"
       THEN /\ direct' = "none"
            /\ UNCHANGED <<st, code, added>>
       ELSE /\ st' = "error"
            /\ code' = "none"
            /\ UNCHANGED direct
  /\ UNCHANGED <<app, link, host, disk, added>>

YouPause ==
  /\ app = "front"
  /\ st \in {"reading", "downloading"}
  /\ st' = "paused"
  /\ UNCHANGED <<app, code, link, direct, host, disk, added>>

YouResume ==
  /\ app = "front"
  /\ st = "paused"
  /\ st' = "downloading"
  /\ UNCHANGED <<app, code, link, direct, host, disk, added>>

\* Retry on an error, and Change link with the share link pasted again: both read the share link again.
YouRetryOrChangeLink ==
  /\ app = "front"
  /\ st \in {"error", "paused"}
  /\ st' = "reading"
  /\ code' = "none"
  /\ direct' = "none"
  /\ link' = "share"
  /\ UNCHANGED <<app, host, disk, added>>

HostChanges(p) ==
  /\ host # p
  /\ host' = p
  /\ UNCHANGED <<app, st, code, link, direct, disk, added>>

AddressRunsOut ==
  /\ direct = "live"
  /\ direct' = "stale"
  /\ UNCHANGED <<app, st, code, link, host, disk, added>>

YouGoHome ==
  /\ app = "front"
  /\ app' = "back"
  /\ UNCHANGED <<st, code, link, direct, host, disk, added>>

\* Android closes Maglev. The found address was in memory only; the design that keeps it saved it on disk.
AndroidKillsMaglev ==
  /\ app = "back"
  /\ app' = "closed"
  /\ direct' = IF DESIGN = "keepsDirect" /\ direct # "none" THEN "old" ELSE "none"
  /\ st' = IF st = "reading" THEN "downloading" ELSE st
  /\ UNCHANGED <<code, link, host, disk, added>>

YouOpenMaglev ==
  /\ app \in {"back", "closed"}
  /\ app' = "front"
  /\ UNCHANGED <<st, code, link, direct, host, disk, added>>

Next ==
  \/ YouAdd \/ Read \/ Write \/ Finish \/ DirectRefused
  \/ YouPause \/ YouResume \/ YouRetryOrChangeLink
  \/ \E p \in Pages : HostChanges(p)
  \/ AddressRunsOut
  \/ YouGoHome \/ AndroidKillsMaglev \/ YouOpenMaglev

Spec == Init /\ [][Next]_vars

\* Rules.

\* A share link never saves an HTML page as the file.
NeverSavesPage == disk # "page"

\* A share link Maglev couldn't turn into a file ends on a plain error with a code of its own, never on nothing.
FailureIsPlain ==
  /\ added => st # "none"
  /\ st = "error" => code # "none"

\* No byte is written with an address found before Android closed Maglev: a restored download reads the share link again.
ResumeReadsAgain == ~(ENABLED Write /\ direct = "old")

\* The download's saved link stays the share link, so Retry, Change link and a restart can always read it again.
LinkStaysShare == link = "share"
=============================================================================
