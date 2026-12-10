------------------------------- MODULE Lyrics -------------------------------
(* The lyrics of an audio save (MP3, Opus, M4A), from the lookup to the .lrc
   next to the song (LyricsStaging.kt).

   Adding the download starts the lookup and makes its staging folder with a
   ".fetching" marker (on disk) and an open latch (in memory). The lookup's end
   writes what it found into the folder, or removes the folder. The conversion
   embeds the lyrics found: it waits for the latch at most 10 s, and always
   before it takes the one conversion slot. Once the download is finished, a
   poll claims the folder, writes the .lrc outside the lock, then takes the lock
   again to record it and remove the folder. Removing the download removes the
   folder and, with its files, the .lrc recorded for it. Android can kill the
   process at any time: the marker survives, the latch and the lookup do not.

   Two downloads, so one's removal can meet the other's files and the slot can
   be wanted by both. *)

CONSTANTS
  Downloads,  \* a few example downloads, e.g. {"a", "b"}
  DESIGN      \* "shipped" (Lyrics.cfg), "slotFirst" (SlotFirst.cfg), "noHandOff" (NoHandOff.cfg)
              \* or "byName" (ByName.cfg)

VARIABLES
  st,       \* the download: "none" (not added), "downloading" (converting included), "finished",
            \* "removedKeep" (removed, files kept) or "removedFiles" (removed with its files)
  folder,   \* its staging folder on disk: "none", "fetching" (the .fetching marker) or "found" (synced.lrc)
  looking,  \* TRUE while its lookup runs in this process (the fetching set and the open latch)
  embed,    \* the conversion: "idle", "waiting" (for the lookup), "ready" (lyrics read), "converting", "done"
  late,     \* TRUE once 10 s passed while the conversion waited for the lookup
  slot,     \* the one conversion slot: a download, or "free"
  place,    \* writing its .lrc: "idle", "claimed" (staged file read, writing outside the lock),
            \* "wrote" (written, not yet recorded) or "skipped" (a file of that name was there)
  gone,     \* removedWhilePlacing: "no", "keep" or "files" (removed while its .lrc was being written)
  mag,      \* TRUE while the .lrc Maglev wrote for it is on disk
  rec,      \* TRUE while that .lrc is recorded under its id (lyrics-placed prefs)
  user,     \* TRUE while a .lrc of the user's own sits beside the song
  userAtStart, \* the user's .lrc files at the start, to check none goes
  lost      \* TRUE when Android killed the process between the write and the record (see the README)

vars == <<st, folder, looking, embed, late, slot, place, gone, mag, rec, user, userAtStart, lost>>

TypeOK ==
  /\ st \in [Downloads -> {"none", "downloading", "finished", "removedKeep", "removedFiles"}]
  /\ folder \in [Downloads -> {"none", "fetching", "found"}]
  /\ looking \in [Downloads -> BOOLEAN]
  /\ embed \in [Downloads -> {"idle", "waiting", "ready", "converting", "done"}]
  /\ late \in [Downloads -> BOOLEAN]
  /\ slot \in Downloads \cup {"free"}
  /\ place \in [Downloads -> {"idle", "claimed", "wrote", "skipped"}]
  /\ gone \in [Downloads -> {"no", "keep", "files"}]
  /\ mag \in [Downloads -> BOOLEAN]
  /\ rec \in [Downloads -> BOOLEAN]
  /\ user \in [Downloads -> BOOLEAN]
  /\ userAtStart \in [Downloads -> BOOLEAN]
  /\ lost \in [Downloads -> BOOLEAN]

Init ==
  /\ st = [d \in Downloads |-> "none"]
  /\ folder = [d \in Downloads |-> "none"]
  /\ looking = [d \in Downloads |-> FALSE]
  /\ embed = [d \in Downloads |-> "idle"]
  /\ late = [d \in Downloads |-> FALSE]
  /\ slot = "free"
  /\ place = [d \in Downloads |-> "idle"]
  /\ gone = [d \in Downloads |-> "no"]
  /\ mag = [d \in Downloads |-> FALSE]
  /\ rec = [d \in Downloads |-> FALSE]
  /\ user \in [Downloads -> BOOLEAN]
  /\ userAtStart = user
  /\ lost = [d \in Downloads |-> FALSE]

