------------------------------ MODULE MessageBar ------------------------------
(* The message bar above Transfers: one bar for the things that are not one
   download (links being added, storage, a rule holding work, Boost, a copied
   link). Things come and go with the screen's polls; you can swipe the bar
   away, take that back with Undo for 5 s (which puts back only what that swipe
   hid), and a batch that ends with everything in plays the train before its
   item goes. A thing the poll stops seeing may be back a moment later (a read
   that failed, Boost idle between two files): it is forgotten from what the
   swipe hid only once it has been gone for good (the code waits 3 s).

   The rules worth checking: a thing that is new since your swipe always shows
   the bar, a bar you swiped away stays away until then, a bar you didn't swipe
   away stays while anything holds, and the bar is never drawn with nothing in
   it. *)

CONSTANTS
  Things,    \* item keys, e.g. {"adding", "storage"}
  Adding,    \* the key whose end plays the train
  Pinned,    \* the keys a swipe never hides: storage full stops every download,
             \* and links being added hold their only Stop adding
  DESIGN     \* "forgets" (MessageBar.cfg), "remembers", "trainIgnoresSwipe",
             \* "keepsHidden", "restoresBefore", "hidesDanger", "hidesAdding"
             \* or "forgetsAtOnce"

VARIABLES
  items,       \* what holds now, as the last poll saw it
  gone,        \* things the poll stopped seeing that may still come back (grace)
  dismissed,   \* the keys the bar held when you swiped it away
  swiped,      \* the keys your last swipe hid, which Undo shows again
  before,      \* dismissed as it was before the swipe (only the rejected Undo reads it)
  undoOpen,    \* the "Message bar hidden." toast still offers Undo
  arriving,    \* the train is playing
  fresh,       \* ghost: things that appeared since your last swipe
  hiddenByYou, \* ghost: you swiped and nothing new has come since
  goneHidden,  \* ghost: things you hid that the poll stopped seeing for now
  swipedOnTrain \* ghost: your swipe was taken while the train played

vars == <<items, gone, dismissed, swiped, before, undoOpen, arriving, fresh, hiddenByYou, goneHidden, swipedOnTrain>>

Shown == arriving \/ (items \ dismissed) # {}

\* When something new brings the bar back it shows every item it holds, so all
\* of them are on screen again and none stays hidden. The rejected designs
\* "keepsHidden" (the first one shipped) and "restoresBefore" (tried on top of
\* it) kept the old keys hidden behind the new one.
Revives == DESIGN \notin {"keepsHidden", "restoresBefore"}

\* What a swipe can hide. The rejected design "hidesDanger" hid storage full
\* with the rest, so nothing on screen said why every download had stopped.
\* The rejected design "hidesAdding" let a swipe hide links being added, and
\* with them the only Stop adding while the batch runs.
Hideable == CASE DESIGN = "hidesDanger" -> Things
              [] DESIGN = "hidesAdding" -> Things \ (Pinned \ {Adding})
              [] OTHER -> Things \ Pinned

TypeOK ==
  /\ items \subseteq Things
  /\ gone \subseteq Things
  /\ items \cap gone = {}
  /\ dismissed \subseteq Things
  /\ swiped \subseteq Things
  /\ before \subseteq Things
  /\ undoOpen \in BOOLEAN
  /\ arriving \in BOOLEAN
  /\ fresh \subseteq Things
  /\ hiddenByYou \in BOOLEAN
  /\ swipedOnTrain \in BOOLEAN
  /\ goneHidden \subseteq gone

Init ==
  /\ items = {}
  /\ gone = {}
  /\ dismissed = {}
  /\ swiped = {}
  /\ before = {}
  /\ undoOpen = FALSE
  /\ arriving = FALSE
  /\ fresh = {}
  /\ hiddenByYou = FALSE
  /\ goneHidden = {}
  /\ swipedOnTrain = FALSE

\* A poll sees a new thing. A pinned one shows by itself (it is never
\* dismissed), so it doesn't bring back what the swipe hid.
ThingAppears(t) ==
  /\ t \notin items
  /\ t \notin gone
  /\ items' = items \cup {t}
  /\ dismissed' = IF Revives /\ t \notin dismissed /\ t \in Hideable THEN {} ELSE dismissed
  /\ fresh' = fresh \cup {t}
  /\ hiddenByYou' = (hiddenByYou /\ (t \in dismissed \/ t \notin Hideable))
  /\ UNCHANGED <<gone, swiped, before, undoOpen, arriving, goneHidden, swipedOnTrain>>

\* A poll no longer sees it. It may be back in a moment, so the shipped design
\* still counts it as hidden. The rejected design "forgetsAtOnce" (the first
\* build) forgot it at once, so one failed read brought back the bar you hid.
ThingLeaves(t) ==
  /\ t \in items
  /\ items' = items \ {t}
  /\ gone' = gone \cup {t}
  /\ goneHidden' = IF t \in dismissed THEN goneHidden \cup {t} ELSE goneHidden
  /\ dismissed' = IF DESIGN = "forgetsAtOnce" THEN dismissed \ {t} ELSE dismissed
  /\ fresh' = fresh \ {t}
  /\ UNCHANGED <<swiped, before, undoOpen, arriving, hiddenByYou, swipedOnTrain>>

