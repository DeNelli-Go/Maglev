------------------------------ MODULE ResumeAll ------------------------------
(* Two paused transfers and the room they share. TransferRules.tla checks one transfer against free space;
   this module checks what one-at-a-time checks miss: two transfers that each fit alone but not together.

   Free space is fixed here (a statvfs reading does not move until bytes are written), and each transfer's
   need is what it still has to write, in units above the storage guard's reserve. A transfer "writes" when
   nothing stops it from writing on its own: running, queued, or held by a rule other than storage, which
   lets it go by itself when the rule clears. A transfer paused by you, or held as Storage full, writes
   nothing until a resume or the free-space poll admits it.

   Resume all is Kotlin calling resume on each paused transfer in turn, and the free-space poll can clear
   several Storage full holds in one pass, so admissions for different transfers can land in any order.

   Code: engine/control.rs resume_with and engine/health.rs set_health (torrents), http_dl/driver/actions.rs
   resume and http_dl/driver/govern.rs (link downloads). Each takes driver::RESUME_ADMISSION, sums what the
   other writers on the volume still need (torrent_writers_need, writers_need), checks
   remaining + others against the reserve (storage_guard::resume_fits) and writes the outcome, all before
   letting the lock go: one step here. *)
EXTENDS Naturals, FiniteSets

CONSTANTS
  DESIGN  \* "shipped", "ownNeed" (each resume checks only its own need, the code before this fix) or
          \* "noLock" (others are counted, but the check and the change it allows are two steps)

Transfers == {"a", "b", "c"}
\* a and b start paused by you, c is held by a rule (Wi-Fi only, say) and goes on by itself.
Need == [t \in Transfers |-> IF t = "c" THEN 1 ELSE 2]
\* Room above the reserve: a and c fit together, so do b and c, but not all three.
Free == 4

VARIABLES
  st,   \* each transfer: "user" (paused by you), "held" (Storage full), "writing" (running or queued) or
        \* "rule" (held by a rule other than storage: it writes once the rule clears, no check)
  seen  \* noLock only: what a resume or poll found before it wrote its outcome: "none", "go" or "hold"

vars == <<st, seen>>

States == {"user", "held", "writing", "rule"}

TypeOK ==
  /\ st \in [Transfers -> States]
  /\ seen \in [Transfers -> {"none", "go", "hold"}]

RECURSIVE SumNeed(_)
SumNeed(S) == IF S = {} THEN 0 ELSE LET x == CHOOSE x \in S : TRUE IN Need[x] + SumNeed(S \ {x})

\* Transfers that will write without anyone tapping anything.
Writers == {t \in Transfers : st[t] \in {"writing", "rule"}}

\* The admission rule for t at this moment.
Fits(t) ==
  IF DESIGN = "ownNeed" THEN Need[t] <= Free
  ELSE Need[t] + SumNeed(Writers \ {t}) <= Free

Waiting(t) == st[t] \in {"user", "held"}

Init ==
  /\ st = [t \in Transfers |-> IF t = "c" THEN "rule" ELSE "user"]
  /\ seen = [t \in Transfers |-> "none"]

\* You resume t (one tap, or Resume all reaching it): with room it writes, without it stays held as
\* Storage full. The free-space poll (HealthClears in TransferRules.tla) clearing a hold is the same step on
\* a "held" transfer, so this action stands for both.
Admit(t) ==
  /\ DESIGN /= "noLock"
  /\ Waiting(t)
  /\ st' = [st EXCEPT ![t] = IF Fits(t) THEN "writing" ELSE "held"]
  /\ UNCHANGED seen

\* noLock: the check reads the room...
Check(t) ==
  /\ DESIGN = "noLock"
  /\ Waiting(t)
  /\ seen[t] = "none"
  /\ seen' = [seen EXCEPT ![t] = IF Fits(t) THEN "go" ELSE "hold"]
  /\ UNCHANGED st

\* ...and the outcome is written later, after other checks may have read the same room.
Commit(t) ==
  /\ DESIGN = "noLock"
  /\ seen[t] /= "none"
  /\ st' = [st EXCEPT ![t] = IF seen[t] = "go" THEN "writing" ELSE "held"]
  /\ seen' = [seen EXCEPT ![t] = "none"]

\* You pause t (the banner's "Pause it", or a row's Pause): it gives its room back.
Pause(t) ==
  /\ st[t] \in {"writing", "rule", "held"}
  /\ seen[t] = "none"
  /\ st' = [st EXCEPT ![t] = "user"]
  /\ UNCHANGED seen

\* A rule turns on or off for a transfer that writes. Either way it still writes on its own.
RuleFlips(t) ==
  /\ st[t] \in {"writing", "rule"}
  /\ st' = [st EXCEPT ![t] = IF st[t] = "writing" THEN "rule" ELSE "writing"]
  /\ UNCHANGED seen

Next == \E t \in Transfers : Admit(t) \/ Check(t) \/ Commit(t) \/ Pause(t) \/ RuleFlips(t)

Spec == Init /\ [][Next]_vars

\* What the transfers that will write still need leaves the reserve free. Free is fixed and nothing
\* starts over it to begin with, so this breaks only when an admission let a transfer go without room for
\* it and the others.
ResumeNeverOvercommits == SumNeed(Writers) <= Free
=============================================================================
