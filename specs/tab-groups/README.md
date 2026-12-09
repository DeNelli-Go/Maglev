# Tab groups

You can put browser tabs into a named, coloured group, the way Brave for Android does. A group shows as one card in the Tabs list, has its own page, and while you browse one of its tabs a strip at the bottom shows its other tabs. The model checks the things that can go wrong once groups are saved and Android can close Maglev at any moment: a deleted group must not come back, what is on disk must be whole, the strip must never outlive the group, links must follow the "Open links in this group" setting, and private tabs must stay out of normal groups.

Design: [handbook/designs/tab-groups.md](../../handbook/designs/tab-groups.md).

Check it:

```bash
node scripts/check-models.js specs/tab-groups
```

## States

One tab, seen from its group. The group itself exists while it has at least one tab.

```mermaid
stateDiagram-v2
  state "Open, no group" as Loose
  state "Open, in a group" as Grouped
  state "Closed, Undo showing" as Held
  [*] --> Loose: you open a tab
  [*] --> Grouped: New tab group, + in a group, Open in new tab in group
  Loose --> Grouped: Add tab to group
  Grouped --> Loose: Remove from group, Ungroup
  Grouped --> Grouped: Add tab to group (another group)
  Loose --> Held: you close it
  Grouped --> Held: you close it, or Delete group
  Held --> Loose: Undo, its group is gone by now
  Held --> Grouped: Undo
  Held --> [*]: the Undo notice times out
  Grouped --> Loose: Undo after "Added to <name>." (it was in no group)
  Grouped --> Grouped: Android closes Maglev, you open it (saved)
  Loose --> [*]: private browsing turns off
  Grouped --> [*]: private browsing turns off
```

## Rules

| Rule | In plain words |
|---|---|
| `NoEmptyGroup` | Every group has at least one open tab. Closing, removing or moving its last tab deletes the group. |
| `GroupRefsValid` | An open tab's group exists. A closed tab is in no group. |
| `KindsMatch` | A private tab never joins a normal group, and a normal tab never joins a private one. |
| `StripMatchesTab` | The group strip is on screen exactly while the tab on screen is in a group. Leave the group by any route and it goes. |
| `LinksStayInGroup` | With "Open links in this group" on, a link opened in a new tab from a grouped tab lands in that group. |
| `SavedWhole` | On disk, every saved tab's group is saved too, and every saved group has a saved tab. |
| `DeletedStaysDeleted` | A group you deleted, ungrouped or emptied is not on disk and never comes back, even after Android closes Maglev. Undo is the only way back. |
| `PrivateNeverSaved` | While private browsing is on, nothing about tabs or groups is on disk. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

Constants in every `.cfg`: three tabs, two groups.

| Design | What it did | Result |
|---|---|---|
| `TabGroups.cfg` | Group changes are written at once, tabs and groups in one transaction. Address-bar swipes stay inside the group. The strip is worked out from the tab on screen after every change. Links follow the setting. The "Add tab to group" picker lists only groups of the tab's kind. Undo keeps the whole group record. | All rules hold in all 421,160 reachable states (about 15 s on 8 cores). |
| `StripStays.cfg` | Brave: swipes move among all tabs, and the strip only goes away from the group's own buttons. | `StripMatchesTab` breaks in 3 steps: you open a tab, "Open in new tab in group" makes a group of it, you open a new tab outside the group, and the strip is still there. |
| `LinksOutside.cfg` | Brave 1.83 to 1.87: links from a grouped tab open outside the group even with the setting on. | `LinksStayInGroup` breaks in 4 steps: open a tab, "Open in new tab in group", turn the setting on, open a link in a new tab, and it lands outside. |
| `SaveLater.cfg` | Group changes wait for the usual 500 ms tab save. | `DeletedStaysDeleted` breaks in 3 steps: "New tab group" makes a group, the usual save writes it, you close its only tab (which deletes the group), and the disk still has it. If Android closes Maglev now, the group comes back. |
| `TwoWrites.cfg` | Tabs and groups saved in two writes. | `SavedWhole` breaks in 1 step: "New tab group" writes the tab, pointing at a group that isn't on disk yet. |
| `AnyGroup.cfg` | The "Add tab to group" picker lists every group. | `KindsMatch` breaks in 4 steps: open a tab, turn private browsing on, make a group (private), add the normal tab to it. |

Two mistakes the first draft of the model made, which the code must not make either:

