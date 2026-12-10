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

   A link download in an error with an automatic retry scheduled (Kotlin's AutoRetry, which retries only while the
   setting is on and, without Keep trying, for three rounds) is "retrying": it counts as writing. Once no retry is
   scheduled it is "failed" and writes nothing until you tap Retry. A failed one can be scheduled again (auto-retry
   turned back on, Keep trying turned on after the rounds ran out) without anyone checking the room, so the retry
   itself is admitted like a resume when it fires (http_dl/driver/actions.rs retry), and held as Storage full without
   the room.

   A transfer is "idle" when it writes nothing and nothing says when it will: queued past the slot limit, or one that
   a missing seeder keeps from writing. It may start later on its own (the planner starts it without a resume check);
   the storage guard pauses it again if the room ran out. A transfer held by a rule other than storage (Wi-Fi only,
   a schedule, battery) is "rule": it writes nothing either, but when the rule lifts it is admitted like a resume,
   under the same lock, and held as Storage full without the room. A transfer paused by you, or held as Storage full,
   writes nothing until a resume or the free-space poll admits it.

   Resume all is Kotlin calling resume on each paused transfer in turn, and the free-space poll can clear several
   Storage full holds in one pass, so admissions for different transfers can land in any order.

   Code: engine/control.rs resume_with, engine/health.rs set_health and engine/tick.rs apply_action for a rule's
   lift into a slot or into the queue (torrents), http_dl/driver/actions.rs resume and retry, and
   http_dl/driver/govern.rs, which also admits a rule's lift (link downloads). Each takes the admission lock (Downloads::admission()), sums what
   the writing transfers on the volume still need (torrent_writer_rows, Downloads::writer_rows), checks
   remaining + others against the reserve (storage_guard::resume_fits) and writes the outcome, all before letting the
   lock go: one step here. *)
EXTENDS Naturals, FiniteSets

