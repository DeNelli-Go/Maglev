# Torrents

Torrents move between downloading, queued, seeding, completed, paused, moving, and file-health states. Rust's pure planner (`scheduler.rs`) assigns download slots and seed slots in `added_at` order, enforces seed ratio/time limits unless the user waived them by resuming, stops a finished torrent at once when **Stop when done** applies to it, keeps health-tagged torrents stopped without overwriting a user pause, and leaves moving torrents alone. When you answer missing files with a download (Recheck or Use same folder), the tag goes in the same step as the torrent is let go: the pause the tag left and a seed-limit stop are lifted (the seed limit waived only until the torrent is finished again), and a pause by you stays.

**Stop when done** is a switch in Settings, and per torrent in its options. A finished torrent it applies to never seeds: it gets the same `seed_limit` tag a reached seed limit gives (shown as **Completed**), Resume keeps it there, and neither the waiver nor an engine restart lets it upload again.

The model checks two torrents competing for 1 download slot and 1 seed slot across completion, seed limits, user pauses/resumes, health tags, download answers to missing files, storage moves, the Stop when done switch in Settings and each torrent's own choice (`default`, `on`, `off`, changed at any time), ticking more files, engine restarts of a stopped torrent and the app starting again.

Check it:

```bash
node scripts/check-models.js specs/torrents
```

## States

The chart shows one torrent's lifecycle in the shipped design (`Torrents.cfg`).

```mermaid
stateDiagram-v2
  state "Downloading" as Downloading
  state "Queued (waiting for slot)" as Queued
  state "Seeding" as Seeding
  state "Completed (parked or seed limit)" as Completed
  state "Paused by user" as UserPaused
  state "Paused (file health)" as HealthPaused
  state "Moving storage" as Moving

  [*] --> Downloading: slot free
  [*] --> Queued: slot full
  Queued --> Downloading: slot opens
  Downloading --> Seeding: finishes [seed slot free]
  Downloading --> Completed: finishes [seed slot full]
  Seeding --> Completed: seed limit hit or slot lost
  Completed --> Seeding: slot opens or you resume (waives limit) [switch off]
  Downloading --> Completed: finishes [Stop when done on]
  Seeding --> Completed: you turn Stop when done on
  Completed --> Completed: you resume [finished, Stop when done on]
  Completed --> Queued: you tick more files (the stop is released)
  Downloading --> UserPaused: you pause
  Queued --> UserPaused: you pause
  Seeding --> UserPaused: you pause
  UserPaused --> Downloading: you resume [unfinished, slot free]
  UserPaused --> Queued: you resume [unfinished, slot full]
  UserPaused --> Seeding: you resume [finished, slot free]
  UserPaused --> Completed: you resume [finished, slot full]
  Downloading --> HealthPaused: missing/changed files
  Seeding --> HealthPaused: missing/changed files
  HealthPaused --> Downloading: recheck/relocate clears tag
  HealthPaused --> Downloading: Recheck or Use same folder (seed limit waived until finished)
  HealthPaused --> UserPaused: Recheck or Use same folder [you had paused it]
  Downloading --> Moving: move storage
  Seeding --> Moving: move storage
  Moving --> Downloading: move finishes
```

## Rules

Each rule is an invariant in `Torrents.tla`. TLC checks it in every state it can reach.

