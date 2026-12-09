------------------------------ MODULE Torrents ------------------------------
(* Models the torrent lifecycle and scheduler planner across librqbit and Rust:
     - native/maglev-core/src/scheduler.rs (plan, derive_state, Action)
     - native/maglev-core/src/engine.rs (pause, resume, move_storage, tick)

   Two torrents ("a" added before "b") compete for 1 active download slot and
   1 active seed slot while finishing, hitting seed limits, getting paused or
   resumed by the user, triggering health tags, or moving storage.

   "Stop when done" (a switch in Settings, and per torrent): a finished torrent
   with the switch on stops instead of seeding, shown as COMPLETED with the same
   `seed_limit` tag a reached seed limit uses. The variable holds the switch as it
   applies to each torrent: the torrent's own choice, or Settings when it has
   none. Every action ends with one planner pass (`Plan`), as the engine runs a
   pass right after each of them. *)

EXTENDS FiniteSets, Naturals

CONSTANTS
  DESIGN  \* "shipped", "queueFinished", "healthIgnored", "noLimitsWaived",
          \* "waiverWins" or "heldLeftRunning"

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
  moving,        \* [Torrents -> BOOLEAN] files being moved; planner skips it
  stopWhenDone,  \* [Torrents -> BOOLEAN] "Stop when done" applies to this torrent
  limitStop      \* [Torrents -> BOOLEAN] history only: the last seed_limit stop came from the ratio or time limit

vars == <<finished, running, queued, pausedBy, health, limitsWaived, moving, stopWhenDone, limitStop>>

TypeOK ==
  /\ finished \in [Torrents -> BOOLEAN]
  /\ running \in [Torrents -> BOOLEAN]
  /\ queued \in [Torrents -> BOOLEAN]
  /\ pausedBy \in [Torrents -> {"none", "user", "seed_limit", "health"}]
  /\ health \in [Torrents -> {"none", "files_missing"}]
  /\ limitsWaived \in [Torrents -> BOOLEAN]
  /\ moving \in [Torrents -> BOOLEAN]
  /\ stopWhenDone \in [Torrents -> BOOLEAN]
  /\ limitStop \in [Torrents -> BOOLEAN]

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
  /\ moving = [t \in Torrents |-> FALSE]
  /\ stopWhenDone \in [Torrents -> BOOLEAN]
  /\ limitStop = [t \in Torrents |-> FALSE]

