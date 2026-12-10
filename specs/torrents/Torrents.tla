------------------------------ MODULE Torrents ------------------------------
(* Models the torrent lifecycle and scheduler planner across librqbit and Rust:
     - native/maglev-core/src/scheduler.rs (plan, derive_state, Action)
     - native/maglev-core/src/engine.rs (pause, resume, move_storage, tick)
     - native/maglev-core/src/file_health.rs (release_for_download, end_download_waiver)

   Two torrents ("a" added before "b") compete for 1 active download slot and
   1 active seed slot while finishing, hitting seed limits, getting paused or
   resumed by the user, triggering health tags, answering missing files with a
   download (Recheck or Use same folder), or moving storage.

   "Stop when done" (a switch in Settings, and per torrent): a finished torrent
   with the switch on stops instead of seeding, shown as COMPLETED with the same
   `seed_limit` tag a reached seed limit uses. `global` is the switch in
   Settings, `own` each torrent's own choice ("default" follows Settings); what
   applies is `Eff`. Every action ends with one planner pass (`Plan`), as the
   engine runs a pass right after each of them. *)

EXTENDS FiniteSets, Naturals

CONSTANTS
  DESIGN  \* "shipped", "queueFinished", "healthIgnored", "noLimitsWaived",
          \* "waiverWins", "heldLeftRunning", "addFilesKeepsStop", "ownIgnored",
          \* "waiverKept" or "waiveAnyStop"

Torrents == {"a", "b"}
MaxActiveDownloads == 1
MaxActiveSeeds == 1

VARIABLES
  finished,      \* [Torrents -> BOOLEAN] every selected piece verified
  running,       \* [Torrents -> BOOLEAN] librqbit actively downloading or seeding
  queued,        \* [Torrents -> BOOLEAN] waiting for a download slot (never finished)
  pausedBy,      \* [Torrents -> {"none", "user", "seed_limit", "health"}]
  health,        \* [Torrents -> {"none", "files_missing"}]
  limitsWaived,  \* [Torrents -> BOOLEAN] resumed after hitting a seed limit
  waiverUntilFinish, \* [Torrents -> BOOLEAN] the waiver came from a download answer and ends at finished
  moving,        \* [Torrents -> BOOLEAN] files being moved; planner skips it
  global,        \* BOOLEAN: "Stop when done" in Settings
  own,           \* [Torrents -> {"default", "on", "off"}] the torrent's own choice (Rust: Option<bool>)
  limitStop,     \* [Torrents -> BOOLEAN] history only: the last seed_limit stop came from the ratio or time limit
  ownOverridden, \* [Torrents -> BOOLEAN] history only: the switch stopped this torrent while its own choice was "off"
  limitReached   \* [Torrents -> BOOLEAN] the ratio or time limit is reached (ratio and seeding time only grow)

vars == <<finished, running, queued, pausedBy, health, limitsWaived, waiverUntilFinish, moving, global, own, limitStop,
          ownOverridden, limitReached>>

\* scheduler.rs stops_when_done: the torrent's own choice wins; "default" follows Settings. The rejected design
\* reads Settings only.
EffOf(t, g, o) == IF DESIGN = "ownIgnored" \/ o[t] = "default" THEN g ELSE o[t] = "on"
SwdOf(g, o) == [x \in Torrents |-> EffOf(x, g, o)]
stopWhenDone == SwdOf(global, own)

TypeOK ==
  /\ finished \in [Torrents -> BOOLEAN]
  /\ running \in [Torrents -> BOOLEAN]
  /\ queued \in [Torrents -> BOOLEAN]
  /\ pausedBy \in [Torrents -> {"none", "user", "seed_limit", "health"}]
  /\ health \in [Torrents -> {"none", "files_missing"}]
  /\ limitsWaived \in [Torrents -> BOOLEAN]
  /\ waiverUntilFinish \in [Torrents -> BOOLEAN]
  /\ moving \in [Torrents -> BOOLEAN]
  /\ global \in BOOLEAN
  /\ own \in [Torrents -> {"default", "on", "off"}]
  /\ limitStop \in [Torrents -> BOOLEAN]
  /\ ownOverridden \in [Torrents -> BOOLEAN]
  /\ limitReached \in [Torrents -> BOOLEAN]

