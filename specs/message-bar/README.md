# Message bar

One bar above Transfers holds the things that are not one download: links being added, storage, a rule or the schedule holding work, Boost, a copied link. You can swipe it away, take that back with Undo, and it comes back only when something new happens. A batch that ends with everything in plays a small train on the bar before its line goes. When something new brings the bar back, everything it holds is on it again, and none of it leaves the bar while it holds unless you swipe. Storage full and links being added are never hidden by a swipe: storage full stops every download, and the adding item holds the only Stop adding while the batch runs, so the bar stays with them, and their coming does not bring back what you hid. Something the poll stops seeing for a moment (a failed read, Boost idle between two files) stays hidden when it comes back; it is forgotten only once it has been gone for 3 s. The polls, your swipe, Undo and the train can land in any order; the model checks that none of those orders shows a bar you hid, hides something new, drops something you can see, or draws an empty bar.

Design: [handbook/designs/message-bar.md](../../handbook/designs/message-bar.md).

Check it:

```bash
node scripts/check-models.js specs/message-bar
```

## States

```mermaid
stateDiagram-v2
  state "No bar" as None
  state "Bar" as Bar
  state "Hidden by you" as Hidden
  state "Train playing" as Train
  [*] --> None
  None --> Bar: something holds
  Bar --> None: nothing holds
  Bar --> Hidden: you swipe it away
  Hidden --> Bar: you tap Undo, or something new holds
  Hidden --> None: nothing holds
  Bar --> Train: the batch it showed ends with everything in
  Train --> Bar: the train docks, something else holds
  Train --> None: the train docks, nothing else holds
```

## Rules

| Rule | In plain words |
|---|---|
| `NewThingShows` | Something that appeared after your swipe always brings the bar back. |
| `StaysAway` | After you swipe the bar away, it stays away until something new holds or you tap Undo, except for storage full and links being added, which it keeps showing. A swipe is never taken while the train plays. |
| `PinnedShows` | While storage full or links being added hold, the bar is drawn: a swipe never hides them. |
| `FlickerStaysHidden` | Something you hid that the poll stops seeing for a moment is still hidden when it comes back: one failed read never brings back the bar you swiped away. |
| `NeverEmpty` | The bar is drawn only while something holds, or while the train plays. |
| `StaysWhileHeld` | While something holds and you haven't swiped the bar away since, it is drawn: the copied link you can see doesn't go with the batch that ended. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Expected result |
|---|---|---|
| `MessageBar.cfg` | A key that has been gone for good is forgotten from the dismissed set, one back sooner stays in it; something new brings the bar back with every item on it (the set empties); storage full and links being added are never hidden; the bar can't be swiped while the train plays. | All rules hold. |
| `HidesAdding.cfg` | A swipe hides links being added with the rest. | `PinnedShows` breaks: a batch of 24 links is adding, you swipe, and Stop adding, Stop using my account and Show details are gone until the batch ends. A review found it. |
| `ForgetsAtOnce.cfg` | A key is forgotten the moment one poll doesn't see it. | `FlickerStaysHidden` breaks: you hide the bar, one read fails (or Boost goes idle between two files), and the next read brings everything back as new. The first build did this; a review found it. |
| `KeepsHidden.cfg` | The first shipped rule: something new brings the bar back, but the keys you hid before stay hidden behind it. | `StaysWhileHeld` breaks: a copied link is on the bar, you swipe, a batch starts adding and the bar is back with both, the batch ends, and the copied link goes with it although it still holds. Found on the emulator. |
| `Remembers.cfg` | The dismissed set keeps a key after it leaves. | `NewThingShows` breaks: storage runs low, you swipe, space comes back, it runs low again, and the bar stays hidden. |
| `HidesDanger.cfg` | A swipe hides storage full with everything else. | `PinnedShows` breaks: storage fills, you swipe, and nothing on screen says why every download stopped. A review found it. |
| `TrainIgnoresSwipe.cfg` | A swipe is taken while the train plays, and the train finishes on the bar you swiped away. | `StaysAway` breaks: you swipe during the train and the bar is still drawn, with its card off the side. The first build did this; a review found it. |
| `RestoresBefore.cfg` | On top of `KeepsHidden`, Undo puts back the whole dismissed set from before the swipe (less what has left since). Checked against the rules it was rejected for, without `StaysWhileHeld`, since its base already breaks that one. | `NewThingShows` breaks: you swipe storage away, a batch starts adding, you swipe again, the batch ends, storage clears and comes back as new, and Undo puts storage back into the set, so the new storage warning is hidden. This was the first shipped rule; CI's run of the model found it. |

`dismissed` stays a subset of `items` and `gone` (what may still come back) in every step, which is why a thing that appears is never already dismissed in the shipped design, and it is empty whenever you haven't swiped since the bar last came back, which is why nothing you can see goes on its own. Undo takes away only `swiped`, the keys that swipe hid, so it can only show more, never hide a thing that came after the swipe.

## Actions and the code they stand for

| Action | Code |
|---|---|
| `ThingAppears`, `ThingLeaves`, `ThingReturns`, `ThingForgotten` | `components/transfers/useMessageBar.ts` builds the items on each render (queue poll, free space read, block change, Boost poll, clipboard); its effect calls `nextDismissed` (`messageBarModel.ts`), which notes when a hidden key went (`goneAt`), forgets it once it has been gone `ABSENCE_GRACE_MS` (a timer reads again then), keeps it when it is back sooner, and empties the set when a key it doesn't hold appears (a danger or adding item, `Pinned`, is never in the set and never empties it). A failed queue read keeps the last good lists (`useVideoWork`'s `load`) |
| `BatchArrives`, `TrainDocks` | `app/(tabs)/index.tsx` `onAllAdded`: a queue this screen saw adding, while the adding item was on screen, ends with everything in; the arrival ends after `ARRIVAL_HOLD_MS` |
| `YouSwipe` | `components/transfers/MessageBar.tsx` the pan's successful end past a third of the width reads the keys on the bar then (`swiped`), and after the fly-off calls `onDismiss` with them, which is `useMessageBar`'s `dismiss` (`hideable` leaves danger and adding items out: `Hideable`; nothing new to hide does nothing: `swiped' # {}`). The pan and the screen reader's hide action are off while an arrival plays (`~arriving`) and when nothing on the bar is hideable |
| `YouUndo`, `UndoTimesOut` | `useMessageBar`'s `dismiss`: the "Message bar hidden." notice's Undo calls `undoDismiss` (`messageBarModel.ts`) with the keys that swipe hid, and its 5 s timeout (`UNDO_BASE_MS`) in `showNotice` |