CONSTANTS
  DESIGN  \* "shipped"; "countsIdle" (others also counted every idle transfer at its full need, the code before this
          \* fix); "ownNeed" (each resume checked only its own need); "noLock" (others are counted, but the check and
          \* the change it allows are two steps); "countsFailed" (others counted every link download in a retryable
          \* error, whether a retry was scheduled or not); "ruleUnchecked" (a rule's lift let the transfer go with no
          \* check, the code before this fix); "retryUnchecked" (a scheduled retry started the download with no check,
          \* the code before this fix); "startupRelabels" (a new engine's startup hold took over a rule's tag, and its
          \* lift let the transfer go with no check, the link downloads' code before this fix)

Transfers == {"a", "b", "c"}
\* a and b start paused by you; c is idle (queued past the slot limit, say).
Need == [t \in Transfers |-> IF t = "c" THEN 3 ELSE 2]
\* Room above the reserve: a and b fit together, so do c and one of them, but not all three.
Free == 5

VARIABLES
  st,    \* each transfer: "user" (paused by you), "held" (Storage full), "writing", "idle", "rule" (held by a rule
         \* other than storage), "retrying" (an error with a retry scheduled), "failed" (an error, no retry) or
         \* "startup" (startupRelabels only: a rule-held transfer relabelled as the engine's startup hold)
  seen,  \* noLock only: what a resume or poll found before it wrote its outcome: "none", "go" or "hold"
  over   \* an admission let a transfer go while what the writing transfers need, with it, was more than free

vars == <<st, seen, over>>

States == {"user", "held", "writing", "idle", "rule", "retrying", "failed", "startup"}

TypeOK ==
  /\ st \in [Transfers -> States]
  /\ seen \in [Transfers -> {"none", "go", "hold"}]
  /\ over \in BOOLEAN

RECURSIVE SumNeed(_)
SumNeed(S) == IF S = {} THEN 0 ELSE LET x == CHOOSE x \in S : TRUE IN Need[x] + SumNeed(S \ {x})

\* What the admission counts: the transfers writing, and the errored ones a scheduled retry starts without a check.
Writing == {t \in Transfers : st[t] \in {"writing", "retrying"}}
Idle == {t \in Transfers : st[t] \in {"idle", "rule"}}
Failed == {t \in Transfers : st[t] = "failed"}

\* t has room next to what is really being written.
Room(t) == Need[t] + SumNeed(Writing \ {t}) <= Free

\* The admission rule for t at this moment.
Fits(t) ==
  CASE DESIGN = "ownNeed" -> Need[t] <= Free
    [] DESIGN = "countsIdle" -> Need[t] + SumNeed((Writing \cup Idle) \ {t}) <= Free
    [] DESIGN = "countsFailed" -> Need[t] + SumNeed((Writing \cup Failed) \ {t}) <= Free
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

\* A rule other than storage lifts (Wi-Fi is back, the schedule opens): the transfer is admitted like a resume, under
\* the same lock, and held as Storage full without the room. With the room it takes a slot (writing) or waits in the
\* queue past the slot limit (idle); the check is the same either way, since the lift clears the rule's tag and the
\* planner's later start from the queue is checked by no one. ruleUnchecked lets it go whatever the room.
RuleLifts(t) ==
  /\ st[t] = "rule"
  /\ IF DESIGN = "ruleUnchecked" \/ Fits(t)
       THEN \/ Go(t)
            \/ st' = [st EXCEPT ![t] = "idle"] /\ UNCHANGED over
       ELSE st' = [st EXCEPT ![t] = "held"] /\ UNCHANGED over
  /\ UNCHANGED seen

\* You pause t (the banner's "Pause it", or a row's Pause): it gives its room back.
Pause(t) ==
  /\ st[t] \in {"writing", "idle", "held", "rule", "retrying", "failed"}
  /\ seen[t] = "none"
  /\ st' = [st EXCEPT ![t] = "user"]
  /\ UNCHANGED <<seen, over>>

\* An idle transfer starts on its own: a slot frees, its rule clears, a seeder turns up. No resume check: the storage
\* guard pauses it if the room ran out.
Starts(t) ==
  /\ st[t] = "idle"
  /\ st' = [st EXCEPT ![t] = "writing"]
  /\ UNCHANGED <<seen, over>>

\* A writing transfer stops writing for now: an older torrent takes its slot or its peers go (idle), or a rule turns
\* on (rule).
Stops(t) ==
  /\ st[t] = "writing"
  /\ \E s \in {"idle", "rule"} : st' = [st EXCEPT ![t] = s]
  /\ UNCHANGED <<seen, over>>

\* A link download fails: with auto-retry on and rounds left Kotlin schedules a retry and tells the engine
\* (nativeSetRetrying); without, it just fails.
Fails(t) ==
  /\ st[t] = "writing"
  /\ \E s \in {"retrying", "failed"} : st' = [st EXCEPT ![t] = s]
  /\ UNCHANGED <<seen, over>>

\* The scheduled retry fires. It was counted while scheduled, but it may have been scheduled again after it failed
\* (Rearms) when others had taken the room meanwhile, so it is admitted like a resume, under the same lock, and held
\* as Storage full without the room. retryUnchecked starts it whatever the room.
RetryFires(t) ==
  /\ st[t] = "retrying"
  /\ IF DESIGN = "retryUnchecked" \/ Fits(t) THEN Go(t) ELSE st' = [st EXCEPT ![t] = "held"] /\ UNCHANGED over
  /\ UNCHANGED seen

\* No retry is scheduled any more: the rounds ran out, or auto-retry was turned off.
GivesUp(t) ==
  /\ st[t] = "retrying"
  /\ st' = [st EXCEPT ![t] = "failed"]
  /\ UNCHANGED <<seen, over>>

\* A retry is scheduled again for a failed download: auto-retry turned back on, or Keep trying turned on after the
\* rounds ran out (Kotlin's AutoRetry.onDownloads). Nothing checks the room here; the retry's own admission does.
Rearms(t) ==
  /\ st[t] = "failed"
  /\ st' = [st EXCEPT ![t] = "retrying"]
  /\ UNCHANGED <<seen, over>>

\* The app restarts while a rule holds t, and the new engine holds every restored transfer under its startup hold
\* until Kotlin's first pass. Shipped, a rule-held transfer keeps its rule's tag through the hold (scheduler::plan,
\* http_dl/driver/govern.rs), so nothing changes here and its later lift is RuleLifts. A writing transfer goes under
\* the hold too and its lift is checked by no one, but every check counts it as a writer meanwhile, so it stays
\* "writing" here. startupRelabels: the hold took over the tag...
Relabels(t) ==
  /\ DESIGN = "startupRelabels"
  /\ st[t] = "rule"
  /\ st' = [st EXCEPT ![t] = "startup"]
  /\ UNCHANGED <<seen, over>>

\* ...and the hold's lift, which puts back what was running before the engine started, is checked by no one.
StartupLifts(t) ==
  /\ st[t] = "startup"
  /\ Go(t)
  /\ UNCHANGED seen

Next == \E t \in Transfers :
  Admit(t) \/ PollClears(t) \/ Check(t) \/ Commit(t) \/ RuleLifts(t) \/ Pause(t) \/ Starts(t) \/ Stops(t)
    \/ Fails(t) \/ RetryFires(t) \/ GivesUp(t) \/ Rearms(t) \/ Relabels(t) \/ StartupLifts(t)

Spec == Init /\ [][Next]_vars /\ \A t \in Transfers : SF_vars(PollClears(t))

\* No admission (a resume, the poll's clear, a rule's lift) lets a transfer go without room for it and the transfers
\* writing next to it. (Free is fixed and an idle transfer that starts on its own is the storage guard's to catch, so
\* this is about admissions only.)
NoAdmissionOvercommits == ~over

\* A transfer held as Storage full comes back: it stays held for ever only if, from some point on, the transfers
\* really writing leave it no room for ever. An idle, rule-held or failed transfer must not hold it back.
HeldComesBack == \A t \in Transfers : <>[](st[t] = "held") => <>[](~Room(t))
=============================================================================
