# Browser tab groups

Status: built. This page is the design the code follows. Where it says "must", a pull request that breaks it will not be merged.

The model is in [specs/tab-groups/](../../specs/tab-groups/README.md). Read this page first, then the model's README.

## Contents

1. [The problem](#the-problem)
2. [What it does](#what-it-does)
3. [Where each action lives](#where-each-action-lives)
4. [Screens](#screens)
5. [Swipes inside and outside a group](#swipes-inside-and-outside-a-group)
6. [Links and the group](#links-and-the-group)
7. [Undo](#undo)
8. [Private browsing](#private-browsing)
9. [Saving and restoring](#saving-and-restoring)
10. [Colours](#colours)
11. [Copy](#copy)
12. [Accessibility](#accessibility)
13. [Left out, and why](#left-out-and-why)
14. [Where the code goes](#where-the-code-goes)
15. [Acceptance rules](#acceptance-rules)
16. [Phone checks](#phone-checks)

## The problem

People who keep many tabs open lose track of them. The Tabs list is one long column, newest first. Brave and Chrome for Android let you put tabs into named, coloured groups. People who come from those browsers expect it. We copy Brave's flow, and fix the two bugs Brave users report most:

- Links opened from a tab in a group land outside the group, even with Brave's setting on (fixed in Brave only in late 2025, after five releases).
- The strip of the group's tabs at the bottom stays on screen after you leave the group, most often after a swipe on the address bar.

## What it does

- A **group** has a name (optional), one of nine colours, and one or more tabs. A tab is in no group or in one group.
- In the Tabs list, a group shows as **one card**. Tap it to open the **group page**: its tabs, a "+" for a new tab in the group, and a menu.
- While the tab on screen is in a group, a **group strip** at the bottom shows the group's other tabs. It is gone the moment the tab on screen is not in a group, whatever route took you there.
- **Closing the last tab of a group deletes the group.** A group is never empty.
- **Delete group** closes all its tabs, with Undo. **Ungroup** keeps the tabs open and removes the group.
- Groups are saved with the tabs and come back after Android closes Maglev, unless private browsing is on or "Save history" is off (then they live in memory only, like tabs today).

## Where each action lives

| Action | Where | Notes |
|---|---|---|
| New tab group | Tabs list, ⋮ "Tab options", first row | Opens the create sheet, then makes the group with one new tab and opens its group page. |
| Add tab to group | Long-press a tab row in the Tabs list or the group page | Opens the group picker: "New group" first, then the groups (same kind only, see Private browsing). |
| Remove from group | Long-press a tab row on the group page; or drag it below the list onto "Remove from group" | The menu row is the main way; the drag is a shortcut. |
| Open in new tab in group | Long-press a link in a page | Opens in the background. When the current tab has no group, it makes one of the two tabs and opens the create sheet first. |
| New tab in this group | "+" on the group page and at the end of the group strip | Opens a blank tab in the group with the address field ready. |
| Rename | Tap the group title on the group page, or ⋮ "Rename" | Same create sheet, titled "Edit group". |
| Change colour | Tap the colour dot on the group page, or ⋮ "Change colour" | Same sheet; the colour row is focused. |
| Ungroup | Group page ⋮ "Ungroup" | Tabs stay open. No Undo: nothing is lost but the name and colour. |
| Delete group | Group page ⋮ "Delete group", or the × on a group card | Closes its tabs. Undo notice. |
| Reorder inside a group | Long-press and drag on the group page | Also reachable through screen-reader actions "Move up" and "Move down". |
| Open links in this group | Settings, Browser, General, new section "Tabs" | Off by default, as in Brave. |

Not in the browser's main ⋮ menu: it already has many rows, and the tab long-press covers the same job. Revisit if people ask.

## Screens

Sizes copy `TabSwitcher.tsx`: rows 56 dp tall, `radius.md` corners, `surface` fill, 1 px `border`, `spacing.md` padding, the active row's border in `accent`. Titles `type.mono` at `size.md`, hosts `type.body` at `size.sm` in `textMuted`. No side stripes: the colour shows only as the dot.

**Tabs list.** Unchanged header (back, "Tabs", "New tab", ⋮). Rows are in the same newest-first order; a group takes the place of its newest tab. A group card is a row two lines tall:

- Line 1: the 12 dp colour dot, the group name (`type.bodyStrong`), then the count in `textMuted` ("3 tabs"). An unnamed group shows the count as its name ("3 tabs").
- Line 2: the hosts of its first tabs, comma separated, one line, ellipsized.
- Its border is `accent` when the tab on screen is in it, like an active tab row.
- An × at the end deletes the group (with Undo).

**Group page.** Full screen like the Tabs list. Header: back, the colour dot (a 44 dp target), the title (tap to rename), "+" (`IconButton`, "New tab in group"), ⋮. Below, the group's tabs as ordinary tab rows, in group order. During a drag, a "Remove from group" target appears at the bottom.

**Create sheet** ("New tab group" or "Edit group"). A `Sheet` with a text field "Name" (placeholder "Optional", 40 characters at most), the nine colours as a single-choice row of 44 dp swatches (the 24 dp dot inside, a check icon on the chosen one), and one primary button: "Create group" or "Done". The default colour is the first of the nine not used by another group, else blue.

**Group picker** ("Add tab to group"). A `Sheet` listing "New group" (plus icon) then each group: dot, name, count. The tab's current group is shown selected and does nothing. An unnamed group reads "Unnamed group" here, with its count below.

**Group strip.** A 48 dp bar above the bottom inset, `surface` fill, 1 px `border` on top. From the left: a button with the dot and the group name (opens the group page), then the group's tabs as chips (host, at most 14 characters, the tab on screen outlined in `accent`), scrolling sideways, then "+". It never shows on a tab outside a group, and never on the start page of a tab outside a group.

## Swipes inside and outside a group

Maglev already switches tabs with a sideways swipe on the address bar, and opens the Tabs list with a swipe down. With groups:

- **Inside a group, sideways swipes stay inside the group,** in group order. At the group's last tab the bar holds back, as it does at the end of the strip today. To leave the group you use the Tabs list or the strip's group button. This is what removes Brave's stuck strip: a swipe can't take you out of the group behind your back.
- **Outside a group, sideways swipes move among the tabs that are in no group,** oldest on the left and newest on the right, the same order as inside a group. A swipe never drops you into a group unasked.
- **A swipe down opens the Tabs list, as the tab button does,** in and out of groups. One gesture, one result. The strip's group button is the way to the group page.

The model's `StripStays` design is Brave's behaviour and breaks `StripMatchesTab`. The code must compute the strip from the tab on screen after every change, never set it from one handler and clear it from another.

## Links and the group

- **Long-press a link, "Open in new tab in group".** Shown after "Open in background tab" for links and image links, not for magnet links or images alone. It opens in the background, in the current tab's group, and shows "Opened in <name>." with "Switch". When the current tab has no group, the create sheet opens first; "Create group" makes a group of the current tab and the new one.
- **The setting "Open links in this group"** (off by default). When on, every new tab that a tab in a group opens joins that group: "Open in new tab", "Open in background tab", and a page's own new windows (`target=_blank`, pop-ups you allow). When off, those open outside any group, as today.
- A sign-in tab and its pop-ups never join a group; they are never saved, and a group of them would vanish half-empty on restart.

The model's `LinksOutside` design is Brave's bug and breaks `LinksStayInGroup`.

## Undo

Maglev shows one notice at a time (`NoticeHost`), so one Undo slot.

| You did | Notice | Undo does |
|---|---|---|
| Delete group | "Deleted <name>." | Brings back the group (same name, colour, order) and all its tabs, asleep except the one that was on screen. |
| Close a tab | "Tab closed." (today) | Brings the tab back into its group. If closing it deleted the group, the group comes back too. |
| Close all tabs | "All tabs closed." (today) | Brings back every tab and every group. |
| Add tab to group | "Added to <name>." | Puts the tab back where it was: no group, or its old group, made again if the move had emptied it. A group the Undo leaves empty is deleted. |

Rules the code must keep (each found by the model):

- The Undo payload holds the **whole group record** (id, name, colour, kind, position), not just its id.
- **Group ids are random and never reused,** like tab ids. A tab held by Undo can then never land in a different group that took its old id.
- A tab coming back whose group no longer exists (you ungrouped it meanwhile) comes back in no group.
- Turning private browsing on or off ends the Undo window.
- The delete is **on disk at once**; Undo writes the group back. Android closing Maglev during the window keeps it deleted.

Ungroup and Remove from group have no Undo: the tabs stay open, and "Add tab to group" puts them back in two taps.

## Private browsing

Private browsing in Maglev is one setting, not a per-tab state. Tabs opened while it is on are private; tabs open from before stay normal until the session ends.

- A group made during the session is private. It is never saved and ends with the session, like its tabs.
- **A private tab never joins a normal group, and a normal tab never joins a private one.** The group picker lists only groups of the tab's kind, and "Open in new tab in group" is hidden on a normal tab while private browsing is on.
- Turning private browsing on deletes the saved tabs and groups (today it deletes the saved tabs). Turning it off ends every tab and group of the session and leaves one blank tab (today's behaviour).

The model's `AnyGroup` design lists every group in the picker and breaks `KindsMatch`.

## Saving and restoring

- A new table in the history database: `tab_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', color TEXT NOT NULL, position INTEGER NOT NULL)`, and a new column `tabs.group_id TEXT` (added with `ALTER TABLE`; old rows read as no group).
- **Any change to groups is written at once, tabs and groups in one transaction.** Page and title changes keep the 500 ms save of today. Groups change rarely, so writing them at once costs nothing. Today's `saveTabs` writes row by row without a transaction; it must move into one before groups ship.
- Restore reads both tables and repairs what can't be right: a tab whose group is missing loses its group, a group with no tab is dropped, an unknown colour reads as grey. The model proves the writes never make these, but an old or broken database must still open.
- "Clear history when Maglev closes" and "Save history" off treat groups as they treat tabs.

The model's `SaveLater` design (groups wait for the 500 ms save) breaks `DeletedStaysDeleted`, and `TwoWrites` (tabs and groups in separate writes) breaks `SavedWhole`.

## Colours

Chrome's nine group colours, in Chrome's picker order, mapped to Maglev. Tokens are in `constants/theme.ts` as `groupColors`, each with a dark and a light value, and are reached through `useTheme()` as `colors.groups`.

| Chrome | Name on screen | Dark themes | Light theme | Source |
|---|---|---|---|---|
| blue | Blue | `#5B8CFF` | `#1D4ED8` | `accents.blue` |
| purple | Purple | `#A78BFA` | `#6D28D9` | `accents.violet` |
| pink | Pink | `#F864C8` | `#A8137F` | `accents.pink` |
| red | Red | `#FF6B57` | `#B42A12` | new; kept 20 degrees of hue away from `danger` so a red group never reads as an error |
| orange | Orange | `#FF9F1C` | `#9A4F00` | `accents.orange` |
| yellow | Yellow | `#FFC83D` | `#8A6100` | `accents.amber` |
| green | Green | `#52F0B8` | `#0A7452` | `accents.mint` (not `success`, which means "it worked") |
| cyan | Cyan | `#22D3EE` | `#0E7490` | new; a shade off `download` (`#00E5FF`), and a dot never sits next to speed or progress |
| grey | Grey | `textMuted` | `textMuted` | the theme's own grey |

- Each value must reach 3:1 against `surface` and `bg` in all three themes (a non-text mark). `scripts/test-accents.js` gains these rows.
- Lime is not a group colour: it is Maglev's active and done colour. When the user's accent is one of the nine, that group colour still shows as itself; the active outline is the only accent on a card.
- The colour is never the only sign of a group: the name or "3 tabs" is always next to it.

## Copy

Strings go in `constants/copy.ts` under `browserTabs.groups`.

| Key | Text |
|---|---|
| `newGroup` (Tab options row, sheet title) | New tab group |
| `editGroup` (sheet title) | Edit group |
| `nameLabel` / `namePlaceholder` | Name / Optional |
| `colourLabel` | Colour |
| `create` / `done` | Create group / Done |
| `count` | 1 tab / N tabs |
| `unnamed` (picker only) | Unnamed group |
| `addToGroup` (tab long-press row, picker title) | Add tab to group |
| `newGroupRow` (picker) | New group |
| `removeFromGroup` | Remove from group |
| `openInGroup` (link long-press) | Open in new tab in group |
| `newTabInGroup` | New tab in group |
| `rename` / `changeColour` / `ungroup` / `deleteGroup` | Rename / Change colour / Ungroup / Delete group |
| `deleted` | Deleted <name>. (unnamed: Deleted group.) |
| `added` | Added to <name>. (unnamed: Added to group.) |
| `openedInGroup` | Opened in <name>. (unnamed: Opened in group.) |
| `setting` / `settingSubtitle` | Open links in this group / New tabs opened from a tab in a group join that group. |
| `settingsSection` | Tabs |

The setting gets an entry in `utils/settingsIndex.ts` (keywords: tab groups, group, links, new tab).

## Accessibility

| Control | Role | Label | State |
|---|---|---|---|
| Group card | button | "Work, group, 3 tabs, blue" (unnamed: "Group, 3 tabs, blue") | selected when the tab on screen is in it |
| Group card × | button | "Delete group Work" | |
| Colour dot on group page | button | "Colour: blue. Change colour" | |
| Group title on group page | header, and button | "Work. Rename group" | |
| "+" on group page and strip | button | "New tab in Work" | |
| Colour swatch | radio | "Blue" | checked |
| Strip group button | button | "Work group, 3 tabs. Show group" | |
| Strip tab chip | button | page title, then host | selected for the tab on screen |
| Tab row in a group | button, with actions "Move up", "Move down", "Remove from group" | as today | |

- Every target is at least 44 by 44 (`touch.min`): the 12 dp dot sits in a 44 dp button, swatches are 44 dp.
- Drag is never the only way: reorder and remove have screen-reader actions and menu rows.
- Sheets return focus to the control that opened them (`returnFocusRef`).
- The strip's appearance and disappearance are announced only by focus, never animated longer than `motion.duration.base`, and not at all with reduce motion on.

## Left out, and why

| Left out | Why |
|---|---|
| Collapsing a group in the Tabs list | Brave ships it only behind a flag; the card already folds the group into one row. |
| Sync, saved or closed groups, inactive tabs | Chrome's account features. Maglev has no account and no sync. |
| Automatic grouping | Chrome users complain it groups at random. |
| Select several tabs and group them | Bulk select is a second mode for the list; "Add tab to group" covers it a tab at a time. |
| Drag a group onto another group | Chrome deletes the dragged group on synced devices; it is easy to do by mistake. |
| Swipes that leave the group | They are how Brave's strip gets stuck. The Tabs list and the strip's group button leave the group. |
| "Add tab to group" in the browser's main menu | The tab long-press covers it; the main menu is already long. |
| Undo after Ungroup or Remove from group | Nothing is lost but a name and colour; two taps put the tabs back. |
| Favicons on the strip | Maglev has no favicons today; the strip shows hosts. |

## Where the code goes

No boundary change: no Kotlin or Rust is involved, and [engine-boundary.md](../engine-boundary.md) does not change.

| Piece | File |
|---|---|
| Group state and pure functions (create, add, remove, ungroup, delete, undo, restore) | `utils/browser/tabs.ts` (`Tab` gains `group: string | null`; `TabsState` gains `groups`) |
| Store, private and "Save history" handling | `utils/browser/tabStore.ts` |
| Tables, one-transaction save, restore repair | `utils/history/store.ts` |
| Swipe targets | `utils/browser/tabSwipe.ts` and the `strip` passed from `app/browser.tsx` |
| Tabs list card, long-press menu | `components/browser/TabSwitcher.tsx` |
| Group page, create sheet, picker, strip | new files in `components/browser/` |
| Link long-press row | `components/browser/LinkMenu.tsx` |
| Setting | `utils/prefs/browser.ts`, `app/settings/browser-general.tsx`, `utils/settingsIndex.ts` |
| Colours | `constants/theme.ts` `groupColors` |
| Copy | `constants/copy.ts` `browserTabs.groups` |

## Acceptance rules

The model's rules are the acceptance rules: `NoEmptyGroup`, `GroupRefsValid`, `KindsMatch`, `StripMatchesTab`, `LinksStayInGroup`, `SavedWhole`, `DeletedStaysDeleted`, `PrivateNeverSaved`. In plain words they are in [the model's README](../../specs/tab-groups/README.md#rules). Also:

1. Swipes inside a group never leave it; swipes outside a group never enter one.
2. Every action in "Where each action lives" works with TalkBack, without a drag.
3. The setting is off on a new install and on an update.

## Phone checks

On a PR build (`com.maglev.pr`), Android 16, with notes and screenshots in the PR:

1. Make a group from the Tabs list menu, add two tabs by long-press, rename it and change its colour.
2. Browse a tab in the group: the strip shows. Swipe along the address bar to the group's last tab: it stops there. Open the Tabs list and pick a tab outside the group: the strip is gone. Swipe there: you never land in the group.
3. Long-press a link, "Open in new tab in group": the new tab is in the group and on the strip. Turn on "Open links in this group", open a link in a new tab and a `target=_blank` link: both join the group. Turn it off: both open outside.
4. Delete the group, tap Undo: all tabs and the name and colour come back. Delete it again, go home, force-stop Maglev from Android's app settings, open it: the group stays deleted.
5. Make a group, go home, force-stop, open: the group and its tabs are back in order.
6. Turn private browsing on: make a group, check the picker never offers a normal group for a private tab. Turn it off: the group is gone; force-stop and open: nothing from the session comes back.