Removed(d) == st[d] \in {"removedKeep", "removedFiles"}

\* EngineHost.addDownload, then LyricsStaging.start: folder, marker and latch in one lock.
YouAdd(d) ==
  /\ st[d] = "none"
  /\ st' = [st EXCEPT ![d] = "downloading"]
  /\ folder' = [folder EXCEPT ![d] = "fetching"]
  /\ looking' = [looking EXCEPT ![d] = TRUE]
  /\ UNCHANGED <<embed, late, slot, place, gone, mag, rec, user, userAtStart, lost>>

\* The lookup ends, with synced lyrics or none. A folder removed meanwhile stays removed.
LookupEnds(d, found) ==
  /\ looking[d]
  /\ looking' = [looking EXCEPT ![d] = FALSE]
  /\ folder' = IF folder[d] = "fetching"
                 THEN [folder EXCEPT ![d] = IF found THEN "found" ELSE "none"]
                 ELSE folder
  /\ UNCHANGED <<st, embed, late, slot, place, gone, mag, rec, user, userAtStart, lost>>

\* The sound is downloaded and the conversion starts. The shipped design reads the
\* lyrics (forEmbed) before it asks for the slot; slotFirst takes the slot first.
ConversionStarts(d) ==
  /\ st[d] = "downloading"
  /\ embed[d] = "idle"
  /\ IF DESIGN = "slotFirst"
       THEN slot = "free" /\ slot' = d
       ELSE UNCHANGED slot
  /\ embed' = [embed EXCEPT ![d] = "waiting"]
  /\ UNCHANGED <<st, folder, looking, late, place, gone, mag, rec, user, userAtStart, lost>>

\* The latch opens (the lookup ended or the download was removed), or 10 s pass.
\* Either way the conversion goes on with what is in the folder.
LyricsRead(d) ==
  /\ embed[d] = "waiting"
  /\ ~looking[d] \/ folder[d] = "none"
  /\ embed' = [embed EXCEPT ![d] = IF slot = d THEN "converting" ELSE "ready"]
  /\ UNCHANGED <<st, folder, looking, late, slot, place, gone, mag, rec, user, userAtStart, lost>>

TenSecondsPass(d) ==
  /\ embed[d] = "waiting"
  /\ ~late[d]
  /\ late' = [late EXCEPT ![d] = TRUE]
  /\ embed' = [embed EXCEPT ![d] = IF slot = d THEN "converting" ELSE "ready"]
  /\ UNCHANGED <<st, folder, looking, slot, place, gone, mag, rec, user, userAtStart, lost>>

TakesSlot(d) ==
  /\ embed[d] = "ready"
  /\ slot = "free"
  /\ slot' = d
  /\ embed' = [embed EXCEPT ![d] = "converting"]
  /\ UNCHANGED <<st, folder, looking, late, place, gone, mag, rec, user, userAtStart, lost>>

ConversionEnds(d) ==
  /\ embed[d] = "converting"
  /\ slot' = "free"
  /\ embed' = [embed EXCEPT ![d] = "done"]
  /\ st' = [st EXCEPT ![d] = "finished"]
  /\ UNCHANGED <<folder, looking, late, place, gone, mag, rec, user, userAtStart, lost>>

\* A poll (LyricsStaging.place) finds a folder whose marker no running lookup owns: the
\* lookup died with the app. It is deleted. The week-old sweep of an unfinished or
\* removed download's folder is the same step.
SweepsDeadMarker(d) ==
  /\ folder[d] = "fetching"
  /\ ~looking[d]
  /\ folder' = [folder EXCEPT ![d] = "none"]
  /\ UNCHANGED <<st, looking, embed, late, slot, place, gone, mag, rec, user, userAtStart, lost>>

