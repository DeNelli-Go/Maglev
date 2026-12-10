# Cloud share links

You paste or share a Google Drive, MediaFire or OneDrive link, and Maglev downloads the file behind it instead of the host's web page. The host hands out the file's own address only for a while (a signed token or a session cookie), so Maglev keeps the share link and reads it again whenever it needs the address. The model checks that a page is never saved as the file, that a link Maglev can't read ends on its own plain error, that a download Android stopped reads the share link again before it writes, and that the saved link is always the share link.

Check it:

```bash
node scripts/check-models.js specs/cloud-share-links
```

## States

```mermaid
stateDiagram-v2
  state "Reading the share link" as Reading
  state "Downloading" as Downloading
  state "Paused" as Paused
  state "Plain error with its own words" as Error
  state "Finished" as Finished
  [*] --> Reading: you add the link
  Reading --> Downloading: the file, or Drive's warning form, gives the address
  Reading --> Error: private, quota, Google Docs, folder, deleted, or a page Maglev can't read
  Downloading --> Downloading: the address runs out, Maglev reads the share link again
  Downloading --> Finished: every byte is in
  Downloading --> Paused: you pause
  Paused --> Downloading: you resume
  Paused --> Reading: you paste the link again (Change link)
  Error --> Reading: Retry
  Downloading --> Downloading: Android closes Maglev, you open it, it reads the share link again
```

## Rules

| Rule | In plain words |
|---|---|
| `NeverSavesPage` | A share link never saves an HTML page as the file. |
| `FailureIsPlain` | A link you added never disappears, and a download in error always has a code of its own (`SHARE_*`), so the screen can say what happened and offer a button. |
| `ResumeReadsAgain` | No byte is written with an address found before Android closed Maglev: a restored download reads the share link first. |
| `LinkStaysShare` | The download's saved link is the share link, so Retry, Change link and a restart can always read it again. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `ShareLinks.cfg` | The design above. | All rules hold in all 504 reachable states. |
| `SavesPage.cfg` | Takes whatever the host answered with for the file. | `NeverSavesPage` breaks in 2 steps: you add a link whose file is over Drive's quota, and the quota page is saved as the file. |
| `SilentFail.cfg` | Drops a link whose page it can't read. | `FailureIsPlain` breaks in 2 steps: you add a link, Maglev can't read the page, and the download is gone with nothing on screen. |
| `KeepsDirect.cfg` | Saves the found address with the download. | `ResumeReadsAgain` breaks in 5 steps: you add a link, the address is found, you go home, Android closes Maglev, and the restored download writes with the old address. |
| `BindsDirect.cfg` | Saves the found address as the download's link. | `LinkStaysShare` breaks in 2 steps: once the address runs out there is no share link left to read. |

## Actions and the code they stand for

| Action | Code |
|---|---|
| `YouAdd` | `native/maglev-core/src/http_dl/driver/actions.rs` `add`, then `driver/transfer.rs` `run_probe` |
| `Read` | `native/maglev-core/src/http_dl/share_link.rs` `resolve`, called by `driver.rs` `probe_any` (probe) and `driver/transfer.rs` `ensure_direct` (transfer) |
| `Write`, `Finish` | `driver/transfer.rs` `transfer` with `build_get` on `Live::direct`; `finish_checked` looks at a download with no ETag through `Live::direct` (read first when there is none) before it finishes |
| `DirectRefused` | `driver/transfer.rs` `transfer` (one connection) and `driver/segments.rs` `run_parts` (several): 401, 403, 404, 410 or a page on the direct address clears `Live::direct` and reads the share link again; once bytes have moved on the new address a later refusal does the same, and a refusal straight after a read is judged as on any link (on one connection the check comes before `judge_get`, so a page sent as 200 to a resume never empties the part file; on several, at most `MAX_PART_READS` reads per transfer). `finish_checked` does the same for its final look, and a refusal right after that read waits and retries: never "changed" for an address that ran out |
| `YouPause`, `YouResume` | `driver/actions.rs` `pause`, `resume` |
| `YouRetryOrChangeLink` | `driver/actions.rs` `retry` and `refresh_url` (`NewLinkBind::apply` clears `Live::direct`) |
| `AndroidKillsMaglev` | Android does this. `Live` is memory only, so `Live::direct` is gone; `DlRecord.url` (saved) is the share link. |
| `YouOpenMaglev` | `driver/manager.rs` `restore` |
| `HostChanges`, `AddressRunsOut` | The host does these. No Maglev code runs. |
| `YouGoHome` | Android does this. No Maglev code runs. |

## What the model leaves out

- Several downloads. Each one reads its own share link and holds its own address, so one is enough.
- Queued, rule pauses and the slot limit. They decide when the transfer runs, not which address it uses; every way back to `downloading` goes through the same read.
- Which host it is. Drive, MediaFire and OneDrive differ in how the page is read, not in how the download moves between states.
- Several connections. Every part of a split download asks the same `Live::direct` address; a refusal stops every part, clears it for all of them and keeps the layout.
