# Message bar and notifications

Status: decided, being built on `feature/transfers-message-bar`. The owner picked direction B from the notice mockups, with A's one line for the few things that are not a download, and Opus decided the details below.

## The problem

One event could show up three times: a box above the Transfers list, a toast, and a phone notification. Up to six boxes stacked above the list (adding progress, two "Added" results, low space, a rule holding work, Boost, the clipboard offer) and pushed the transfers below the fold. In the shade, every "Added …" result stayed until swiped, next to one notice per download, on channels that could not be muted apart.

## What shows where

| Thing | Transfers screen | Phone, Transfers on screen | Phone, Maglev not showing Transfers |
|---|---|---|---|
| Links or videos being added | A message bar item per batch or playlist with **Stop adding**, **Undo** while the batch can be undone, and **Show details**; the bar's rail | Nothing | The quiet "Adding 3 of 8…" notice on Downloading, with Stop adding |
| A batch or playlist where everything went in | One toast ("Added all 8 links."), with **Undo** while the batch can be undone; the train docks on the bar | Nothing | "Added all 8 links." on Finished, silent, gone after 10 s, one shared id |
| Some links or videos couldn't be added | A row with the reason, **Show details** (or **Try with my account**) and **Remove** | Nothing | Needs you, with **Show details**, until handled |
| A shared video that couldn't be added | A row with the reason, its one fix and **Remove** | Nothing | Needs you, with the fix as its button |
| A shared video still being read | A row with an indeterminate bar and **Cancel** | Nothing | Nothing new |
| Downloads running | Rows | Downloading (the foreground service's notice, always) | Downloading: one notice for everything |
| Downloads finished | Rows turn Done | Nothing | "N saved", one sound per batch |
| Storage full, SD card removed | Message bar item, and the held rows say why | Nothing new | Needs you, cleared when fixed |
| A rule or the schedule holds work | Message bar item | Nothing | Nothing (the settings explain it) |
| Boost | Message bar item | Nothing | The Downloading notice's sub text and Stop boost |
| A copied magnet or link | Message bar item with **Download** and **Not now** | Nothing | Nothing |
| A torrent stopped with an error, copy into the folder failed, a debrid job stopped | The row | Nothing | Needs you |
| Paused after 6 hours, couldn't continue after a restart | — | Cleared when Maglev opens | Needs you, cleared when Maglev opens |
| Scheduled downloads ready, new feed matches | — | Kept | Needs you, cleared when the work starts |
| A file opening from the empty Transfers screen failed | A toast | — | — |

"Transfers on screen" means Maglev's activity is in front **and** the Transfers tab is focused. The screen tells Kotlin with `setTransfersOnScreen` (see [engine-boundary.md](../engine-boundary.md)); Kotlin also checks that its process is in front, so a flag left on by a crash never hides a notice.

Nothing is announced twice: a notice skipped because Transfers showed the event is not posted later. The row or the message bar still holds it, and the things that need the person stay as rows until they are handled.

## Rows for work that is a transfer-to-be

`components/transfers/WorkRows.tsx` draws one row per playlist queue or link batch that ended with something to fix, and per shared video job that has something to show (from `videoWorkList`, polled every 4 s while Transfers is focused, and every second while a batch or playlist is adding or being undone; `components/transfers/useVideoWork.ts`). They sit at the top of the list, above the transfers, and follow the filter pills:

| Filter | Rows shown |
|---|---|
| All | every row |
| Downloading | shared videos still being read or added |
| Errors | rows that ended with something to fix |
| Seeding, Paused, Done | none (a finished batch is a toast, not a row) |

The name filter matches a row's title. A row has the transfer card's shape (surface, hairline, `radius.lg`), a name, one status line, a bar and at most three buttons.

| Row | Line | Bar | Buttons |
|---|---|---|---|
| Ended with problems | "Added 5 of 6. 1 couldn't be added." in warning, reasons under it | — | Try with my account (when it applies) or Show details, Remove, Undo while the window is open |
| Shared video being read or added | "Reading the page" | Indeterminate | Cancel |
| Shared video failed | The reason in danger | — | Its fix (Open in browser, Try again, Free up space…) and Remove |

Remove is `videoWorkDismiss`, which also clears the queue's or job's notification. A tap on a queue row opens its details (Choose videos).

A queue that ended with everything in never becomes a row: it gives one toast, then its record is forgotten after the Undo window, the same wait as before. The toast is raised once per queue per app run (a module-level set of ids), so tab switches and polls never repeat it, and only when Transfers saw it adding or its Undo is still open: one that ended out of sight with nothing to undo was already told by its notification. An undone batch is forgotten with no toast: Undo already says "Removed …".

The "Queued 8 links." toast on Add multiple is gone: the bar's adding item appears instead. A batch or playlist still adding has no row: the owner wants one container for it, and the bar already says it, so its buttons live on the bar's item (below).

## The message bar

`components/transfers/MessageBar.tsx` is one bar above the list for things that are not one download. It is drawn only while at least one item holds and the bar was not dismissed for every item it holds.

Items, in order:

1. **Adding** — one per batch or playlist that is adding. Line "Adding 3 of 8 links" ("videos" for a playlist), with "Waiting for Wi-Fi" or "Waiting for the list before it" under it when that holds. Buttons: **Stop adding**, **Stop using my account** when the playlist uses one, **Undo** while the batch can be undone, **Show details**. After Undo it reads "Removing the links you added" with no buttons until that ends. Their progress together drives the rail. The count steps up one link at a time toward what the last read found (larger steps when it is far behind, as after coming back to Transfers), so it never jumps by a whole poll.
2. **Storage** — low space or storage full (`lowSpace.ts` and the `storage_full` block), with Free up space.
3. **Held by** — each rule or schedule block (`utils/blocks/reasons.ts`), with its setting button.
4. **Boost** — `boostStripModel`, with Stop boost, Change limit or Open settings.
5. **Copied link** — the clipboard offer, with Download and Not now.

The folded bar is one line: an icon for the first item, then the items' short labels joined with " · " (ellipsized). Danger items use `danger` text. A chevron on the right says it opens. The whole bar is the button (44 dp tall at least); a screen reader hears "Message bar, 3 items. Shows details." and gets an action to hide it.

Tap opens it in place: the items drop in one after another, each with its title, one line and its buttons. Tap the header again to fold it.

### Dismissing

Swipe it sideways. Past a third of its width it flies off and the list slides up; short of that it springs back. A toast says "Message bar hidden." with Undo for 4 s. Undo shows again only what that swipe hid; whatever was hidden before it, or came and went since, stays as it is now.

Dismissing remembers the keys of the items it held. The bar comes back only when an item appears whose key was not held at the swipe, and then it shows everything it holds, so the set empties: what you see is on the bar again until it leaves or you swipe again (a copied link shown again beside a new batch stays when that batch ends). An item that leaves is forgotten from that set, so the same thing coming back later counts as new. Keys:

| Item | Key |
|---|---|
| Adding | `adding:` + the queue's id (a new batch is new) |
| Storage | `storage` |
| Held by | `block:` + the block's tag |
| Boost | `boost:` + the model's title (a new Boost state is new) |
| Copied link | `clip:` + the link |

The set lives in memory for the app run (module state), so switching tabs does not bring a dismissed bar back.

### The rail and the train

A 2 dp rail runs along the bar's bottom edge while something is being added, filled in `download` with the adding progress.

When a batch or playlist that the bar was showing as adding ends with everything in, the bar plays the arrival (about 1.6 s): the line becomes "All 8 links added" in `accentText` with a check, the rail fills with the accent, a small pixel maglev train (the brand's body, speed lines and rails from `components/brand/markPaths.ts`, 14 dp tall) glides along the rail from the left, docks at the right with a small bounce, and drops four lime sparks. Then the adding item goes; if nothing else holds, the bar folds away. The toast "Added all 8 links." comes at the same time. A batch that ended with problems has no train: its row stays.

The arrival plays only while the bar is on screen and not dismissed, and only on Transfers in front.

## Motion

The owner approved this motion for the message bar; it is the one place springs are allowed, and each line carries a `// design-exception:` comment.

| What | How |
|---|---|
| Open, fold | Height and chevron on a spring (damping 18, stiffness 220): settles in about 450 ms with a small overshoot. The card fills the animated height, so its edge and the list move together, with no blank strip between them |
| Items dropping in | Fade 150 ms and slide 6 dp down on the same spring, 40 ms apart |
| Swipe | Follows the finger (Reanimated, gesture handler pan), tilts `dx / 60` degrees, fades to 30% at full width |
| Fly off | 220 ms ease-out to 1.3 × width, then the bar's height collapses 220 ms ease-out and the list slides up |
| Spring back | Spring to 0 |
| Rail | Width animates 220 ms ease-out to each new value |
| Train | Glides 0 → 55% of the clock to the dock, bounces back 4 dp and forward again by 70%, holds; sparks fade out over 700 ms, rising 8–14 dp |

With Android's **Remove animations** on (`useReduceMotion`, which also counts an animator duration scale of 0): no glide, no sparks, no spring and no bounce. Open and fold jump; a swipe past the third hides the bar at once; the arrival still shows, standing still: the line, the full rail and the train at the dock, for the same time, then the bar folds. The swipe itself still follows the finger, because that is direct manipulation, not animation.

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

- **Problems** (`maglev_problems`) folds into Needs you. On the first start after the update Maglev reads its importance once. If the person had blocked it, Maglev remembers that and keeps video failures off the shade (and the share card keeps opening instead of downloading right away, as before), then deletes the channel. Otherwise it is just deleted.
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

The hash is `String.hashCode() and 0xFFFF` everywhere; the watch id is computed the same way in `utils/watch/logic.ts`. On the first start after the update, Maglev cancels any notice it still shows in the old 5000–0x11FFF range, since nothing would ever clear them under their new ids.

## What is deleted

- `components/transfers/VideoWorkBanners.tsx` (its helpers move to `useVideoWork.ts`), `BlockBanner.tsx`, `BoostStrip.tsx`, `ClipboardChip.tsx` and the file error banner on Transfers.
- The "Queued N links." toast after Add multiple.
- The Problems channel.

## The model

[specs/message-bar](../../specs/message-bar/) checks the bar's rules with the poll, the swipe, Undo and the arrival interleaving: a new item always shows the bar, a dismissed bar stays away until something new comes, Undo brings back exactly what was hidden, and the bar is never drawn with nothing in it.
