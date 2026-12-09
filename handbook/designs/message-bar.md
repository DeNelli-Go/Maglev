# Message bar and notifications

Status: decided, being built on `feature/transfers-message-bar`. The owner picked direction B from the notice mockups, with A's one line for the few things that are not a download, and Opus decided the details below.

## The problem

One event could show up three times: a box above the Transfers list, a toast, and a phone notification. Up to six boxes stacked above the list (adding progress, two "Added" results, low space, a rule holding work, Boost, the clipboard offer) and pushed the transfers below the fold. In the shade, every "Added …" result stayed until swiped, next to one notice per download, on channels that could not be muted apart.

## What shows where

| Thing | Transfers screen | Phone, Transfers on screen | Phone, Maglev not showing Transfers |
|---|---|---|---|
| Links or videos being added | A message bar item per batch or playlist with **Stop adding**, **Undo** while the batch can be undone, and **Show details**; the bar's rail | Nothing | The quiet "Adding 3 of 8…" notice on Downloading, with Stop adding |
| A batch or playlist where everything went in | One toast ("Added all 8 links."), with **Undo** while the batch can be undone; the train docks on the bar | Nothing | "Added all 8 links." on Finished, silent, gone after 10 s, one shared id |
| Some links or videos couldn't be added | A row with the reason, **Show details** (or **Try with my account**) and **Remove** | Needs you, with **Show details**, until handled | Needs you, with **Show details**, until handled |
| A shared video that couldn't be added | A row with the reason, its one fix and **Remove** | Needs you, with the fix as its button | Needs you, with the fix as its button |
| A shared video still being read | A row with an indeterminate bar and **Cancel** | Nothing | Nothing new |
| Downloads running | Rows | Downloading (the foreground service's notice, always) | Downloading: one notice for everything |
| Downloads finished | Rows turn Done | Nothing | "N saved", one sound per batch |
| Storage full, SD card removed | Message bar item, and the held rows say why | Needs you, cleared when fixed | Needs you, cleared when fixed |
| A rule or the schedule holds work | Message bar item | Nothing | Nothing (the settings explain it) |
| Boost | Message bar item | Nothing | The Downloading notice's sub text and Stop boost |
| A copied magnet or link | Message bar item with **Download** and **Not now** | Nothing | Nothing |
| A torrent stopped with an error | The row | Nothing (Maglev is in front) | Needs you |
| Copy into the folder failed, a debrid job stopped | The row | Needs you | Needs you |
| Paused after 6 hours, couldn't continue after a restart | — | Cleared when Maglev opens | Needs you, cleared when Maglev opens |
| Scheduled downloads ready, new feed matches | — | Kept | Needs you, cleared when the work starts (feed matches: once every match is added; one kept for retry keeps its notice) |
| A file opening from the empty Transfers screen failed | A toast | — | — |

"Transfers on screen" means Maglev's activity is in front, the Transfers tab is focused, the **All** filter is on, there is no name filter and the list is scrolled no more than 48 dp from its top. Under another filter, a name filter or a scrolled list the rows and the toast may be out of sight, so it does not count. The screen tells Kotlin with `setTransfersOnScreen` (see [engine-boundary.md](../engine-boundary.md)); Kotlin also checks that its process is in front, so a flag left on by a crash never hides a notice.

Only confirmations are skipped while Transfers is on screen: the adding progress, "Added …" and "N saved". A skipped one is never posted later, since the bar, the toast and the rows already said it. "N saved" is skipped only when nothing in the batch stopped or paused: those counts are posted, since the rows don't sum them up. A batch that went in whole between two of the screen's reads was never seen adding, so the screen gives it the "Added …" toast anyway (with no train). Everything on Needs you is always posted, on screen or not, because a row can be filtered out or scrolled away; storage full and a removed SD card stop every download, so they always reach the person.

## Rows for work that is a transfer-to-be

`components/transfers/WorkRows.tsx` draws one row per playlist queue or link batch that ended with something to fix, and per shared video job that has something to show (from `videoWorkList`, polled every 4 s while Transfers is focused, and every second while a batch or playlist is adding or being undone; `components/transfers/useVideoWork.ts`). They sit at the top of the list, above the transfers, and follow the filter pills:

| Filter | Rows shown |
|---|---|
| All | every row |
| Downloading | shared videos still being read or added |
| Errors | rows that ended with something to fix |
| Seeding, Paused, Done | none (a finished batch is a toast, not a row) |

Only the newest ended batch and the newest ended playlist keep a row, so results never stack, and a row already shown in an earlier app run is cleared on the next one. A row is never cleared while its Needs you notice is still in the shade (its Show details opens that queue), and one that ended before anyone saw it keeps its row.

The name filter matches a row's title. A row has the transfer card's shape (surface, hairline, `radius.lg`), a name, one status line, a bar and at most three buttons.

| Row | Line | Bar | Buttons |
|---|---|---|---|
| Ended with problems | "Added 5 of 6. 1 couldn't be added." in warning, reasons under it | — | Try with my account (when it applies) or Show details, Remove, Undo while the window is open |
| Shared video being read or added | "Reading the page" | Indeterminate | Cancel |
| Shared video failed | The reason in danger | — | Its fix (Open in browser, Try again, Free up space…) and Remove |

Remove is `videoWorkDismiss`, which also clears the queue's or job's notification. A tap on a queue row opens its details (Choose videos).

A queue that ended with everything in never becomes a row: it gives one toast, then its record is forgotten after the Undo window, the same wait as before. The toast is raised once per queue per app run (a module-level set of ids), so tab switches and polls never repeat it, and only when Transfers saw it adding or its Undo is still open: one that ended out of sight with nothing to undo was already told by its notification. An undone batch is forgotten with no "Added" toast. Undo, from the bar, a row or the "Added" toast, always ends with a toast: "Removed the links you added.", or "Couldn't remove the links you added. Try again." with **Try again** when the call failed, since the downloads then keep running; that toast stays at least 5 s. Once the batch's window has ended (or the list can't be undone) the request is not retried: "Undo has ended. The links you added stay.", with no Try again. The "Added" toast offers Undo for exactly what is left of the window, and none when less than a second is left.