- **Undo must keep the whole group.** Holding only the group's id lost its kind (and, in the app, its name and colour). After Undo, a private group came back as a normal one. The Undo payload holds the group record.
- **One Undo notice at a time.** Maglev shows one notice, so the Undo slot holds either closed tabs or one move. A new close, delete or move replaces it, and turning private browsing on or off ends it.
- **A group id is never reused.** A tab held by Undo remembers its group's id. If a new group could take that id, Undo would drop the tab into a stranger's group. Real ids are random (like tab ids today), so this can't happen; the model keeps those ids out of use until the Undo window ends.

## Actions and the code they stand for

One action is one call into the tab store (`utils/browser/tabStore.ts`), which runs one pure function of `utils/browser/tabs.ts` and commits its result at once: there is no step in between where another action could see half of it.

| Action | Code |
|---|---|
| `NewTab`, `Select`, `CloseTab`, `UndoClose` | `utils/browser/tabs.ts` `openTab`, `selectTab`, `closeTab`, `undoClose` (a close that empties a group deletes it and puts its whole record in the Undo payload); `tabStore.ts` `open`, `select`, `close`, `undo` |
| `NewGroup` | `tabs.ts` `createGroup`, from "New tab group" in the Tabs list menu (`components/browser/TabSwitcher.tsx`, `GroupSheet.tsx`) |
| `AddToGroup`, `AddToNewGroup` | `tabs.ts` `addToGroup` (refuses a group of the other kind), `addToNewGroup`, `pickerGroups` (the picker's list); from `TabMenu.tsx` and `GroupPicker.tsx`, with the notice in `components/browser/useGroupActions.ts` |
| `RemoveFromGroup`, `Ungroup`, `DeleteGroup` | `tabs.ts` `removeFromGroup`, `ungroup`, `deleteGroup`; from `components/browser/GroupPage.tsx` (menu, drag, screen-reader actions) and the × on a group card |
| `OpenLink` | `app/browser.tsx` `linkGroup`, used by `openLinkInTab`, the new-window handler and the pop-up card's Open |
| `OpenLinkInGroup` | `tabs.ts` `openInGroup`; the row in `components/browser/LinkMenu.tsx`, hidden on a normal tab while private browsing is on |
| `Swipe` | `tabs.ts` `swipeStrip`, passed as `strip` to `components/browser/AddressSwipe.tsx` from `app/browser.tsx`; `utils/browser/tabSwipe.ts` stops at the ends |
| strip (`StripMatchesTab`) | `tabs.ts` `activeGroup`, read on every render of `app/browser.tsx` to show `components/browser/GroupStrip.tsx` |
| `ToggleLinkPref` | `utils/prefs/browser.ts` `openLinksInGroup` and its row in `app/settings/browser-general.tsx` |
| `PrivateOn`, `PrivateOff` | `tabStore.ts` `onPrefs` (deletes the saved tabs and groups, or drops them; bumps the Undo epoch so the Undo window ends) |
| `Save`, group writes | `tabStore.ts` `commit` (a change to groups calls `saveNow`, others the 500 ms save); `utils/history/index.ts` `saveTabsNow`; `utils/history/store.ts` `saveTabs` (tabs and groups in one transaction) |
| `YouOpenMaglev` | `tabStore.ts` `ensureRestored` and `tabs.ts` `restoreTabs` (repairs missing groups, empty groups, unknown colours) |
| `UndoMove` | The Undo of the "Added to &lt;name&gt;." notice (`useGroupActions.ts`), calling `tabs.ts` `undoMove` |
| `UndoEnds` | The notice's timeout (`UNDO_MS` in `app/browser.tsx`) |
| `YouGoHome`, `AndroidKillsMaglev` | Android does these. No Maglev code runs. |

## What the model leaves out

- Names, colours and the order of tabs. They don't change which tab is in which group or what is on disk.
- "Save history" off. Like private browsing, it keeps tabs in memory only; `PrivateNeverSaved` covers that path.
- Sign-in tabs. They are never saved today and never join a group (no "Add tab to group" on them), so they can't leave a dangling group on disk.
- The 50-tab cap. Opening a tab in a group at the cap opens nothing, as today.
- More than one browser screen. Both read the one tab store, so they act as one.
- Restore repairs bad rows anyway (a tab pointing at a missing group loses its group, an empty group is dropped), but the rules prove the writes never produce them.