SweepsAWeekOld(d) ==
  /\ folder[d] = "found"
  /\ st[d] # "finished"
  /\ place[d] = "idle"
  /\ folder' = [folder EXCEPT ![d] = "none"]
  /\ UNCHANGED <<st, looking, embed, late, slot, place, gone, mag, rec, user, userAtStart, lost>>

\* A poll claims a finished download's lyrics (placing), and placeOne reads synced.lrc under the lock.
PlaceClaims(d) ==
  /\ st[d] = "finished"
  /\ folder[d] = "found"
  /\ place[d] = "idle"
  /\ place' = [place EXCEPT ![d] = "claimed"]
  /\ UNCHANGED <<st, folder, looking, embed, late, slot, gone, mag, rec, user, userAtStart, lost>>

\* The write beside the song, outside the lock. A .lrc already there (the user's, or one an
\* earlier run wrote) is kept and nothing is written (NAME_TAKEN).
PlaceWrites(d) ==
  /\ place[d] = "claimed"
  /\ IF user[d] \/ mag[d]
       THEN place' = [place EXCEPT ![d] = "skipped"] /\ UNCHANGED mag
       ELSE place' = [place EXCEPT ![d] = "wrote"] /\ mag' = [mag EXCEPT ![d] = TRUE]
  /\ UNCHANGED <<st, folder, looking, embed, late, slot, gone, rec, user, userAtStart, lost>>

\* The write fails (storage full, a read or write error, the folder gone): nothing is written.
\* PlaceEnds may then keep the folder for a later poll, as for a failed late tag.
PlaceWriteFails(d) ==
  /\ place[d] = "claimed"
  /\ place' = [place EXCEPT ![d] = "skipped"]
  /\ UNCHANGED <<st, folder, looking, embed, late, slot, gone, mag, rec, user, userAtStart, lost>>

\* The lock again: record what was written, unless the download was removed meanwhile,
\* in which case its removal is finished here. The folder goes, unless adding late lyrics
\* to the song or writing the .lrc failed in a way a later try may fix (retry: storage full,
\* a read or write error) and the download was not removed: then it stays for a later poll.
PlaceEnds(d, retry) ==
  /\ place[d] \in {"wrote", "skipped"}
  /\ LET handOff == DESIGN # "noHandOff" /\ gone[d] # "no"
         wrote == place[d] = "wrote"
     IN /\ rec' = [rec EXCEPT ![d] = IF wrote /\ ~handOff THEN TRUE ELSE rec[d]]
        /\ mag' = [mag EXCEPT ![d] = IF wrote /\ handOff /\ gone[d] = "files" THEN FALSE ELSE mag[d]]
  /\ folder' = [folder EXCEPT ![d] = IF retry /\ gone[d] = "no" THEN folder[d] ELSE "none"]
  /\ place' = [place EXCEPT ![d] = "idle"]
  /\ gone' = [gone EXCEPT ![d] = "no"]
  /\ UNCHANGED <<st, looking, embed, late, slot, user, userAtStart, lost>>

\* placeOne finds the Lyrics setting turned off since the lookup started: it discards the
\* folder and writes nothing, neither the .lrc nor the late tag.
PlaceFindsOff(d) ==
  /\ place[d] = "claimed"
  /\ folder' = [folder EXCEPT ![d] = "none"]
  /\ place' = [place EXCEPT ![d] = "idle"]
  /\ gone' = [gone EXCEPT ![d] = "no"]
  /\ UNCHANGED <<st, looking, embed, late, slot, mag, rec, user, userAtStart, lost>>

\* The Lyrics setting is found off outside a write: the tag step (forEmbed) discards the
\* folder and opens the latch, or the lookup's end keeps nothing.
OffDiscards(d) ==
  /\ folder[d] # "none"
  /\ place[d] = "idle"
  /\ folder' = [folder EXCEPT ![d] = "none"]
  /\ UNCHANGED <<st, looking, embed, late, slot, place, gone, mag, rec, user, userAtStart, lost>>

