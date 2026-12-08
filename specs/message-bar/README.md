# Message bar

One bar above Transfers holds the things that are not one download: links being added, storage, a rule or the schedule holding work, Boost, a copied link. You can swipe it away, take that back with Undo, and it comes back only when something new happens. A batch that ends with everything in plays a small train on the bar before its line goes. The polls, your swipe, Undo and the train can land in any order; the model checks that none of those orders shows a bar you hid, hides something new, or draws an empty bar.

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
  Train --> Hidden: you swipe it away
```

## Rules

| Rule | In plain words |
|---|---|
| `NewThingShows` | Something that appeared after your swipe always brings the bar back. |
| `StaysAway` | After you swipe the bar away, it stays away until something new holds or you tap Undo. A train never plays on a bar you hid. |
| `NeverEmpty` | The bar is drawn only while something holds, or while the train plays. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Expected result |
|---|---|---|
| `MessageBar.cfg` | A key that leaves is forgotten from the dismissed set; a swipe stops the train. | All rules hold. |
| `Remembers.cfg` | The dismissed set keeps a key after it leaves. | `NewThingShows` breaks: storage runs low, you swipe, space comes back, it runs low again, and the bar stays hidden. |
| `TrainIgnoresSwipe.cfg` | The train finishes on a bar you swiped away. | `StaysAway` breaks: you swipe during the train and the bar is still drawn. |
| `RestoresBefore.cfg` | Undo puts back the whole dismissed set from before the swipe (less what has left since). | `NewThingShows` breaks: you swipe storage away, a batch starts adding, you swipe again, the batch ends, storage clears and comes back as new, and Undo puts storage back into the set, so the new storage warning is hidden. This was the first shipped rule; CI's run of the model found it. |

`dismissed` stays a subset of `items` in every step, which is why a thing that appears is never already dismissed in the shipped design. Undo takes away only `swiped`, the keys that swipe hid, so it can only show more, never hide a thing that came after the swipe.

## Actions and the code they stand for

| Action | Code |
|---|---|
| `ThingAppears`, `ThingLeaves` | `components/transfers/useMessageBar.ts` builds the items on each render (queue poll, free space read, block change, Boost poll, clipboard); its effect calls `nextDismissed` (`messageBarModel.ts`), which forgets keys that left |
| `BatchArrives`, `TrainDocks` | `app/(tabs)/index.tsx` `onAllAdded`: a queue this screen saw adding, while the adding item was on screen, ends with everything in; the arrival ends after `ARRIVAL_HOLD_MS` |
| `YouSwipe` | `components/transfers/MessageBar.tsx` the pan's end past a third of the width calls `onDismiss`, which is `useMessageBar`'s `dismiss` (`dismissAll`). The train stops because the bar is no longer drawn |
| `YouUndo`, `UndoTimesOut` | `useMessageBar`'s `dismiss`: the "Message bar hidden." notice's Undo calls `undoDismiss` (`messageBarModel.ts`) with the keys that swipe hid, and its 4 s timeout in `showNotice` |