\* It is back before its grace ended: the same thing, not news. When it was
\* not hidden it shows; when the design forgot it, it counts as new.
ThingReturns(t) ==
  /\ t \in gone
  /\ items' = items \cup {t}
  /\ gone' = gone \ {t}
  /\ goneHidden' = goneHidden \ {t}
  /\ dismissed' = IF Revives /\ t \notin dismissed /\ t \in Hideable THEN {} ELSE dismissed
  /\ fresh' = IF t \in dismissed THEN fresh ELSE fresh \cup {t}
  /\ hiddenByYou' = (hiddenByYou /\ (t \in dismissed \/ t \notin Hideable))
  /\ UNCHANGED <<swiped, before, undoOpen, arriving, swipedOnTrain>>

\* It has been gone for good: the shipped design forgets it was dismissed, so
\* the same thing coming back later is new.
ThingForgotten(t) ==
  /\ t \in gone
  /\ gone' = gone \ {t}
  /\ goneHidden' = goneHidden \ {t}
  /\ dismissed' = IF DESIGN = "remembers" THEN dismissed ELSE dismissed \ {t}
  /\ UNCHANGED <<items, swiped, before, undoOpen, arriving, fresh, hiddenByYou, swipedOnTrain>>

\* The batch the bar showed as adding ends with everything in: its item goes
\* and the train plays on the bar.
BatchArrives ==
  /\ Adding \in items
  /\ Adding \notin dismissed
  /\ ~arriving
  /\ items' = items \ {Adding}
  /\ dismissed' = dismissed \ {Adding}
  /\ fresh' = fresh \ {Adding}
  /\ arriving' = TRUE
  /\ UNCHANGED <<gone, swiped, before, undoOpen, hiddenByYou, goneHidden, swipedOnTrain>>

TrainDocks ==
  /\ arriving
  /\ arriving' = FALSE
  /\ swipedOnTrain' = FALSE
  /\ UNCHANGED <<items, gone, dismissed, swiped, before, undoOpen, fresh, hiddenByYou, goneHidden>>

\* You swipe the bar away. The bar can't be swiped while the train plays: a
\* swipe then would hide nothing while the train keeps the bar drawn. The
\* rejected design takes the swipe anyway and the train plays on. A pinned
\* item stays, so the bar stays drawn with it.
YouSwipe ==
  /\ Shown
  /\ ~hiddenByYou
  /\ (~arriving \/ DESIGN = "trainIgnoresSwipe")
  /\ swiped' = (items \ dismissed) \cap Hideable
  /\ swiped' # {}
  /\ swipedOnTrain' = arriving
  /\ before' = dismissed
  /\ dismissed' = dismissed \cup (items \cap Hideable)
  /\ undoOpen' = TRUE
  /\ fresh' = {}
  /\ hiddenByYou' = TRUE
  /\ goneHidden' = goneHidden \cap dismissed
  /\ UNCHANGED <<items, gone, arriving>>

\* Undo shows again what this swipe hid and keeps every other key as it is
\* now. The rejected design put back the whole set from before the swipe: a
\* key that left after the swipe and came back as new was in that old set, so
\* Undo hid the new thing.
YouUndo ==
  /\ undoOpen
  /\ dismissed' = IF DESIGN = "restoresBefore"
                     THEN before \cap items
                     ELSE dismissed \ swiped
  /\ undoOpen' = FALSE
  /\ hiddenByYou' = FALSE
  /\ UNCHANGED <<items, gone, swiped, before, arriving, fresh, goneHidden, swipedOnTrain>>

UndoTimesOut ==
  /\ undoOpen
  /\ undoOpen' = FALSE
  /\ UNCHANGED <<items, gone, dismissed, swiped, before, arriving, fresh, hiddenByYou, goneHidden, swipedOnTrain>>

Next ==
  \/ \E t \in Things : ThingAppears(t) \/ ThingLeaves(t) \/ ThingReturns(t) \/ ThingForgotten(t)
  \/ BatchArrives
  \/ TrainDocks
  \/ YouSwipe
  \/ YouUndo
  \/ UndoTimesOut

Spec == Init /\ [][Next]_vars

\* A thing that appeared since your swipe always shows the bar.
NewThingShows == (fresh \cap items) # {} => Shown

\* A bar you swiped away stays away until something new comes or you undo,
\* unless a pinned item holds: then it shows that and nothing you hid. A swipe
\* is never taken while the train plays (the card would stay off the side).
\* The train may still play after a swipe: links being added are pinned, so
\* the bar it docks on was still drawn.
StaysAway == /\ hiddenByYou => (items \ dismissed) \subseteq Pinned
             /\ ~swipedOnTrain

\* Storage full and links being added are always on the bar while they hold:
\* a swipe never hides them.
PinnedShows == (items \cap Pinned) # {} => Shown

\* The bar is never drawn with nothing in it.
NeverEmpty == Shown => (items # {} \/ arriving)

\* While something holds and you haven't swiped the bar away since, it is
\* drawn: an item you saw on it (a copied link) never goes with another one
\* (the batch that ended).
StaysWhileHeld == (~hiddenByYou /\ items # {}) => Shown
\* Something you hid that the poll stops seeing for a moment stays hidden: a
\* failed read or Boost idle between two files never brings back a bar you
\* swiped away.
FlickerStaysHidden == hiddenByYou => goneHidden \subseteq dismissed
=============================================================================