\* You remove the download, keeping its files or not: discard (folder, latch), the
\* conversion is cancelled, then removePlaced (the recorded .lrc, or a hand-off to a write
\* in progress). byName deletes the .lrc named after the song, whoever wrote it.
YouRemove(d, files) ==
  /\ st[d] \in {"downloading", "finished"}
  /\ st' = [st EXCEPT ![d] = IF files THEN "removedFiles" ELSE "removedKeep"]
  /\ folder' = [folder EXCEPT ![d] = "none"]
  /\ embed' = [embed EXCEPT ![d] = "done"]
  /\ slot' = IF slot = d THEN "free" ELSE slot
  /\ gone' = IF place[d] # "idle" THEN [gone EXCEPT ![d] = IF files THEN "files" ELSE "keep"] ELSE gone
  /\ rec' = [rec EXCEPT ![d] = FALSE]
  /\ mag' = [mag EXCEPT ![d] = IF files /\ (rec[d] \/ DESIGN = "byName") THEN FALSE ELSE mag[d]]
  /\ user' = [user EXCEPT ![d] = IF files /\ DESIGN = "byName" THEN FALSE ELSE user[d]]
  /\ UNCHANGED <<looking, late, place, userAtStart, lost>>

\* Android kills the process and it starts again: what was in memory is gone, the disk
\* stays. A conversion starts over; a lookup does not.
AndroidKills ==
  /\ looking' = [d \in Downloads |-> FALSE]
  /\ embed' = [d \in Downloads |-> IF embed[d] = "done" THEN "done" ELSE "idle"]
  /\ late' = [d \in Downloads |-> FALSE]
  /\ slot' = "free"
  /\ place' = [d \in Downloads |-> "idle"]
  /\ gone' = [d \in Downloads |-> "no"]
  /\ lost' = [d \in Downloads |-> lost[d] \/ place[d] = "wrote"]
  /\ UNCHANGED <<st, folder, mag, rec, user, userAtStart>>

Next ==
  \/ \E d \in Downloads :
       \/ YouAdd(d)
       \/ \E f \in BOOLEAN : LookupEnds(d, f) \/ YouRemove(d, f)
       \/ ConversionStarts(d) \/ LyricsRead(d) \/ TenSecondsPass(d) \/ TakesSlot(d) \/ ConversionEnds(d)
       \/ SweepsDeadMarker(d) \/ SweepsAWeekOld(d)
       \/ PlaceClaims(d) \/ PlaceWrites(d) \/ PlaceWriteFails(d) \/ PlaceFindsOff(d) \/ OffDiscards(d)
       \/ \E r \in BOOLEAN : PlaceEnds(d, r)
  \/ AndroidKills

Spec == Init /\ [][Next]_vars

\* Rules: each one is an invariant, true in every state TLC can reach.

\* The conversion never waits for lyrics past the 10 s deadline.
EmbedNeverPastDeadline == \A d \in Downloads : ~(embed[d] = "waiting" /\ late[d])

\* A download waiting for its lyrics never holds the one conversion slot.
SlotNeverWaitsOnLyrics == slot # "free" => embed[slot] # "waiting"

\* A removed download leaves nothing staged once no write of its own is in progress.
RemovedLeavesNoFolder == \A d \in Downloads : (Removed(d) /\ place[d] = "idle") => folder[d] = "none"

\* A download removed with its files leaves no .lrc Maglev wrote for it, once its write is
\* done (barring a kill between the write and the record).
NoOrphanLrc == \A d \in Downloads : (st[d] = "removedFiles" /\ place[d] = "idle" /\ ~lost[d]) => ~mag[d]

\* A record always names a .lrc that download wrote and that is still there, so removing a
\* download only ever deletes its own .lrc, never another download's.
RecordIsOwn == \A d \in Downloads : rec[d] => (mag[d] /\ ~Removed(d))

\* A .lrc of the user's own is never deleted.
UserLrcKept == \A d \in Downloads : userAtStart[d] => user[d]=============================================================================