\* scheduler.rs seed_limit_hit, the "Stop when done" half: a finished candidate with the switch on is stopped,
\* whether or not the user waived the ratio and time limits. The rejected design lets the waiver win.
StopsNow(t, fin, pb, hl, mv, swd, lw) ==
  /\ ~mv[t]
  /\ fin[t]
  /\ swd[t]
  /\ (DESIGN = "healthIgnored" \/ hl[t] = "none")
  /\ pb[t] = "none"
  /\ (DESIGN /= "waiverWins" \/ ~lw[t])

StopPb(fin, pb, hl, mv, swd, lw) ==
  [x \in Torrents |-> IF StopsNow(x, fin, pb, hl, mv, swd, lw) THEN "seed_limit" ELSE pb[x]]

\* Deterministic slot assignment: "a" has earlier added_at than "b".
IsCandidate(t, pb, hl, mv) ==
  /\ ~mv[t]
  /\ (DESIGN = "healthIgnored" \/ hl[t] = "none")
  /\ pb[t] \notin {"user", "seed_limit"}

\* Does torrent t win a slot among candidates in its group (downloading vs seeding)?
HasSlot(t, fin, pb, hl, mv) ==
  IF ~IsCandidate(t, pb, hl, mv) THEN FALSE
  ELSE IF t = "a" THEN TRUE
  ELSE \* t = "b": wins a slot only if "a" is not competing in the same (finished) group
    ~(IsCandidate("a", pb, hl, mv) /\ fin["a"] = fin["b"])

