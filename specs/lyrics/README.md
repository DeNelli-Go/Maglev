# Lyrics for audio saves

With the Lyrics setting on, an MP3, Opus or M4A save of a song gets its words: a lookup starts when the download is added (the site's subtitles first, LRCLIB only when they give none or are too slow), the conversion writes them into the file as plain text, and synced lyrics are written next to the song as `<name>.lrc` once it is finished. Lyrics that come after the conversion's 10 second wait are added to the finished file in the same step that writes the `.lrc`; when either fails in a way a later try may fix, the folder stays for a later poll. Turning the Lyrics setting off discards the folder at the next check: the conversion's, the lookup's end, or the write's. The lookup's result waits in a staging folder (`files/lyrics-staging/<id>/`) that a `.fetching` marker on disk and a latch in memory describe. Android can kill Maglev at any moment, the user can remove the download while its `.lrc` is being written into a picked folder, and two downloads share one conversion slot. The model checks that none of this makes a conversion wait too long, holds up another download, or deletes a file that isn't the removed download's own.

Check it:

```bash
node scripts/check-models.js specs/lyrics
```

## States

The chart shows one download's staging folder in the design that shipped (`Lyrics.cfg`).

```mermaid
stateDiagram-v2
  state "Looking (.fetching marker)" as Fetching
  state "Lyrics found (synced.lrc)" as Found
  state "Writing the .lrc" as Writing
  state "No folder" as None
  [*] --> Fetching: you add an audio save of a song
  Fetching --> Found: the lookup finds synced lyrics
  Fetching --> None: the lookup finds none
  Fetching --> None: a poll finds the marker with no lookup running (it died with the app)
  Found --> Writing: the download is finished, a poll claims it
  Writing --> None: written and recorded, or handed to the removal
  Writing --> Found: Android kills Maglev; a later poll tries again
  Writing --> Found: adding late lyrics or writing the .lrc failed (storage full, a read or write error); a later poll tries again
  Writing --> None: the Lyrics setting was turned off; nothing is written
  Found --> None: a week old and the download not finished
  Fetching --> None: the Lyrics setting is off when the conversion reads it or the lookup ends
  Found --> None: the Lyrics setting is off when the conversion reads it
  Fetching --> None: you remove the download
  Found --> None: you remove the download
```

The conversion of the same download reads the folder before it takes the conversion slot, waiting for the latch at most 10 seconds. After Android kills Maglev the latch is gone and the marker stays, so the conversion reads no lyrics at once.

## Rules

| Rule | In plain words |
|---|---|
| `EmbedNeverPastDeadline` | The conversion never waits for lyrics past its 10 second deadline. |
| `SlotNeverWaitsOnLyrics` | A download waiting for its lyrics never holds the one conversion slot, so a slow lookup never holds up another download. |
| `RemovedLeavesNoFolder` | A removed download leaves nothing staged once no write of its own is in progress; a lookup that ends late never brings the folder back. |
| `NoOrphanLrc` | A download removed with its files leaves no `.lrc` Maglev wrote for it, even when the removal came while the file was being written. |
| `RecordIsOwn` | A record names only a `.lrc` that download wrote and that is still there, so removing a download deletes its own `.lrc` and never another download's. |
| `UserLrcKept` | A `.lrc` of the user's own beside the song is never replaced or deleted. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `SlotFirst.cfg` | The conversion takes the slot, then waits up to 10 seconds for the lookup. | `SlotNeverWaitsOnLyrics` breaks in 2 steps: you add a song and its conversion starts while the lookup runs. |
| `NoHandOff.cfg` | The `.lrc` is written outside the lock and always recorded afterwards. | `RecordIsOwn` breaks in 10 steps: a poll claims a finished song, you remove it, the write finishes and records a file for a download that is gone. |
| `ByName.cfg` | Removing a download with its files deletes the `.lrc` named after the song. | `UserLrcKept` breaks in 2 steps: the user's own `.lrc` sat beside the song. |
| `Lyrics.cfg` | Lyrics read before the slot; the `.lrc` written outside the lock, recorded under the download's id in the same lock step that ends placing; a removal during the write is handed to the write (`removedWhilePlacing`), which deletes or keeps the new file; a failed late tag or `.lrc` write keeps the folder only when no removal came. | All rules hold in all 20,992 reachable states. |

## Actions and the code they stand for

All in `modules/maglev-engine/android/src/main/java/com/maglev/engine/`.

| Action | Code |
|---|---|
| `YouAdd` | `EngineHost.kt` `addDownload`, then `videosites/LyricsStaging.kt` `start` |
| `LookupEnds` | `LyricsStaging.start`, the lock at the end of its IO job |
| `ConversionStarts`, `LyricsRead`, `TenSecondsPass` | `EngineHost.kt` the `convert` lambda and `saveM4a`, calling `LyricsStaging.forEmbed` |
| `TakesSlot`, `ConversionEnds` | `EngineHost.kt` `mp3Slot` in the `convert` lambda |
| `SweepsDeadMarker`, `SweepsAWeekOld`, `PlaceClaims` | `LyricsStaging.place` |
| `PlaceWrites`, `PlaceWriteFails`, `PlaceEnds` | `LyricsStaging.placeOne` (with `LyricsStaging.retag` for lyrics that came late, and `keepForRetry` for a try that may work later) |
| `PlaceFindsOff` | `LyricsStaging.placeOne`, the Lyrics setting check that calls `discard` |
| `OffDiscards` | `LyricsStaging.forEmbed` (the Lyrics setting check that calls `discard`) and the lock at the end of `LyricsStaging.start`'s IO job |
| `YouRemove` | `EngineHost.kt` remove, calling `LyricsStaging.discard` and `LyricsStaging.removePlaced` |
| `AndroidKills` | Android does this. No Maglev code runs. |

## What the model leaves out

- Whether lyrics are found, and where from (the site's subtitles first, LRCLIB only when they give none or are too slow; the first answer is final): the lookup's end is either "found synced lyrics" or "none".
- Adding late lyrics to the finished file (`retag`, when the conversion's wait ran out and marked the folder `.missed`). It runs inside `PlaceWrites`, under the same claim, so a removal during it is handed over the same way: the write deletes the song too if its swap put it back. The swap itself is a copy beside the song (`.<id>.lyrics.tmp`) and one rename, done only when the song still matches the stamp the tag step left (`.stamp`: size, time, inode), checked before the copy and right before the rename. The number of tries (three at most, 30 s apart) is not modelled: `PlaceEnds` may keep the folder any number of times, which covers it. Plain lyrics are embedded only and never placed, which is the "none" path for the folder.
- The M4A tag step takes no slot; it reads lyrics the same way, so `EmbedNeverPastDeadline` covers it.
- Android killing Maglev between the `.lrc` write and its record (`lost`): that file is then not recorded, so removing the download with its files leaves it, and the next placing finds the name taken and keeps it. The window is one prefs write long.
- The copy of a song into a picked folder: placing waits for it on a later poll, which is a step the model already has (the claim simply happens later).
