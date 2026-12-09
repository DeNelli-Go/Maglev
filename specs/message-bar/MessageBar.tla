------------------------------ MODULE MessageBar ------------------------------
(* The message bar above Transfers: one bar for the things that are not one
   download (links being added, storage, a rule holding work, Boost, a copied
   link). Things come and go with the screen's polls; you can swipe the bar
   away, take that back with Undo for 4 s (which puts back only what that swipe
   hid), and a batch that ends with
   everything in plays the train before its item goes.

   The rules worth checking: a thing that is new since your swipe always shows
   the bar, a bar you swiped away stays away until then, a bar you didn't swipe
   away stays while anything holds, and the bar is never drawn with nothing in
   it. *)

CONSTANTS
  Things,    \* item keys, e.g. {"adding", "storage"}
  Adding,    \* the key whose end plays the train
  Pinned,    \* the danger keys a swipe never hides (storage full stops every download)
  DESIGN     \* "forgets" (MessageBar.cfg), "remembers", "trainIgnoresSwipe",
             \* "keepsHidden", "restoresBefore" or "hidesDanger"

VARIABLES
  items,       \* what holds now, as the last poll saw it
  dismissed,   \* the keys the bar held when you swiped it away
  swiped,      \* the keys your last swipe hid, which Undo shows again
  before,      \* dismissed as it was before the swipe (only the rejected Undo reads it)
  undoOpen,    \* the "Message bar hidden." toast still offers Undo
  arriving,    \* the train is playing
  fresh,       \* ghost: things that appeared since your last swipe
  hiddenByYou  \* ghost: you swiped and nothing new has come since

vars == <<items, dismissed, swiped, before, undoOpen, arriving, fresh, hiddenByYou>>

Shown == arriving \/ (items \ dismissed) # {}

\* When something new brings the bar back it shows every item it holds, so all
\* of them are on screen again and none stays hidden. The rejected designs
\* "keepsHidden" (the first one shipped) and "restoresBefore" (tried on top of
\* it) kept the old keys hidden behind the new one.
Revives == DESIGN \notin {"keepsHidden", "restoresBefore"}

\* What a swipe can hide. The rejected design "hidesDanger" hid storage full
\* with the rest, so nothing on screen said why every download had stopped.
Hideable == IF DESIGN = "hidesDanger" THEN Things ELSE Things \ Pinned

TypeOK ==
  /\ items \subseteq Things
  /\ dismissed \subseteq Things
  /\ swiped \subseteq Things
  /\ before \subseteq Things
  /\ undoOpen \in BOOLEAN
  /\ arriving \in BOOLEAN
  /\ fresh \subseteq Things
  /\ hiddenByYou \in BOOLEAN

Init ==
  /\ items = {}
  /\ dismissed = {}
  /\ swiped = {}
  /\ before = {}
  /\ undoOpen = FALSE
  /\ arriving = FALSE
  /\ fresh = {}
  /\ hiddenByYou = FALSE

\* A poll sees a new thing. A pinned one shows by itself (it is never
\* dismissed), so it doesn't bring back what the swipe hid.
ThingAppears(t) ==
  /\ t \notin items
  /\ items' = items \cup {t}
  /\ dismissed' = IF Revives /\ t \notin dismissed /\ t \in Hideable THEN {} ELSE dismissed
  /\ fresh' = fresh \cup {t}
  /\ hiddenByYou' = (hiddenByYou /\ (t \in dismissed \/ t \notin Hideable))
  /\ UNCHANGED <<swiped, before, undoOpen, arriving>>

\* A poll no longer sees it. The shipped design forgets it was dismissed, so
\* the same thing coming back later is new.
ThingLeaves(t) ==
  /\ t \in items
  /\ items' = items \ {t}
  /\ dismissed' = IF DESIGN = "remembers" THEN dismissed ELSE dismissed \ {t}
  /\ fresh' = fresh \ {t}
  /\ UNCHANGED <<swiped, before, undoOpen, arriving, hiddenByYou>>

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
  /\ UNCHANGED <<swiped, before, undoOpen, hiddenByYou>>

TrainDocks ==
  /\ arriving
  /\ arriving' = FALSE
  /\ UNCHANGED <<items, dismissed, swiped, before, undoOpen, fresh, hiddenByYou>>

\* You swipe the bar away. The bar can't be swiped while the train plays: a
\* swipe then would hide nothing while the train keeps the bar drawn. The
\* rejected design takes the swipe anyway and the train plays on. A pinned
\* item stays, so the bar stays drawn with it.
YouSwipe ==
  /\ Shown
  /\ ~hiddenByYou
  /\ (~arriving \/ DESIGN = "trainIgnoresSwipe")
  /\ swiped' = (items \ dismissed) \cap Hideable
  /\ before' = dismissed
  /\ dismissed' = dismissed \cup (items \cap Hideable)
  /\ undoOpen' = TRUE
  /\ fresh' = {}
  /\ hiddenByYou' = TRUE
  /\ UNCHANGED <<items, arriving>>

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
  /\ UNCHANGED <<items, swiped, before, arriving, fresh>>

UndoTimesOut ==
  /\ undoOpen
  /\ undoOpen' = FALSE
  /\ UNCHANGED <<items, dismissed, swiped, before, arriving, fresh, hiddenByYou>>

Next ==
  \/ \E t \in Things : ThingAppears(t) \/ ThingLeaves(t)
  \/ BatchArrives
  \/ TrainDocks
  \/ YouSwipe
  \/ YouUndo
  \/ UndoTimesOut

Spec == Init /\ [][Next]_vars

\* A thing that appeared since your swipe always shows the bar.
NewThingShows == (fresh \cap items) # {} => Shown

\* A bar you swiped away stays away until something new comes or you undo,
\* unless a pinned item holds: then it shows that and nothing you hid.
StaysAway == hiddenByYou => ~arriving /\ (items \ dismissed) \subseteq Pinned

\* Storage full is always on the bar while it holds: a swipe never hides it.
PinnedShows == (items \cap Pinned) # {} => Shown

\* The bar is never drawn with nothing in it.
NeverEmpty == Shown => (items # {} \/ arriving)

\* While something holds and you haven't swiped the bar away since, it is
\* drawn: an item you saw on it (a copied link) never goes with another one
\* (the batch that ended).
StaysWhileHeld == (~hiddenByYou /\ items # {}) => Shown
=============================================================================