\* Apply scheduler.rs plan() to produce (running', queued', pausedBy'). A seed_limit stop is never running
\* after a pass: the planner pauses one that something started again. The rejected design leaves a torrent
\* alone that already had the tag before this step.
ReconcileRun(t, fin, pb, hl, mv, curRun) ==
  IF mv[t] THEN curRun
  ELSE IF hl[t] /= "none" /\ DESIGN /= "healthIgnored" THEN FALSE
  ELSE IF pausedBy[t] = "seed_limit" /\ DESIGN = "heldLeftRunning" THEN curRun
  ELSE IF pb[t] \in {"user", "seed_limit"} THEN FALSE
  ELSE HasSlot(t, fin, pb, hl, mv)

ReconcileQueued(t, fin, pb, hl, mv, curQ) ==
  IF mv[t] THEN curQ
  ELSE IF hl[t] /= "none" /\ DESIGN /= "healthIgnored" THEN FALSE
  ELSE IF pb[t] \in {"user", "seed_limit"} THEN FALSE
  ELSE IF HasSlot(t, fin, pb, hl, mv) THEN FALSE
  ELSE IF fin[t] THEN (DESIGN = "queueFinished")  \* Park -> FALSE; buggy Queue -> TRUE
  ELSE TRUE

ReconcilePausedBy(t, fin, pb, hl, mv) ==
  IF mv[t] THEN pb[t]
  ELSE IF hl[t] /= "none" /\ DESIGN /= "healthIgnored" THEN
    IF pb[t] \in {"user", "seed_limit"} THEN pb[t] ELSE "health"
  ELSE IF pb[t] \in {"user", "seed_limit"} THEN pb[t]
  ELSE "none"

\* One planner pass over the given facts: sets running', queued', pausedBy' and limitStop'.
Plan(fin, pb0, hl, mv, swd, lw, run, q, ls) ==
  LET pb == StopPb(fin, pb0, hl, mv, swd, lw)
  IN /\ pausedBy' = [x \in Torrents |-> ReconcilePausedBy(x, fin, pb, hl, mv)]
     /\ running' = [x \in Torrents |-> ReconcileRun(x, fin, pb, hl, mv, run[x])]
     /\ queued' = [x \in Torrents |-> ReconcileQueued(x, fin, pb, hl, mv, q[x])]
     /\ limitStop' = [x \in Torrents |-> IF StopsNow(x, fin, pb0, hl, mv, swd, lw) THEN FALSE ELSE ls[x]]

Init ==
  /\ finished = [t \in Torrents |-> FALSE]
  /\ running = [t \in Torrents |-> (t = "a")]
  /\ queued = [t \in Torrents |-> (t = "b")]
  /\ pausedBy = [t \in Torrents |-> "none"]
  /\ health = [t \in Torrents |-> "none"]
  /\ limitsWaived = [t \in Torrents |-> FALSE]
  /\ waiverUntilFinish = [t \in Torrents |-> FALSE]
  /\ moving = [t \in Torrents |-> FALSE]
  /\ global \in BOOLEAN
  /\ own \in [Torrents -> {"default", "on", "off"}]
  /\ limitStop = [t \in Torrents |-> FALSE]
  /\ ownOverridden = [t \in Torrents |-> FALSE]
  /\ limitReached = [t \in Torrents |-> FALSE]

\* A running download finishes all selected pieces. A waiver a download answer gave ends here
\* (tick.rs end_download_waiver): the seed limits apply to the finished torrent again.
DownloadFinishes(t) ==
  /\ ~finished[t]
  /\ running[t]
  /\ ~moving[t]
  /\ LET nextFin == [finished EXCEPT ![t] = TRUE]
         ends == waiverUntilFinish[t] /\ DESIGN /= "waiverKept"
         nextWaived == IF ends THEN [limitsWaived EXCEPT ![t] = FALSE] ELSE limitsWaived
     IN /\ finished' = nextFin
        /\ limitsWaived' = nextWaived
        /\ waiverUntilFinish' = IF ends THEN [waiverUntilFinish EXCEPT ![t] = FALSE] ELSE waiverUntilFinish
        /\ Plan(nextFin, pausedBy, health, moving, stopWhenDone, nextWaived, running, queued, limitStop)
  /\ UNCHANGED <<health, moving, global, own>>

\* A seeding torrent hits its ratio or time limit (unless waived, in the shipped design).
SeedLimitHits(t) ==
  /\ finished[t]
  /\ running[t]
  /\ ~moving[t]
  /\ (DESIGN = "noLimitsWaived" \/ ~limitsWaived[t])
  /\ LET nextPb == [pausedBy EXCEPT ![t] = "seed_limit"]
     IN Plan(finished, nextPb, health, moving, stopWhenDone, limitsWaived, running, queued,
             [limitStop EXCEPT ![t] = TRUE])
  /\ UNCHANGED <<finished, health, limitsWaived, waiverUntilFinish, moving, global, own>>

\* The user pauses a torrent (rejected while moving).
YouPause(t) ==
  /\ ~moving[t]
  /\ pausedBy[t] /= "user"
  /\ LET nextPb == [pausedBy EXCEPT ![t] = "user"]
     IN Plan(finished, nextPb, health, moving, stopWhenDone, limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<finished, health, limitsWaived, waiverUntilFinish, moving, global, own>>

\* The user resumes a paused torrent (rejected while moving or while a health tag is set).
\* Resuming a finished seed_limit-paused torrent sets limits_waived = TRUE when the ratio or time limit is reached
\* (control.rs resume_with, ratio_or_time_limit_reached): the same tag is also the "Stop when done" stop, which a
\* torrent can get having shared nothing, and letting that one share must keep its limits. The rejected design
\* waives on any seed_limit stop. A finished torrent with "Stop when done" on is not let go at all: it keeps (or
\* gets) the seed_limit tag and nothing is waived.
YouResume(t) ==
  /\ ~moving[t]
  /\ health[t] = "none"
  /\ pausedBy[t] \in {"user", "seed_limit"}
  /\ LET keep == DESIGN /= "waiverWins" /\ finished[t] /\ stopWhenDone[t]
         pastLimit == limitReached[t] \/ DESIGN = "waiveAnyStop"
         nextWaived == IF ~keep /\ pausedBy[t] = "seed_limit" /\ finished[t] /\ pastLimit
                       THEN [limitsWaived EXCEPT ![t] = TRUE] ELSE limitsWaived
         nextPb == [pausedBy EXCEPT ![t] = IF keep THEN "seed_limit" ELSE "none"]
         nextLs == IF keep THEN [limitStop EXCEPT ![t] = FALSE] ELSE limitStop
     IN /\ limitsWaived' = nextWaived
        /\ Plan(finished, nextPb, health, moving, stopWhenDone, nextWaived, running, queued, nextLs)
  /\ UNCHANGED <<finished, health, waiverUntilFinish, moving, global, own>>

\* File health check detects missing files on disk.
HealthTriggers(t) ==
  /\ ~moving[t]
  /\ health[t] = "none"
  /\ LET nextHl == [health EXCEPT ![t] = "files_missing"]
     IN /\ health' = nextHl
        /\ Plan(finished, pausedBy, nextHl, moving, stopWhenDone, limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<finished, limitsWaived, waiverUntilFinish, moving, global, own>>

\* User rechecks or relocates files, clearing the health tag. A seed_limit stop that kept its tag through it and
\* has something to download is released by the engine's next pass (`release_seed_stops` runs every pass, not
\* only after a file is ticked), folded into this step.
HealthClears(t) ==
  /\ ~moving[t]
  /\ health[t] /= "none"
  /\ LET nextHl == [health EXCEPT ![t] = "none"]
         released == DESIGN /= "addFilesKeepsStop" /\ pausedBy[t] = "seed_limit" /\ ~finished[t]
         nextPb == IF pausedBy[t] = "health" \/ released THEN [pausedBy EXCEPT ![t] = "none"] ELSE pausedBy
     IN /\ health' = nextHl
        /\ Plan(finished, nextPb, nextHl, moving, stopWhenDone, limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<finished, limitsWaived, waiverUntilFinish, moving, global, own>>

\* You answer missing files with a download: Recheck (control.rs recheck_async with the user's flag,
\* file_health.rs start_missing_recheck) or Use same folder (add.rs resolve_files "again"). Both run
\* file_health.rs release_for_download in the same step that clears the tag: the missing pieces make the
\* torrent unfinished, the pause the tag left and a seed-limit stop go (the seed limit is waived until
\* finished), and a pause by you stays.
YouRedownload(t) ==
  /\ ~moving[t]
  /\ health[t] = "files_missing"
  /\ LET nextHl == [health EXCEPT ![t] = "none"]
         nextFin == [finished EXCEPT ![t] = FALSE]
         waive == pausedBy[t] = "seed_limit"
         nextWaived == IF waive THEN [limitsWaived EXCEPT ![t] = TRUE] ELSE limitsWaived
         nextPb == IF pausedBy[t] \in {"health", "seed_limit"} THEN [pausedBy EXCEPT ![t] = "none"] ELSE pausedBy
     IN /\ health' = nextHl
        /\ finished' = nextFin
        /\ limitsWaived' = nextWaived
        /\ waiverUntilFinish' = IF waive THEN [waiverUntilFinish EXCEPT ![t] = TRUE] ELSE waiverUntilFinish
        /\ Plan(nextFin, nextPb, nextHl, moving, stopWhenDone, nextWaived, running, queued, limitStop)
  /\ UNCHANGED <<moving, global, own>>

\* Storage move starts: pauses the torrent and hides it from the planner until done.
MoveStarts(t) ==
  /\ ~moving[t]
  /\ LET nextMv == [moving EXCEPT ![t] = TRUE]
     IN /\ moving' = nextMv
        /\ Plan(finished, pausedBy, health, nextMv, stopWhenDone, limitsWaived,
                [running EXCEPT ![t] = FALSE], [queued EXCEPT ![t] = FALSE], limitStop)
  /\ UNCHANGED <<finished, health, limitsWaived, waiverUntilFinish, global, own>>

\* Storage move completes: torrent returns to the planner.
MoveFinishes(t) ==
  /\ moving[t]
  /\ LET nextMv == [moving EXCEPT ![t] = FALSE]
     IN /\ moving' = nextMv
        /\ Plan(finished, pausedBy, health, nextMv, stopWhenDone, limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<finished, health, limitsWaived, waiverUntilFinish, global, own>>

\* The user turns "Stop when done" on or off in Settings, or sets a torrent's own choice. Turning it off never
\* starts a stopped torrent: it stays COMPLETED until the user resumes it.
YouSwitchSettings ==
  /\ global' = ~global
  /\ Plan(finished, pausedBy, health, moving, SwdOf(~global, own), limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<finished, health, limitsWaived, waiverUntilFinish, moving, own>>

YouSetOwn(t, v) ==
  /\ own[t] /= v
  /\ LET nextOwn == [own EXCEPT ![t] = v]
     IN /\ own' = nextOwn
        /\ Plan(finished, pausedBy, health, moving, SwdOf(global, nextOwn), limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<finished, health, limitsWaived, waiverUntilFinish, moving, global>>

\* The user ticks another file of a finished torrent: it has something to download again. A seed_limit stop is
\* released into the queue (engine tick, `releases_seed_stop`), so it downloads the file and stops again when
\* it is finished. The rejected design keeps the tag, leaving an unfinished torrent parked as done.
\* Only a torrent with no health tag is released (a missing SD card leaves it stopped). `gone`: a file it had
\* downloaded is not on disk any more (a staged copy freed at the stop, say), and it goes to Needs your choice
\* instead of downloading everything again. The engine releases in the pass right after the tick, which the model
\* folds into this step.
YouAddFiles(t) ==
  /\ finished[t]
  /\ ~moving[t]
  /\ \E gone \in BOOLEAN :
     LET release == DESIGN /= "addFilesKeepsStop" /\ pausedBy[t] = "seed_limit" /\ health[t] = "none"
         nextFin == [finished EXCEPT ![t] = FALSE]
         nextHl == IF release /\ gone THEN [health EXCEPT ![t] = "files_missing"] ELSE health
         nextPb == IF ~release THEN pausedBy
                   ELSE IF gone THEN [pausedBy EXCEPT ![t] = "health"]
                   ELSE [pausedBy EXCEPT ![t] = "none"]
     IN /\ finished' = nextFin
        /\ health' = nextHl
        /\ Plan(nextFin, nextPb, nextHl, moving, stopWhenDone, limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<limitsWaived, waiverUntilFinish, moving, global, own>>

\* An engine step that has to start librqbit's torrent for a moment: restarting it out of librqbit's error
\* state, or after a full disk has space again. A held torrent (user or seed_limit) is stopped again in the same
\* step, and the planner decides about the rest. The rejected design stops only a user pause and its planner
\* leaves a seed_limit stop alone, which is how the engine behaved before "Stop when done".
EngineRestarts(t) ==
  /\ ~moving[t]
  /\ health[t] = "none"
  /\ ~running[t]
  /\ IF DESIGN = "heldLeftRunning" /\ pausedBy[t] = "seed_limit"
     THEN /\ running' = [running EXCEPT ![t] = TRUE]
          /\ UNCHANGED <<queued, pausedBy, limitStop>>
     ELSE Plan(finished, pausedBy, health, moving, stopWhenDone, limitsWaived,
               [running EXCEPT ![t] = pausedBy[t] \notin {"user", "seed_limit"}], queued, limitStop)
  /\ UNCHANGED <<finished, health, limitsWaived, waiverUntilFinish, moving, global, own>>

\* Android closes Maglev and it starts again. librqbit forgets nothing it persisted, but the engine's first
\* pass decides again what runs; the seed_limit tag is in maglev_meta.json.
AppRestarts ==
  /\ Plan(finished, pausedBy, health, moving, stopWhenDone, limitsWaived,
          [x \in Torrents |-> FALSE], queued, limitStop)
  /\ UNCHANGED <<finished, health, limitsWaived, waiverUntilFinish, moving, global, own>>

Step ==
  \/ AppRestarts
  \/ YouSwitchSettings
  \/ \E t \in Torrents :
       \/ DownloadFinishes(t)
       \/ SeedLimitHits(t)
       \/ YouPause(t)
       \/ YouResume(t)
       \/ HealthTriggers(t)
       \/ HealthClears(t)
       \/ YouRedownload(t)
       \/ MoveStarts(t)
       \/ MoveFinishes(t)
       \/ \E v \in {"default", "on", "off"} : YouSetOwn(t, v)
       \/ YouAddFiles(t)
       \/ EngineRestarts(t)

\* History for OwnOffKeepsSharing: a new seed_limit stop that no ratio or time limit made, on a torrent whose own
\* choice is "off". limitReached: a stop the ratio or time limit made means the limit is reached, and stays so.
Next ==
  /\ Step
  /\ ownOverridden' = [x \in Torrents |->
        ownOverridden[x]
        \/ (pausedBy'[x] = "seed_limit" /\ pausedBy[x] /= "seed_limit" /\ ~limitStop'[x] /\ own'[x] = "off")]
  /\ limitReached' = [x \in Torrents |-> limitReached[x] \/ (pausedBy'[x] = "seed_limit" /\ limitStop'[x])]

Spec == Init /\ [][Next]_vars

\* --- Rules (invariants) ---

\* Active downloading torrents never exceed max_active_downloads.
DownloadSlotsRespected ==
  Cardinality({t \in Torrents : ~finished[t] /\ running[t] /\ ~moving[t]}) <= MaxActiveDownloads

\* Active seeding torrents never exceed max_active_seeds.
SeedSlotsRespected ==
  Cardinality({t \in Torrents : finished[t] /\ running[t] /\ ~moving[t]}) <= MaxActiveSeeds

\* A finished torrent without a seed slot is parked as COMPLETED, never QUEUED.
FinishedNeverQueued ==
  \A t \in Torrents : finished[t] => ~queued[t]

\* A torrent with a health tag never runs.
HealthNeverRuns ==
  \A t \in Torrents : health[t] /= "none" => ~running[t]

\* A user-paused torrent never runs and is never queued.
UserPauseWins ==
  \A t \in Torrents : pausedBy[t] = "user" => (~running[t] /\ ~queued[t])

\* Once the user resumes a torrent past its seed limit, the ratio and time limits never stop it again.
\* ("Stop when done" still can: that is a separate choice, made after.)
WaivedNeverSeedLimited ==
  \A t \in Torrents : limitsWaived[t] => ~(pausedBy[t] = "seed_limit" /\ limitStop[t])

\* The waiver lets a torrent share past a ratio or time limit, so only a torrent that reached one gets it from
\* Resume. (A download answer's waiver, which ends at the finish, is the other way to it.)
WaiverOnlyPastALimit ==
  \A t \in Torrents : limitsWaived[t] => (limitReached[t] \/ waiverUntilFinish[t])

\* A finished torrent with "Stop when done" on never seeds.
NoSeedWhenStopWhenDone ==
  \A t \in Torrents : finished[t] /\ stopWhenDone[t] => ~running[t]

\* A finished torrent with "Stop when done" on stays stopped through Resume, restarts and moves: unless the
\* user paused it, or it waits on a health tag or a move, it is the seed_limit stop (COMPLETED), never a
\* torrent the planner may start.
ResumeKeepsStopped ==
  \A t \in Torrents :
    (finished[t] /\ stopWhenDone[t] /\ ~moving[t] /\ health[t] = "none")
      => pausedBy[t] \in {"user", "seed_limit"}

\* A seed_limit stop is a finished download: a torrent with something left to download is never parked as done.
\* With a health tag it stays stopped until the tag clears (it is shown as paused, not done).
SeedLimitOnlyFinished ==
  \A t \in Torrents : pausedBy[t] = "seed_limit" /\ health[t] = "none" => finished[t]

\* A torrent whose own choice is "off" is never stopped by the switch, whatever Settings say: it keeps sharing
\* (within the seed slots and the ratio and time limits).
OwnOffKeepsSharing ==
  \A t \in Torrents : ~ownOverridden[t]

\* A torrent a health tag holds is never released: it keeps a pause, is not queued and does not run.
\* A download answer clears the tag in the same step as it lets the torrent go.
NeverReleasedWhileTagged ==
  \A t \in Torrents : health[t] /= "none" => (pausedBy[t] /= "none" /\ ~queued[t] /\ ~running[t])

\* The waiver a download answer gave lasts only while the torrent is unfinished: once it is finished
\* again the seed limits apply as before.
WaiverEndsAtFinish ==
  \A t \in Torrents : waiverUntilFinish[t] => (~finished[t] /\ limitsWaived[t])
=============================================================================