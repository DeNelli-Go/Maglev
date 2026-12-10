------------------------------ MODULE ResumeAll ------------------------------
(* Two paused transfers, a third that writes nothing for now, and the room they share. TransferRules.tla checks one
   transfer against free space; this module checks what one-at-a-time checks miss: transfers that each fit alone but
   not together, and a transfer that writes nothing holding the others back for ever.

   Free space is fixed here (a statvfs reading does not move until bytes are written), and each transfer's need is
   what it still has to write, in units above the storage guard's reserve.

   A transfer is "writing" when it runs, or will start next without a tap: a torrent in, or next in line for, a
   download slot (the planner's added_at order, up to max_active_downloads; one the storage guard paused counts here,
   since the guard lets it go at the same free space a resume is checked against), or a link download that is
   resolving, downloading, retrying an error by itself, or queued for a slot that is free now.

   A transfer is "idle" when it writes nothing and nothing says when it will: queued past the slot limit, held by a
   rule other than storage (Wi-Fi only, a schedule, battery), or one that a missing seeder keeps from writing. It may
   start later on its own (the planner starts it without a resume check); the storage guard pauses it again if the
   room ran out. A transfer paused by you, or held as Storage full, writes nothing until a resume or the free-space
   poll admits it.

   Resume all is Kotlin calling resume on each paused transfer in turn, and the free-space poll can clear several
   Storage full holds in one pass, so admissions for different transfers can land in any order.

   Code: engine/control.rs resume_with and engine/health.rs set_health (torrents), http_dl/driver/actions.rs resume
   and http_dl/driver/govern.rs (link downloads). Each takes the admission lock (Downloads::admission()), sums what
   the writing transfers on the volume still need (torrent_writer_rows, Downloads::writer_rows), checks
   remaining + others against the reserve (storage_guard::resume_fits) and writes the outcome, all before letting the
   lock go: one step here. *)
EXTENDS Naturals, FiniteSets

CONSTANTS
  DESIGN  \* "shipped"; "countsIdle" (others also counted every idle transfer at its full need, the code before this
          \* fix); "ownNeed" (each resume checked only its own need); "noLock" (others are counted, but the check and
          \* the change it allows are two steps)

Transfers == {"a", "b", "c"}
\* a and b start paused by you; c is idle (queued past the slot limit, say).
Need == [t \in Transfers |-> IF t = "c" THEN 3 ELSE 2]
\* Room above the reserve: a and b fit together, so do c and one of them, but not all three.
Free == 5

VARIABLES
  st,    \* each transfer: "user" (paused by you), "held" (Storage full), "writing" or "idle"
  seen,  \* noLock only: what a resume or poll found before it wrote its outcome: "none", "go" or "hold"
  over   \* an admission let a transfer go while what the writing transfers need, with it, was more than free

vars == <<st, seen, over>>

States == {"user", "held", "writing", "idle"}

TypeOK ==
  /\ st \in [Transfers -> States]
  /\ seen \in [Transfers -> {"none", "go", "hold"}]
  /\ over \in BOOLEAN

RECURSIVE SumNeed(_)
SumNeed(S) == IF S = {} THEN 0 ELSE LET x == CHOOSE x \in S : TRUE IN Need[x] + SumNeed(S \ {x})

Writing == {t \in Transfers : st[t] = "writing"}
Idle == {t \in Transfers : st[t] = "idle"}

\* t has room next to what is really being written.
Room(t) == Need[t] + SumNeed(Writing \ {t}) <= Free

\* The admission rule for t at this moment.
Fits(t) ==
  CASE DESIGN = "ownNeed" -> Need[t] <= Free
    [] DESIGN = "countsIdle" -> Need[t] + SumNeed((Writing \cup Idle) \ {t}) <= Free
    [] OTHER -> Room(t)

Waiting(t) == st[t] \in {"user", "held"}

\* Letting t go: writes it, and notes an overcommit.
Go(t) ==
  /\ st' = [st EXCEPT ![t] = "writing"]
  /\ over' = (over \/ ~Room(t))

Init ==
  /\ st = [t \in Transfers |-> IF t = "c" THEN "idle" ELSE "user"]
  /\ seen = [t \in Transfers |-> "none"]
  /\ over = FALSE

\* You resume t (one tap, or Resume all reaching it): with room it writes, without it stays held as Storage full.
Admit(t) ==
  /\ DESIGN /= "noLock"
  /\ Waiting(t)
  /\ IF Fits(t) THEN Go(t) ELSE st' = [st EXCEPT ![t] = "held"] /\ UNCHANGED over
  /\ UNCHANGED seen

\* The free-space poll (Kotlin's 60 s poll and set_health for a torrent, the governance pass for a link download)
\* lets a held transfer go once the rule passes. It runs again and again, so it is fair: strong fairness, because
\* other transfers starting and stopping can turn the room on and off.
PollClears(t) ==
  /\ DESIGN /= "noLock"
  /\ st[t] = "held"
  /\ Fits(t)
  /\ Go(t)
  /\ UNCHANGED seen

\* noLock: the check reads the room...
Check(t) ==
  /\ DESIGN = "noLock"
  /\ Waiting(t)
  /\ seen[t] = "none"
  /\ seen' = [seen EXCEPT ![t] = IF Fits(t) THEN "go" ELSE "hold"]
  /\ UNCHANGED <<st, over>>

\* ...and the outcome is written later, after other checks may have read the same room.
Commit(t) ==
  /\ DESIGN = "noLock"
  /\ seen[t] /= "none"
  /\ IF seen[t] = "go" THEN Go(t) ELSE st' = [st EXCEPT ![t] = "held"] /\ UNCHANGED over
  /\ seen' = [seen EXCEPT ![t] = "none"]

\* You pause t (the banner's "Pause it", or a row's Pause): it gives its room back.
Pause(t) ==
  /\ st[t] \in {"writing", "idle", "held"}
  /\ seen[t] = "none"
  /\ st' = [st EXCEPT ![t] = "user"]
  /\ UNCHANGED <<seen, over>>

\* An idle transfer starts on its own: a slot frees, its rule clears, a seeder turns up. No resume check: the storage
\* guard pauses it if the room ran out.
Starts(t) ==
  /\ st[t] = "idle"
  /\ st' = [st EXCEPT ![t] = "writing"]
  /\ UNCHANGED <<seen, over>>

\* A writing transfer stops writing for now: a rule turns on, an older torrent takes its slot, its peers go.
Stops(t) ==
  /\ st[t] = "writing"
  /\ st' = [st EXCEPT ![t] = "idle"]
  /\ UNCHANGED <<seen, over>>

Next == \E t \in Transfers :
  Admit(t) \/ PollClears(t) \/ Check(t) \/ Commit(t) \/ Pause(t) \/ Starts(t) \/ Stops(t)

Spec == Init /\ [][Next]_vars /\ \A t \in Transfers : SF_vars(PollClears(t))

\* No admission lets a transfer go without room for it and the transfers writing next to it. (Free is fixed and an
\* idle transfer that starts on its own is the storage guard's to catch, so this is about admissions only.)
NoAdmissionOvercommits == ~over

\* A transfer held as Storage full comes back: it stays held for ever only if, from some point on, the transfers
\* really writing leave it no room for ever. An idle transfer must not hold it back.
HeldComesBack == \A t \in Transfers : <>[](st[t] = "held") => <>[](~Room(t))
=============================================================================