| Rule | In plain words |
|---|---|
| `DownloadSlotsRespected` | Active downloading torrents never exceed `max_active_downloads`. |
| `SeedSlotsRespected` | Active seeding torrents never exceed `max_active_seeds`. |
| `FinishedNeverQueued` | A finished torrent without a seed slot is parked as **Completed**, never shown as **Queued**. |
| `HealthNeverRuns` | A torrent with a file-health tag never runs until the tag is cleared. |
| `UserPauseWins` | A torrent you paused never runs and is never queued, even when slots open or health tags appear. |
| `WaivedNeverSeedLimited` | Once you resume a torrent past its seed limit, the ratio and time limits never stop it again. (Stop when done still can: that is a later choice of yours.) |
| `WaiverOnlyPastALimit` | Resume waives the limits only for a torrent that reached its ratio or time limit. One that Stop when done stopped, and that you then let share, keeps its limits. (A download answer's waiver, which ends at the finish, is the other way to it.) |
| `NoSeedWhenStopWhenDone` | A finished torrent with Stop when done on never runs, so it uploads nothing. |
| `ResumeKeepsStopped` | A finished torrent with Stop when done on is always the `seed_limit` stop (**Completed**) or your own pause, whatever Resume, a restart or the switch did; never a torrent the planner may start. |
| `SeedLimitOnlyFinished` | A `seed_limit` stop with no health tag is always a finished torrent: one with a file ticked since is released into the queue (or, with a downloaded file gone, sent to Needs your choice), never parked as **Completed**. With a health tag it waits, shown as paused, and is released once the tag clears. |
| `OwnOffKeepsSharing` | A torrent whose own choice is **off** is never stopped by the switch, even with the switch in Settings on. |
| `NeverReleasedWhileTagged` | A torrent a health tag holds keeps a pause, is not queued and does not run: a download answer clears the tag in the same step as it lets the torrent go. |
| `WaiverEndsAtFinish` | A waiver given by a download answer lasts only while the torrent is unfinished: once it is finished again, the seed limits apply. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

Each design is a `.cfg` that sets `DESIGN`. The rejected ones stay, with the rule they break, so `check-models.js` keeps proving why they were rejected.

| Design | What it did | Result |
|---|---|---|
| `Torrents.cfg` | Shipped design (`scheduler.rs` + `engine.rs` + `file_health.rs`): separate download/seed slots, `Action::Park` for finished torrents without a seed slot, health checked before candidates, `limits_waived` on resume, and a download answer's waiver ended at finished. | All rules hold in all 283,517 reachable states. |
| `QueueFinished.cfg` | Sent finished torrents without a seed slot to `Action::Queue` instead of `Action::Park`. | `FinishedNeverQueued` breaks in 2 steps: `"a"` finishes and takes the seed slot, `"b"` finishes and lands in `QUEUED` instead of `COMPLETED`. |
| `HealthIgnored.cfg` | Planner skipped the health check before assigning slots. | `HealthNeverRuns` breaks in 1 step: missing files trigger on the running torrent and it keeps running. |
| `WaiverWins.cfg` | Stop when done respected `limits_waived`, and Resume on a finished torrent with the switch on waived the limits as before. | `NoSeedWhenStopWhenDone` breaks in 4 steps: `"a"` finishes and hits its seed limit, you turn the switch on, and Resume waives the limit and lets it seed. |
| `WaiveAnyStop.cfg` | Resume waived the limits on any finished `seed_limit` stop, the Stop when done one included. | `WaiverOnlyPastALimit` breaks in 3 steps: `"a"` finishes and the switch stops it, you turn the switch off, and Resume waives limits it never reached, so it would share forever. |
| `HeldLeftRunning.cfg` | The engine's restart out of an error re-paused only a user pause, and the planner left a `seed_limit` torrent alone even while librqbit ran it (the engine before Stop when done). | `NoSeedWhenStopWhenDone` breaks in 2 steps: `"a"` finishes and stops, the engine restarts it, and nothing stops it again. |
| `AddFilesKeepsStop.cfg` | Ticking another file of a `seed_limit` torrent left the tag on. | `SeedLimitOnlyFinished` breaks in 2 steps: `"a"` finishes and stops, you tick a file, and it sits as **Completed** with something left to download. |
| `OwnIgnored.cfg` | The planner read only the switch in Settings. | `OwnOffKeepsSharing` breaks in 1 step: `"a"`'s own choice is off, Settings say on, and it is stopped. |
| `NoLimitsWaived.cfg` | Planner ignored `limits_waived` after the user resumed a seed-limited torrent. | `WaivedNeverSeedLimited` breaks in 4 steps: `"a"` finishes, hits its seed limit, you resume it, and the planner pauses it for `seed_limit` again. |
| `WaiverKept.cfg` | A download answer's seed-limit waiver never ended. | `WaiverEndsAtFinish` breaks in 4 steps: `"a"` finishes and stops (its own Stop when done is on), loses a file, you answer with a download, and it finishes again still waived, so it would seed forever. |

## Actions and the code they stand for

| Action | Code |
|---|---|
| `DownloadFinishes` | `engine.rs` tick (`real_finished` flips true) → `scheduler.rs` `plan`. |
| `SeedLimitHits` | `scheduler.rs` `seed_limit_hit` → `Action::Pause { reason: "seed_limit" }`. |
| `Plan` (`StopsNow`) | `scheduler.rs` `stops_when_done` / `seed_limit_hit` (the switch wins over `limits_waived`), and the pass that pauses a `seed_limit` torrent librqbit is running. |
| `YouSwitchSettings`, `YouSetOwn` | `engine/settings.rs` `apply_config` (`stop_when_done`) and `set_torrent_stop_when_done` (saves the `Option<bool>`, bumps `user_gen`), each followed by `apply_no_seed` and `tick_soon`. `EffOf` is `scheduler.rs` `stops_when_done`. |
| `YouAddFiles` | `engine/control.rs` `set_included_files` / `set_file_priorities`, then the pass it runs: `engine/tick.rs` `release_seed_stops` (before the plan; health none, folder there, then `files_missing` decides between queued and `files_missing`). |
| `HealthClears` (its release) | The same `release_seed_stops` on the next pass, which runs every pass. |
| `EngineRestarts` | `engine/control.rs` `resume_with` (librqbit error state) and `engine/health.rs` `restart_after_disk_full`, each with `repause_if_held`. |
| `AppRestarts` | Engine start: librqbit restores the torrents, the `seed_limit` tag comes back from `maglev_meta.json`, and the first `tick` plans again. |
| `YouPause` | `engine.rs` `pause` (`reject_if_moving`, sets `paused_by = "user"`). |
| `YouResume` | `engine.rs` `resume_with` (`reject_if_moving`, rejects health tags, sets `limits_waived = true` when resuming a finished torrent from `seed_limit` that reached its ratio or time limit, `scheduler.rs` `ratio_or_time_limit_reached`; a finished torrent with Stop when done on keeps or gets `seed_limit` instead). |
| `HealthTriggers`, `HealthClears` | `engine.rs` health check / `set_health` / recheck (`scheduler.rs` health-first branch). |
| `YouRedownload` | Recheck: `engine/control.rs` `recheck` with `user` true → `recheck_async` → `file_health.rs` `start_missing_recheck`. Use same folder: `engine/add.rs` `resolve_files` `"again"`. Both call `file_health.rs` `release_for_download` in the same meta update that clears the tag. |
| `DownloadFinishes` (waiver end) | `engine/tick.rs` → `file_health.rs` `end_download_waiver` on a checked, finished torrent. |
| `MoveStarts`, `MoveFinishes` | `engine.rs` `move_storage` (`TorrentState::Moving`, hidden from planner). |

## What the model leaves out

- **The waiver is stricter in the model than in the code.** The model waives limits only for a torrent that reached a limit, and it keeps that as a fact once set. The code does not store it: `resume_with` checks the current ratio and the current seeding time against the limits in Settings at the moment of Resume, and it cannot tell a "Stop when done" stop from a limit stop. A torrent that finished below its limits, and whose limits were lowered in Settings before Resume, is waived by the code and not by the model.

- **The pass after a ticked file.** The engine releases a `seed_limit` stop in the pass that `set_included_files` runs right after the change, before that pass plans, so the release and the planner's decision come together. The model folds that pass into `YouAddFiles`. Between the tap and that pass the torrent shows as paused.
- **Freeing a staged copy at the stop (Kotlin).** In a custom folder, Kotlin deletes the staged files of a finished stop once the copy in the user's folder is verified, and marks the torrent so Resume explains why it can't share again. The mark is set before the delete starts and taken back when nothing was freed, and Resume drops it once the torrent left the stop or its staged files are back. The model has no files on disk; the freed copy is the `gone` choice of `YouAddFiles`, and the engine's own file check (`files_missing`) covers every other path.

- **The moment between finishing and the planner's pass.** The model plans in the same step as the finish. The engine's pass runs every second and can wait on `tick_lock` (a move, a recheck) for longer. Upload is still refused from the finishing piece on: librqbit's own check (`maglev_no_seed`, `MAGLEV_PATCH.md` hunk 33) drops every piece request once the torrent is finished and the switch applies to it, so the pass only changes what the screen shows. The flag is set when a torrent is added or restored and every pass after; a chunk already being written when the last piece is verified can still go out.
- **Locks.** `resume_with` and `apply_no_seed` read the config and the torrent metadata one after the other, never one inside the other; the tick reads the config once, before it takes the metadata lock. `apply_config` changes the config under the tick lock, so a pass never sets the upload refusal back from a config it copied before the change.

- **Governance rules (`wifi_only`, `vpn_required`, `battery`, `schedule`, `seed_metered`, `storage_full`) and "Resume anyway":** modelled separately in [`specs/transfer-rules/`](../transfer-rules/).
- **Magnet resolution (`INITIALIZING`, `no_peers`) and `CHECKING`:** before metadata arrives or while hashing, a torrent has no download/seed slot conflict of its own; once verified it enters the states modelled here.
- **More than 2 torrents or larger slot limits:** 2 torrents with 1 download slot and 1 seed slot are enough for two torrents to compete for both slots, park, and swap when one pauses, finishes, hits a seed limit, or moves.