\* A running download finishes all selected pieces.
DownloadFinishes(t) ==
  /\ ~finished[t]
  /\ running[t]
  /\ ~moving[t]
  /\ LET nextFin == [finished EXCEPT ![t] = TRUE]
     IN /\ finished' = nextFin
        /\ Plan(nextFin, pausedBy, health, moving, stopWhenDone, limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<health, limitsWaived, moving, stopWhenDone>>

\* A seeding torrent hits its ratio or time limit (unless waived, in the shipped design).
SeedLimitHits(t) ==
  /\ finished[t]
  /\ running[t]
  /\ ~moving[t]
  /\ (DESIGN = "noLimitsWaived" \/ ~limitsWaived[t])
  /\ LET nextPb == [pausedBy EXCEPT ![t] = "seed_limit"]
     IN Plan(finished, nextPb, health, moving, stopWhenDone, limitsWaived, running, queued,
             [limitStop EXCEPT ![t] = TRUE])
  /\ UNCHANGED <<finished, health, limitsWaived, moving, stopWhenDone>>

\* The user pauses a torrent (rejected while moving).
YouPause(t) ==
  /\ ~moving[t]
  /\ pausedBy[t] /= "user"
  /\ LET nextPb == [pausedBy EXCEPT ![t] = "user"]
     IN Plan(finished, nextPb, health, moving, stopWhenDone, limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<finished, health, limitsWaived, moving, stopWhenDone>>

\* The user resumes a paused torrent (rejected while moving or while a health tag is set).
\* Resuming a seed_limit-paused torrent sets limits_waived = TRUE. A finished torrent with "Stop when done"
\* on is not let go at all: it keeps (or gets) the seed_limit tag and nothing is waived.
YouResume(t) ==
  /\ ~moving[t]
  /\ health[t] = "none"
  /\ pausedBy[t] \in {"user", "seed_limit"}
  /\ LET keep == DESIGN /= "waiverWins" /\ finished[t] /\ stopWhenDone[t]
         nextWaived == IF ~keep /\ pausedBy[t] = "seed_limit" THEN [limitsWaived EXCEPT ![t] = TRUE] ELSE limitsWaived
         nextPb == [pausedBy EXCEPT ![t] = IF keep THEN "seed_limit" ELSE "none"]
         nextLs == IF keep THEN [limitStop EXCEPT ![t] = FALSE] ELSE limitStop
     IN /\ limitsWaived' = nextWaived
        /\ Plan(finished, nextPb, health, moving, stopWhenDone, nextWaived, running, queued, nextLs)
  /\ UNCHANGED <<finished, health, moving, stopWhenDone>>

\* File health check detects missing files on disk.
HealthTriggers(t) ==
  /\ ~moving[t]
  /\ health[t] = "none"
  /\ LET nextHl == [health EXCEPT ![t] = "files_missing"]
     IN /\ health' = nextHl
        /\ Plan(finished, pausedBy, nextHl, moving, stopWhenDone, limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<finished, limitsWaived, moving, stopWhenDone>>

\* User rechecks or relocates files, clearing the health tag.
HealthClears(t) ==
  /\ ~moving[t]
  /\ health[t] /= "none"
  /\ LET nextHl == [health EXCEPT ![t] = "none"]
         nextPb == IF pausedBy[t] = "health" THEN [pausedBy EXCEPT ![t] = "none"] ELSE pausedBy
     IN /\ health' = nextHl
        /\ Plan(finished, nextPb, nextHl, moving, stopWhenDone, limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<finished, limitsWaived, moving, stopWhenDone>>

\* Storage move starts: pauses the torrent and hides it from the planner until done.
MoveStarts(t) ==
  /\ ~moving[t]
  /\ LET nextMv == [moving EXCEPT ![t] = TRUE]
     IN /\ moving' = nextMv
        /\ Plan(finished, pausedBy, health, nextMv, stopWhenDone, limitsWaived,
                [running EXCEPT ![t] = FALSE], [queued EXCEPT ![t] = FALSE], limitStop)
  /\ UNCHANGED <<finished, health, limitsWaived, stopWhenDone>>

\* Storage move completes: torrent returns to the planner.
MoveFinishes(t) ==
  /\ moving[t]
  /\ LET nextMv == [moving EXCEPT ![t] = FALSE]
     IN /\ moving' = nextMv
        /\ Plan(finished, pausedBy, health, nextMv, stopWhenDone, limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<finished, health, limitsWaived, stopWhenDone>>

\* The user turns "Stop when done" on or off, in Settings or for this torrent alone. Turning it off never starts
\* a stopped torrent: it stays COMPLETED until the user resumes it.
YouSwitch(t) ==
  /\ LET nextSwd == [stopWhenDone EXCEPT ![t] = ~stopWhenDone[t]]
     IN /\ stopWhenDone' = nextSwd
        /\ Plan(finished, pausedBy, health, moving, nextSwd, limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<finished, health, limitsWaived, moving>>

\* The user ticks another file of a finished torrent: it has something to download again. A seed_limit stop
\* keeps its tag, and Resume downloads the new file.
YouAddFiles(t) ==
  /\ finished[t]
  /\ ~moving[t]
  /\ LET nextFin == [finished EXCEPT ![t] = FALSE]
     IN /\ finished' = nextFin
        /\ Plan(nextFin, pausedBy, health, moving, stopWhenDone, limitsWaived, running, queued, limitStop)
  /\ UNCHANGED <<health, limitsWaived, moving, stopWhenDone>>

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
  /\ UNCHANGED <<finished, health, limitsWaived, moving, stopWhenDone>>

\* Android closes Maglev and it starts again. librqbit forgets nothing it persisted, but the engine's first
\* pass decides again what runs; the seed_limit tag is in maglev_meta.json.
AppRestarts ==
  /\ Plan(finished, pausedBy, health, moving, stopWhenDone, limitsWaived,
          [x \in Torrents |-> FALSE], queued, limitStop)
  /\ UNCHANGED <<finished, health, limitsWaived, moving, stopWhenDone>>

Next ==
  \/ AppRestarts
  \/ \E t \in Torrents :
       \/ DownloadFinishes(t)
       \/ SeedLimitHits(t)
       \/ YouPause(t)
       \/ YouResume(t)
       \/ HealthTriggers(t)
       \/ HealthClears(t)
       \/ MoveStarts(t)
       \/ MoveFinishes(t)
       \/ YouSwitch(t)
       \/ YouAddFiles(t)
       \/ EngineRestarts(t)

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
=============================================================================