While a kept notice runs (the swipe's Undo), every other notice waits in line instead of replacing it, and none is dropped: errors show first, a notice with a deadline (`expiresAt`, the "Added" toast's Undo) keeps only what is left of it or shows without its action once it has passed, and another kept or removal notice going at once leaves the line as it is. An error a swipe's notice pushes off the screen goes back in line for the rest of its time.

The "Queued 8 links." toast on Add multiple is gone: the bar's adding item appears instead. A batch or playlist still adding has no row: the owner wants one container for it, and the bar already says it, so its buttons live on the bar's item (below).

## The message bar

`components/transfers/MessageBar.tsx` is one bar above the list for things that are not one download. It is drawn only while at least one item holds and the bar was not dismissed for every item it holds.

Items, in order:

1. **Adding** — one per batch or playlist that is adding. Line "Adding 3 of 8 links" ("videos" for a playlist; "Adding 1 link" when there is one), with "Waiting for Wi-Fi" or "Waiting for the list before it" under it when that holds. Buttons: **Stop adding**, **Stop using my account** when the playlist uses one, **Undo** while the batch can be undone, **Show details**. A swipe never hides it: it has no row, so these are its only controls while it runs. After Undo it reads "Removing the links you added" with no buttons until that ends. Their progress together drives the rail. The count steps up one link at a time toward what the last read found (larger steps when it is far behind, as after coming back to Transfers), so it never jumps by a whole poll.
2. **Storage** — low space or storage full (`lowSpace.ts` and the `storage_full` block), with Free up space.
3. **Held by** — each rule or schedule block (`utils/blocks/reasons.ts`), with its setting button.
4. **Boost** — `boostStripModel`, with Stop boost, Change limit or Open settings.
5. **Copied link** — the clipboard offer, with Download and Not now.

The folded bar is one line: an icon for the first item, then the items' short labels joined with " · " (ellipsized). Danger items use `danger` text. A chevron on the right says it opens. The whole bar is the button (44 dp tall at least); a screen reader hears "Message bar, 3 items. Shows details." and gets an action to hide it while something on it can be hidden. The header line is a live region ("assertive" while its first item is a danger one, "polite" otherwise), and the bar is announced when it gains an item.

Tap opens it in place: the items drop in one after another, each with its title, one line and its buttons. Tap the header again to fold it.

### Dismissing

