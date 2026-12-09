----------------------------- MODULE TabGroups -----------------------------
(* Browser tab groups, copied from Brave for Android, with Brave's two known
   bugs fixed. A group has a name, a colour and at least one tab. A tab is in
   at most one group. Maglev's private browsing is one setting: tabs opened
   while it is on are private, are never saved, and end when it turns off.

   What can go wrong, and why this model exists:
   - a group you deleted comes back after Android closes Maglev;
   - a saved tab points at a group that was never saved, or a saved group has
     no tabs (two writes, and Android closes Maglev between them);
   - the group strip at the bottom stays on screen after you leave the group
     (Brave's bug: swipes on the address bar move to tabs outside the group);
   - a link opened from a grouped tab lands outside the group although
     "Open links in this group" is on (Brave's other bug);
   - a private tab joins a normal group. *)

EXTENDS FiniteSets

CONSTANTS
  Tabs,    \* tab ids, e.g. {"t1", "t2", "t3"}
  Groups,  \* group ids, e.g. {"g1", "g2"}
  DESIGN   \* "fixed" (TabGroups.cfg) or one rejected design, see the other .cfg files

NoGroup == "none"
NoTab == "none"
Kinds == {"normal", "private"}
NoUndo == [tabs |-> {}, groups |-> {}, move |-> NoTab]
NoLink == [from |-> NoGroup, to |-> NoGroup, wanted |-> FALSE]
Unsaved == [tabs |-> {}, groups |-> {}, gof |-> [t \in Tabs |-> NoGroup]]

VARIABLES
  app,         \* "front", "back" or "closed"
  private,     \* the Private browsing setting; saved, so it survives Maglev closing
  linkPref,    \* the "Open links in this group" setting (off by default); saved
  open,        \* tabs open now (in memory)
  kind,        \* each tab's kind: "normal" or "private" (fixed when it opens)
  groupOf,     \* each tab's group, or NoGroup
  groups,      \* groups that exist now (in memory)
  gkind,       \* each group's kind (fixed when it is made)
  active,      \* the tab on screen, or NoTab (the one blank tab Maglev always shows)
  strip,       \* the bottom strip of the group's other tabs is on screen
  undo,        \* what the one Undo notice would put back: closed tabs (tabs), or a tab you added to a group (move); and the groups that went with them
  undoGof,     \* the group each tab in undo had before
  undoKind,    \* the kind of each group in undo (the whole group record goes into the Undo payload)
  saved,       \* what is on disk: tabs, groups and each saved tab's group
  lastLink,    \* the last link opened in a new tab: the opener's group, the new tab's group, and whether the setting wanted them equal
  gone         \* groups you deleted (and did not undo); none may come back

vars == <<app, private, linkPref, open, kind, groupOf, groups, gkind, active, strip, undo, undoGof, undoKind, saved, lastLink, gone>>

TypeOK ==
  /\ app \in {"front", "back", "closed"}
  /\ private \in BOOLEAN /\ linkPref \in BOOLEAN /\ strip \in BOOLEAN
  /\ open \subseteq Tabs /\ groups \subseteq Groups /\ gone \subseteq Groups
  /\ kind \in [Tabs -> Kinds] /\ gkind \in [Groups -> Kinds]
  /\ groupOf \in [Tabs -> Groups \cup {NoGroup}]
  /\ active \in open \cup {NoTab}
  /\ undo \in [tabs : SUBSET Tabs, groups : SUBSET Groups, move : Tabs \cup {NoTab}]
  /\ undoGof \in [Tabs -> Groups \cup {NoGroup}]
  /\ undoKind \in [Groups -> Kinds]
  /\ saved \in [tabs : SUBSET Tabs, groups : SUBSET Groups, gof : [Tabs -> Groups \cup {NoGroup}]]
  /\ lastLink \in [from : Groups \cup {NoGroup}, to : Groups \cup {NoGroup}, wanted : BOOLEAN]

Init ==
  /\ app = "front" /\ private = FALSE /\ linkPref = FALSE
  /\ open = {} /\ kind = [t \in Tabs |-> "normal"]
  /\ groupOf = [t \in Tabs |-> NoGroup]
  /\ groups = {} /\ gkind = [g \in Groups |-> "normal"]
  /\ active = NoTab /\ strip = FALSE
  /\ undo = NoUndo /\ undoGof = [t \in Tabs |-> NoGroup] /\ undoKind = [g \in Groups |-> "normal"]
  /\ saved = Unsaved /\ lastLink = NoLink /\ gone = {}

Front == app = "front"
Mode == IF private THEN "private" ELSE "normal"
\* Ids held by the Undo window are not reused until it ends (real ids are random and never repeat).
FreeTabs == Tabs \ (open \cup undo.tabs)
FreeGroups == Groups \ (groups \cup undo.groups \cup {undoGof[t] : t \in undo.tabs \cup ({undo.move} \ {NoTab})})
Members(g, gof, o) == {t \in o : gof[t] = g}

\* The strip shows exactly when the tab on screen is in a group. Brave only turns
\* it off from the group's own buttons, so it stays after a swipe out.
StripFor(a, gof) == a # NoTab /\ gof[a] # NoGroup
NewStrip(a, gof) == IF DESIGN = "stripStays" THEN (strip /\ a # NoTab) \/ StripFor(a, gof) ELSE StripFor(a, gof)

\* Groups left with no tab after a change are deleted.
Emptied(gs, gof, o) == {g \in gs : Members(g, gof, o) = {}}

\* A change to groups is written to disk at once, tabs and groups in one
\* transaction. Rejected: "saveLater" waits for the usual 500 ms save;
\* "twoWrites" writes the tabs now and the groups in a second write.
Write(o, gs, gof) ==
  CASE private -> saved
    [] DESIGN = "saveLater" -> saved
    [] DESIGN = "twoWrites" -> [saved EXCEPT !.tabs = o, !.gof = [t \in Tabs |-> IF t \in o THEN gof[t] ELSE NoGroup]]
    [] OTHER -> [tabs |-> o, groups |-> gs, gof |-> [t \in Tabs |-> IF t \in o THEN gof[t] ELSE NoGroup]]

\* Applies a change to membership: deletes the groups it emptied, records them as gone, writes at once.
Apply(o, gof, a) ==
  LET dead == Emptied(groups, gof, o)
      gs == groups \ dead
  IN /\ open' = o /\ groupOf' = gof /\ groups' = gs
     /\ gkind' = [g \in Groups |-> IF g \in gs THEN gkind[g] ELSE "normal"]
     /\ gone' = gone \cup dead
     /\ active' = a /\ strip' = NewStrip(a, gof)
     /\ saved' = Write(o, gs, gof)

\* ---- tabs ----

NewTab ==
  /\ Front
  /\ \E t \in FreeTabs :
       /\ open' = open \cup {t}
       /\ kind' = [kind EXCEPT ![t] = Mode]
       /\ active' = t /\ strip' = NewStrip(t, groupOf)
  /\ UNCHANGED <<app, private, linkPref, groupOf, groups, gkind, undo, undoGof, undoKind, saved, lastLink, gone>>

\* Tap a tab in the Tabs list, the group page or the strip.
Select(t) ==
  /\ Front /\ t \in open /\ t # active
  /\ active' = t /\ strip' = NewStrip(t, groupOf)
  /\ UNCHANGED <<app, private, linkPref, open, kind, groupOf, groups, gkind, undo, undoGof, undoKind, saved, lastLink, gone>>

\* Swipe the address bar sideways. Inside a group it stays inside the group;
\* outside one it moves among ungrouped tabs. Brave moves among all tabs.
SwipeTargets ==
  IF DESIGN = "stripStays" THEN open
  ELSE IF groupOf[active] # NoGroup THEN Members(groupOf[active], groupOf, open)
  ELSE {t \in open : groupOf[t] = NoGroup}

Swipe ==
  /\ Front /\ active # NoTab
  /\ \E t \in SwipeTargets \ {active} :
       active' = t /\ strip' = NewStrip(t, groupOf)
  /\ UNCHANGED <<app, private, linkPref, open, kind, groupOf, groups, gkind, undo, undoGof, undoKind, saved, lastLink, gone>>

\* Close one tab (the x in the Tabs list or group page, or Back). Undo brings it
\* back, and its group too when closing it deleted the group.
CloseTab(t) ==
  /\ Front /\ t \in open
  /\ LET o == open \ {t}
         gof == [groupOf EXCEPT ![t] = NoGroup]
     IN \E a \in (IF t = active THEN (IF o = {} THEN {NoTab} ELSE o) ELSE {active}) :
          /\ Apply(o, gof, a)
          /\ undo' = [tabs |-> {t}, groups |-> Emptied(groups, gof, o), move |-> NoTab]
          /\ undoGof' = [x \in Tabs |-> IF x = t THEN groupOf[t] ELSE NoGroup]
          /\ undoKind' = [g \in Groups |-> IF g \in Emptied(groups, gof, o) THEN gkind[g] ELSE "normal"]
          /\ kind' = kind
  /\ UNCHANGED <<app, private, linkPref, lastLink>>

\* A page asks for a new tab, or you pick "Open in new tab". It joins the
\* opener's group only when "Open links in this group" is on. Brave ignored it.
OpenLink ==
  /\ Front /\ active # NoTab
  /\ \E t \in FreeTabs :
       LET g == groupOf[active]
           wanted == linkPref /\ g # NoGroup /\ gkind[g] = Mode
           joins == wanted /\ DESIGN # "linksOutside"
           gof == IF joins THEN [groupOf EXCEPT ![t] = g] ELSE groupOf
       IN /\ open' = open \cup {t}
          /\ kind' = [kind EXCEPT ![t] = Mode]
          /\ groupOf' = gof
          /\ active' = t /\ strip' = NewStrip(t, gof)
          /\ lastLink' = [from |-> g, to |-> gof[t], wanted |-> wanted]
          /\ saved' = IF joins THEN Write(open \cup {t}, groups, gof) ELSE saved
  /\ UNCHANGED <<app, private, linkPref, groups, gkind, undo, undoGof, undoKind, gone>>

\* ---- groups ----

\* Long-press a link, "Open in new tab in group". Opens in the background in the
\* current tab's group, or makes a new group of the two tabs. Hidden when the
\* tab on screen is a normal tab and private browsing is on.
OpenLinkInGroup ==
  /\ Front /\ active # NoTab /\ kind[active] = Mode
  /\ \E t \in FreeTabs :
       IF groupOf[active] # NoGroup
       THEN LET gof == [groupOf EXCEPT ![t] = groupOf[active]]
            IN /\ open' = open \cup {t} /\ groupOf' = gof /\ groups' = groups /\ gkind' = gkind
               /\ kind' = [kind EXCEPT ![t] = Mode]
               /\ active' = active /\ strip' = NewStrip(active, gof)
               /\ saved' = Write(open \cup {t}, groups, gof)
               /\ gone' = gone
       ELSE \E g \in FreeGroups :
            LET gof == [groupOf EXCEPT ![t] = g, ![active] = g]
            IN /\ open' = open \cup {t} /\ groupOf' = gof /\ groups' = groups \cup {g}
               /\ gkind' = [gkind EXCEPT ![g] = Mode]
               /\ kind' = [kind EXCEPT ![t] = Mode]
               /\ active' = active /\ strip' = NewStrip(active, gof)
               /\ saved' = Write(open \cup {t}, groups \cup {g}, gof)
               /\ gone' = gone \ {g}
  /\ UNCHANGED <<app, private, linkPref, undo, undoGof, undoKind, lastLink>>

\* Tabs list menu, "New tab group": a name, a colour, and one new tab in it.
NewGroup ==
  /\ Front
  /\ \E t \in FreeTabs, g \in FreeGroups :
       LET gof == [groupOf EXCEPT ![t] = g]
       IN /\ open' = open \cup {t} /\ groupOf' = gof /\ groups' = groups \cup {g}
          /\ gkind' = [gkind EXCEPT ![g] = Mode]
          /\ kind' = [kind EXCEPT ![t] = Mode]
          /\ active' = active /\ strip' = NewStrip(active, gof)
          /\ saved' = Write(open \cup {t}, groups \cup {g}, gof)
          /\ gone' = gone \ {g}
  /\ UNCHANGED <<app, private, linkPref, undo, undoGof, undoKind, lastLink>>

\* What Undo needs after you add tab t to a group: where it was, and the group
\* the move emptied (deleted), if any. "Added to <name>." with Undo.
MoveUndo(t, gof) ==
  LET dead == Emptied(groups, gof, open)
  IN /\ undo' = [tabs |-> {}, groups |-> dead, move |-> t]
     /\ undoGof' = [x \in Tabs |-> IF x = t THEN groupOf[t] ELSE NoGroup]
     /\ undoKind' = [x \in Groups |-> IF x \in dead THEN gkind[x] ELSE "normal"]

\* Long-press a tab, "Add tab to group", pick a group. The picker lists only
\* groups of the tab's own kind. Rejected: "anyGroup" lists every group.
AddToGroup(t, g) ==
  /\ Front /\ t \in open /\ g \in groups /\ groupOf[t] # g
  /\ DESIGN = "anyGroup" \/ kind[t] = gkind[g]
  /\ Apply(open, [groupOf EXCEPT ![t] = g], active)
  /\ MoveUndo(t, [groupOf EXCEPT ![t] = g])
  /\ UNCHANGED <<app, private, linkPref, kind, lastLink>>

\* "Add tab to group", then "New group".
AddToNewGroup(t) ==
  /\ Front /\ t \in open
  /\ \E g \in FreeGroups :
       LET gof == [groupOf EXCEPT ![t] = g]
           dead == Emptied(groups, gof, open)
           gs == (groups \ dead) \cup {g}
       IN /\ groupOf' = gof /\ groups' = gs
          /\ gkind' = [x \in Groups |-> IF x = g THEN kind[t] ELSE IF x \in gs THEN gkind[x] ELSE "normal"]
          /\ gone' = (gone \cup dead) \ {g}
          /\ strip' = NewStrip(active, gof)
          /\ saved' = Write(open, gs, gof)
          /\ MoveUndo(t, gof)
  /\ UNCHANGED <<app, private, linkPref, open, kind, active, lastLink>>

\* Drag a tab out of the group page, or long-press it, "Remove from group".
RemoveFromGroup(t) ==
  /\ Front /\ t \in open /\ groupOf[t] # NoGroup
  /\ Apply(open, [groupOf EXCEPT ![t] = NoGroup], active)
  /\ UNCHANGED <<app, private, linkPref, kind, undo, undoGof, undoKind, lastLink>>

\* Group menu, "Ungroup": the tabs stay open, the group goes.
Ungroup(g) ==
  /\ Front /\ g \in groups
  /\ Apply(open, [t \in Tabs |-> IF groupOf[t] = g THEN NoGroup ELSE groupOf[t]], active)
  /\ UNCHANGED <<app, private, linkPref, kind, undo, undoGof, undoKind, lastLink>>

\* Group menu, "Delete group": closes its tabs. "Deleted <name>." with Undo.
DeleteGroup(g) ==
  /\ Front /\ g \in groups
  /\ LET ts == Members(g, groupOf, open)
         o == open \ ts
         gof == [t \in Tabs |-> IF t \in ts THEN NoGroup ELSE groupOf[t]]
     IN \E a \in (IF active \in ts THEN (IF o = {} THEN {NoTab} ELSE o) ELSE {active}) :
          /\ Apply(o, gof, a)
          /\ undo' = [tabs |-> ts, groups |-> {g}, move |-> NoTab]
          /\ undoGof' = [t \in Tabs |-> IF t \in ts THEN g ELSE NoGroup]
          /\ undoKind' = [x \in Groups |-> IF x = g THEN gkind[g] ELSE "normal"]
          /\ kind' = kind
  /\ UNCHANGED <<app, private, linkPref, lastLink>>

\* Undo puts the tabs back. A tab whose group is gone by now (you ungrouped it
\* meanwhile) comes back without a group.
UndoClose ==
  /\ Front /\ undo.tabs # {}
  /\ LET gs == groups \cup undo.groups
         gof == [t \in Tabs |-> IF t \in undo.tabs THEN (IF undoGof[t] \in gs THEN undoGof[t] ELSE NoGroup) ELSE groupOf[t]]
         o == open \cup undo.tabs
         a == IF active = NoTab THEN CHOOSE t \in undo.tabs : TRUE ELSE active
     IN /\ open' = o /\ groupOf' = gof /\ groups' = gs
        /\ gkind' = [g \in Groups |-> IF g \in undo.groups THEN undoKind[g] ELSE gkind[g]]
        /\ gone' = gone \ undo.groups
        /\ active' = a /\ strip' = NewStrip(a, gof)
        /\ saved' = Write(o, gs, gof)
  /\ undo' = NoUndo /\ undoGof' = [t \in Tabs |-> NoGroup] /\ undoKind' = [g \in Groups |-> "normal"]
  /\ UNCHANGED <<app, private, linkPref, kind, lastLink>>

\* Undo after "Added to <name>.": the tab goes back to the group it was in
\* (made again from the Undo record when the move had emptied it), or to no
\* group when that group is gone by now. A group the tab leaves empty is deleted.
UndoMove ==
  /\ Front /\ undo.move # NoTab /\ undo.move \in open
  /\ LET t == undo.move
         back == {g \in undo.groups : g \notin groups}
         gs0 == groups \cup back
         gof == [groupOf EXCEPT ![t] = IF undoGof[t] \in gs0 THEN undoGof[t] ELSE NoGroup]
         dead == Emptied(gs0, gof, open)
         gs == gs0 \ dead
     IN /\ groupOf' = gof /\ groups' = gs
        /\ gkind' = [g \in Groups |-> IF g \in back THEN undoKind[g] ELSE IF g \in gs THEN gkind[g] ELSE "normal"]
        /\ gone' = (gone \ back) \cup dead
        /\ strip' = NewStrip(active, gof)
        /\ saved' = Write(open, gs, gof)
  /\ undo' = NoUndo /\ undoGof' = [t \in Tabs |-> NoGroup] /\ undoKind' = [g \in Groups |-> "normal"]
  /\ UNCHANGED <<app, private, linkPref, open, kind, active, lastLink>>

\* The Undo notice times out.
UndoEnds ==
  /\ undo # NoUndo
  /\ undo' = NoUndo /\ undoGof' = [t \in Tabs |-> NoGroup] /\ undoKind' = [g \in Groups |-> "normal"]
  /\ kind' = [t \in Tabs |-> IF t \in undo.tabs THEN "normal" ELSE kind[t]]
  /\ UNCHANGED <<app, private, linkPref, open, groupOf, groups, gkind, active, strip, saved, lastLink, gone>>

\* ---- settings ----

ToggleLinkPref ==
  /\ Front /\ linkPref' = ~linkPref
  /\ UNCHANGED <<app, private, open, kind, groupOf, groups, gkind, active, strip, undo, undoGof, undoKind, saved, lastLink, gone>>

\* Private browsing on: the saved tabs and groups are deleted at once (today's
\* behaviour for tabs). Open tabs stay. The Undo window ends.
PrivateOn ==
  /\ Front /\ ~private
  /\ private' = TRUE /\ saved' = Unsaved
  /\ undo' = NoUndo /\ undoGof' = [t \in Tabs |-> NoGroup] /\ undoKind' = [g \in Groups |-> "normal"]
  /\ UNCHANGED <<app, linkPref, open, kind, groupOf, groups, gkind, active, strip, lastLink, gone>>

\* Private browsing off: every tab and group of the session ends, one blank tab.
PrivateOff ==
  /\ Front /\ private
  /\ private' = FALSE
  /\ open' = {} /\ kind' = [t \in Tabs |-> "normal"]
  /\ groupOf' = [t \in Tabs |-> NoGroup] /\ groups' = {} /\ gkind' = [g \in Groups |-> "normal"]
  /\ active' = NoTab /\ strip' = FALSE
  /\ undo' = NoUndo /\ undoGof' = [t \in Tabs |-> NoGroup] /\ undoKind' = [g \in Groups |-> "normal"]
  /\ gone' = gone \cup groups
  /\ UNCHANGED <<app, linkPref, saved, lastLink>>

\* ---- saving and Android ----

\* The usual save, 500 ms after a page or tab change. Never while private.
Save ==
  /\ app # "closed" /\ ~private
  /\ saved' = [tabs |-> open,
               groups |-> IF DESIGN = "twoWrites" THEN saved.groups ELSE groups,
               gof |-> [t \in Tabs |-> IF t \in open THEN groupOf[t] ELSE NoGroup]]
  /\ saved' # saved
  /\ UNCHANGED <<app, private, linkPref, open, kind, groupOf, groups, gkind, active, strip, undo, undoGof, undoKind, lastLink, gone>>

\* The second write of the rejected "twoWrites" design.
SaveGroups ==
  /\ DESIGN = "twoWrites" /\ app # "closed" /\ ~private
  /\ saved.groups # groups
  /\ saved' = [saved EXCEPT !.groups = groups]
  /\ UNCHANGED <<app, private, linkPref, open, kind, groupOf, groups, gkind, active, strip, undo, undoGof, undoKind, lastLink, gone>>

YouGoHome ==
  /\ Front /\ app' = "back"
  /\ UNCHANGED <<private, linkPref, open, kind, groupOf, groups, gkind, active, strip, undo, undoGof, undoKind, saved, lastLink, gone>>

\* Everything in memory is lost, the Undo window with it.
AndroidKillsMaglev ==
  /\ app = "back" /\ app' = "closed"
  /\ open' = {} /\ kind' = [t \in Tabs |-> "normal"]
  /\ groupOf' = [t \in Tabs |-> NoGroup] /\ groups' = {} /\ gkind' = [g \in Groups |-> "normal"]
  /\ active' = NoTab /\ strip' = FALSE
  /\ undo' = NoUndo /\ undoGof' = [t \in Tabs |-> NoGroup] /\ undoKind' = [g \in Groups |-> "normal"]
  /\ UNCHANGED <<private, linkPref, saved, lastLink, gone>>

\* Back to Maglev. After it was closed, it restores what is saved (nothing while private).
YouOpenMaglev ==
  /\ app \in {"back", "closed"} /\ app' = "front"
  /\ IF app = "closed" /\ ~private
     THEN \E a \in (IF saved.tabs = {} THEN {NoTab} ELSE saved.tabs) :
            /\ open' = saved.tabs
            /\ groupOf' = saved.gof
            /\ groups' = saved.groups
            /\ active' = a /\ strip' = StripFor(a, saved.gof)
     ELSE UNCHANGED <<open, groupOf, groups, active, strip>>
  /\ UNCHANGED <<private, linkPref, kind, gkind, undo, undoGof, undoKind, saved, lastLink, gone>>

Next ==
  \/ NewTab \/ Swipe \/ OpenLink \/ OpenLinkInGroup \/ NewGroup \/ UndoClose \/ UndoMove \/ UndoEnds
  \/ \E t \in Tabs : Select(t) \/ CloseTab(t) \/ AddToNewGroup(t) \/ RemoveFromGroup(t)
  \/ \E t \in Tabs, g \in Groups : AddToGroup(t, g)
  \/ \E g \in Groups : Ungroup(g) \/ DeleteGroup(g)
  \/ ToggleLinkPref \/ PrivateOn \/ PrivateOff
  \/ Save \/ SaveGroups \/ YouGoHome \/ AndroidKillsMaglev \/ YouOpenMaglev

Spec == Init /\ [][Next]_vars

\* ---- rules ----

\* Every group has at least one open tab: closing or moving its last tab deletes it.
NoEmptyGroup == \A g \in groups : Members(g, groupOf, open) # {}

\* An open tab's group exists; a closed tab has none.
GroupRefsValid ==
  /\ \A t \in open : groupOf[t] \in groups \cup {NoGroup}
  /\ \A t \in Tabs \ open : groupOf[t] = NoGroup

\* A private tab never joins a normal group, and a normal tab never joins a private one.
KindsMatch == \A t \in open : groupOf[t] # NoGroup => kind[t] = gkind[groupOf[t]]

\* The strip is on screen exactly while the tab on screen is in a group.
StripMatchesTab == Front => (strip <=> StripFor(active, groupOf))

\* With "Open links in this group" on, a link from a grouped tab opens in that group.
LinksStayInGroup == lastLink.wanted => lastLink.to = lastLink.from

\* What is on disk is whole: every saved tab's group is saved, every saved group has a saved tab.
SavedWhole ==
  /\ \A t \in saved.tabs : saved.gof[t] \in saved.groups \cup {NoGroup}
  /\ \A g \in saved.groups : \E t \in saved.tabs : saved.gof[t] = g

\* A group you deleted, ungrouped or emptied never comes back, not even after Android closes Maglev.
DeletedStaysDeleted == groups \cap gone = {} /\ saved.groups \cap gone = {}

\* Nothing from a private session is on disk.
PrivateNeverSaved == private => saved = Unsaved
=============================================================================