Swipe it sideways. Past a third of its width it flies off and the list slides up; short of that it springs back. A toast says "Message bar hidden." with Undo for 5 s (`UNDO_BASE_MS`), and no other notice replaces it in that time: one raised meanwhile (a batch ending right after the swipe) waits until it ends (`keep` in `showNotice`). While the train plays the bar can't be swiped (and the screen reader's hide action is off): it holds only the arrival then. A swipe hides what the bar held when the finger lifted, not what came during the fly-off; if it ends with the bar still shown (something new came at that moment), the card springs back. A swipe that hides nothing new gives no toast, so Undo never does nothing. Undo shows again only what that swipe hid; whatever was hidden before it, or came and went since, stays as it is now. A danger item (storage full, low space) and links being added are never hidden by a swipe: the first stops every download, the second holds the only Stop adding, so the bar stays with those items, and the swipe hides the rest. With only those on the bar it can't be swiped.

Dismissing remembers the keys of the items it held. The bar comes back only when an item appears whose key was not held at the swipe, and then it shows everything it holds, so the set empties: what you see is on the bar again until it leaves or you swipe again (a copied link shown again beside a new batch stays when that batch ends). An item that has been gone for 3 s (`ABSENCE_GRACE_MS`) is forgotten from that set, so the same thing coming back later counts as new; one back sooner (a failed read, Boost idle between two files) is the same thing and stays hidden. A failed queue read keeps the last good lists instead of emptying them. Keys:

| Item | Key |
|---|---|
| Adding | `adding:` + the queue's id (a new batch is new) |
| Storage | `storage` |
| Held by | `block:` + the block's tag |
| Boost | `boost` (one key for every Boost state, so a flip between boosting and waiting does not bring back what a swipe hid) |
| Copied link | `clip:` + the link |

The set lives in memory for the app run (module state), so switching tabs does not bring a dismissed bar back.

### The rail and the train

A 2 dp rail runs along the bar's bottom edge while something is being added, filled in `download` with the adding progress.

When a batch or playlist that the bar was showing as adding ends with everything in, the bar plays the arrival (about 1.6 s): the line becomes "All 8 links added" in `accentText` with a check, the rail fills with the accent, a small pixel maglev train (the brand's body, window band, nose, speed lines and rails from `components/brand/markPaths.ts`, drawn as 1 dp pixels, 19 dp tall) rides on the rail in the free lane right of the line's text: it comes in at the lane's left edge, clipped by a straight edge (not the card's round corner), glides right, docks just left of the chevron with one small overshoot, and four lime (`accent`) sparks pop up from its nose and fade. The check, the words and the chevron are never covered; a lane too short for the train shows none. Then the adding item goes; if nothing else holds, the bar folds away. The toast "Added all 8 links." comes at the same time. A batch that ended with problems has no train: its row stays.

The arrival plays only while the bar is on screen and not dismissed, only on Transfers in front, and only when no other batch or playlist is still adding: "All 8 links added" and a full rail would stand over the other one's count. The toast still says it.

## Motion

The owner approved this motion for the message bar; it is the one place springs are allowed, and each line carries a `// design-exception:` comment.

| What | How |
|---|---|
| Open, fold | Height and chevron on a spring (damping 18, stiffness 220): settles in about 450 ms with a small overshoot. The card fills the animated height, so its edge and the list move together, with no blank strip between them |
| Items dropping in | Fade 150 ms and slide 6 dp down on the same spring, 40 ms apart |
| Swipe | Follows the finger (Reanimated, gesture handler pan), tilts `dx / 60` degrees, fades to 30% at full width. Off while the train plays and when nothing on the bar can be hidden |
| Fly off | 220 ms ease-out to 1.3 × width, then the bar's height collapses 220 ms ease-out and the list slides up |
| Spring back | Spring to 0 |
| Rail | Width animates 220 ms ease-out to each new value |
| Train | The arrival lasts 1.6 s. Glides 760 ms ease-out to 3 dp past the dock, settles back 200 ms; moves land on whole device pixels. Sparks start as it reaches the dock: fully lit, rising 6–14 dp over 600 ms, fading over the last 45% |

With Android's **Remove animations** on (`useReduceMotion`, which also counts an animator duration scale of 0): no glide, no sparks, no spring and no bounce. Open and fold jump; a swipe past the third hides the bar at once; the arrival still shows, standing still: the line with its check and the full rail, with no train, for the same 1.6 s, then the bar folds. The swipe itself still follows the finger, because that is direct manipulation, not animation.

## Notifications

### Channels

| Channel id (unchanged) | New name | Importance | What goes there |
|---|---|---|---|
| `transfers` | Downloading | Low (silent) | The foreground service's one notice, One per download's notices when chosen, adding progress |
| `maglev_reminders` | Needs you | Default | Every notice that needs the person to act, with the fix as its button |
| `completed` | Finished | Default | "N saved" (one sound per batch), the quiet notes about a finished file, the silent "Added …" |
| `maglev_updates` | Updates | Unchanged | Unchanged |
| `maglev_watches` | Watches | Unchanged | Unchanged |

Migration: Android keeps a channel's sound, importance and block per id and lets an app change only its name and description, so the three channels keep their ids and get new names. Nobody's mute choice is lost, and nothing is re-created. Two choices change meaning, and that is on purpose:

- **Problems** (`maglev_problems`) folds into Needs you. On the first start after the update Maglev reads its importance once, then deletes the channel. A block on it is not carried over: nothing would be left to undo it, and the share card would keep opening for good. If the person had blocked it, Transfers says once "Videos and links that couldn't be added now show in your Needs you notifications." with **Open settings**, which opens Needs you. Settings → Video sites → **Turn on notifications** opens Maglev's own notification page while its notifications are off as a whole, and Needs you otherwise; coming back re-reads both, so the caption and the share card follow at once.
- Error notices (a torrent stopped, a copy failed, a debrid job stopped, paused after 6 hours) move from Completed to Needs you, so muting Finished silences finishes and nothing that needs you.

### Downloading stays one notice

The service's notice is the one for all running work, as today. **One per download** stays as a choice in Settings → Notifications (off by default): it is a saved setting people picked, and dropping it would remove a choice the code still honours. The adding progress stays a quiet notice of its own on the same channel, posted only while Transfers is not on screen. Folding it into the service's notice needs the notice model to read queue state; that is left for later.

### Ids

Fixed ids stay where they are (4100–4109, 4201–4203 for Updates, 4998, 4999). Every hashed id gets its own band of 0x10000 above them, so no two kinds can collide:

| Band | Kind |
|---|---|
| `0x0100_0000` + hash | Debrid job stopped (unchanged) |
| `0x0200_0000` + hash | One per download's notices (unchanged) |
| `0x0300_0000` + hash | Copy into folder failed (unchanged) |
| `0x0400_0000` + hash | Note about a finished file (was 5000 + hash) |
| `0x0500_0000` + hash | New feed matches (was 6000 + hash, overlapping notes) |
| `0x0600_0000` + hash | Torrent stopped with an error (was 7000 + hash) |
| `0x0700_0000` + hash | Watch (was 7000 + hash, the same as torrent errors) |
| `0x0800_0000` + hash | Queue progress and results, shared video jobs (was 8000 + 14-bit hash, inside the torrent error range) |
| 4100 | "Added …", shared by every queue |

The hash is `String.hashCode() and 0xFFFF` everywhere; the watch id is computed the same way in `utils/watch/logic.ts`. On the first start after the update, Maglev cancels any notice it still shows in the old range, 5000 to 7000 + 0xFFFF (the old video range, 8000 to 8000 + 0x3FFF, is inside it), since nothing would ever clear them under their new ids. A stopped torrent's notice (group `maglev_errors`) stays: its row still shows the error and the notice still opens it.

## What is deleted

- `components/transfers/VideoWorkBanners.tsx` (its helpers move to `useVideoWork.ts`), `BlockBanner.tsx`, `BoostStrip.tsx`, `ClipboardChip.tsx` and the file error banner on Transfers.
- The "Queued N links." toast after Add multiple.
- The Problems channel.

## The model

[specs/message-bar](../../specs/message-bar/) checks the bar's rules with the poll, the swipe, Undo and the arrival interleaving: a new item always shows the bar, a dismissed bar stays away until something new comes (a thing that flickers out for a moment is not new), Undo brings back exactly what was hidden, storage full and links being added are never hidden, and the bar is never drawn with nothing in it.
