//! Governance checks and `dispatch`: every event goes through the machine here, and its effects run here.

use super::*;

impl Downloads {
    // ---- state changes ------------------------------------------------------------------------------------------

    /// The blocking tags that apply to one download, after its "Resume anyway" exemption.
    pub(super) fn blocked_for(&self, id: &str) -> Vec<String> {
        let allowed = self.inner.lock().records.get(id).map(|r| r.allowed_anyway).unwrap_or(false);
        effective_blocked(allowed, &self.blocked.lock())
    }

    pub(super) fn gov_allows_for(&self, id: &str) -> bool {
        self.blocked_for(id).is_empty()
    }

    /// The tag a new or retried download pauses for: the most user-actionable one (`top_block`).
    pub(super) fn first_block(&self) -> Option<String> {
        top_block(&self.blocked.lock()).cloned()
    }

    /// Free and total bytes of the volume holding `folder` (`space_at`).
    pub(super) fn space_of(&self, folder: &Path) -> Option<Space> {
        #[cfg(test)]
        if let Some(s) = *self.space_test.lock() {
            return Some(s);
        }
        space_at(folder)
    }

    /// Total bytes of the volume a stream's size estimate is checked against (`plan::usable_est`): the download folder
    /// Kotlin hands Rust (the default folder, a direct SAF path, or staging), which is the folder the app's
    /// `getFreeSpace` reads its `totalBytes` from, so the app's `usableEstimate` and the engine drop the same
    /// estimates. In staging mode that is the staging volume: Rust never sees the SAF target. Read off the async
    /// workers (`block_in_place`), since statvfs can wait on a slow card.
    pub(super) fn estimate_volume_total(&self) -> Option<u64> {
        tokio::task::block_in_place(|| self.space_of(&self.default_dir)).map(|s| s.total)
    }

    /// Resume admission for one download (`rules::resume_fits_space`): what it still has to write, plus what the other
    /// transfers on its volume will write on their own, must leave the storage guard's reserve free on its folder's
    /// volume, the one the guard reads too. While the guard's `storage_full` tag holds, the guard's release level
    /// counts instead, so the two agree. The caller holds `admission()` until it has written the outcome.
    pub(super) fn resume_has_room(&self, id: &str) -> bool {
        let Some((folder, size, held)) =
            self.inner.lock().records.get(id).map(|r| (PathBuf::from(&r.folder), r.size, r.held))
        else {
            return true;
        };
        let guard = self.blocked.lock().iter().any(|t| t == crate::scheduler::TAG_STORAGE_FULL);
        let others = self.others_need(&folder, Some(id));
        resume_fits_space(size, held, others, self.admission_space(&folder), guard)
    }

    /// The resume admission's lock (see the `admission` field). Never taken while holding the download list's lock.
    pub(crate) fn admission(&self) -> parking_lot::MutexGuard<'_, ()> {
        self.admission.lock()
    }

    /// `nativeSetTargetFree`: the SAF target's free bytes in staging mode, -1 when not staging or unknown.
    pub fn set_target_free(&self, bytes: i64) {
        self.target_free.store(bytes, Ordering::SeqCst);
    }

    /// Lets the resume admission of a link download count what torrents still need (the engine sets it once).
    pub fn set_torrents_need(&self, f: Box<dyn Fn(&Path) -> u64 + Send + Sync>) {
        let _ = self.torrents_need.set(f);
    }

    /// Free space a resume on `folder` can count on: its volume's, and in staging mode for a folder under the download
    /// folder, no more than the SAF target's, where the files are copied when they finish. The storage guard reads
    /// the same smaller free space.
    pub(crate) fn admission_space(&self, folder: &Path) -> Option<Space> {
        let s = self.space_of(folder)?;
        let target = self.target_free.load(Ordering::SeqCst);
        if target >= 0 && folder.starts_with(&self.default_dir) {
            return Some(Space { free: s.free.min(target as u64), total: s.total });
        }
        Some(s)
    }

    /// What link downloads that write on their own (`writes_on_its_own`) still need on `folder`'s volume, leaving out
    /// `exclude`. An unknown size counts as nothing, as in the admission of the download itself.
    pub(crate) fn writers_need(&self, folder: &Path, exclude: Option<&str>) -> u64 {
        let rows: Vec<(PathBuf, u64)> = self
            .inner
            .lock()
            .records
            .values()
            .filter(|r| Some(r.id.as_str()) != exclude && writes_on_its_own(r.state))
            .filter_map(|r| {
                let need = r.size.map(|s| s.saturating_sub(r.held)).unwrap_or(0);
                (need > 0).then(|| (PathBuf::from(&r.folder), need))
            })
            .collect();
        rows.into_iter().filter(|(f, _)| same_volume(f, folder)).map(|(_, n)| n).sum()
    }

    /// Every other writer on `folder`'s volume: link downloads and torrents.
    pub(super) fn others_need(&self, folder: &Path, exclude: Option<&str>) -> u64 {
        let torrents = self.torrents_need.get().map(|f| f(folder)).unwrap_or(0);
        self.writers_need(folder, exclude).saturating_add(torrents)
    }

    pub(super) fn is_offline(&self) -> bool {
        self.blocked.lock().iter().any(|t| t == OFFLINE_TAG)
    }

    /// The downloads that belong to one debrid job, as `(download id, file key)`, whatever their state. A debrid job
    /// calls this at load to find a download that was started but never written into the job (the app was killed
    /// between the two saves), so the file is not started a second time.
    pub fn children_of_job(&self, job_id: &str) -> Vec<(String, String)> {
        let inner = self.inner.lock();
        let mut out: Vec<(String, String)> = inner
            .records
            .values()
            .filter(|r| r.debrid_job_id.as_deref() == Some(job_id) && r.state != State::Gone)
            .map(|r| (r.id.clone(), r.file_key.clone().unwrap_or_default()))
            .collect();
        out.sort();
        out
    }

    /// Unties downloads from debrid jobs that no longer exist: every download whose job id `keep` rejects. Such a
    /// download would otherwise wait for a fresh link that no job will ever fetch, with "Paste new link" hidden. Once
    /// untied it is an ordinary link download; its link stays secret (never saved or logged in full). Returns how many
    /// changed.
    pub fn release_debrid_children(&self, keep: &dyn Fn(&str) -> bool) -> usize {
        let n = {
            let mut inner = self.inner.lock();
            let mut n = 0;
            for r in inner.records.values_mut() {
                if r.debrid_job_id.as_deref().map(|j| !keep(j)).unwrap_or(false) {
                    r.debrid_job_id = None;
                    r.file_key = None;
                    n += 1;
                }
            }
            n
        };
        if n > 0 {
            self.save();
        }
        n
    }

    pub fn network_blocked(&self) -> bool {
        blocks_network(&self.blocked.lock())
    }

    pub(super) fn active_count(inner: &Inner) -> usize {
        inner.records.values().filter(|r| r.state == State::Downloading).count()
    }

    /// Runs the machine for one download and executes the effects that need the whole list.
    pub(super) fn dispatch(self: &Arc<Self>, id: &str, ev: Event) -> (State, Vec<Effect>) {
        self.dispatch_inner(id, ev, None, None)
    }

    pub(super) fn dispatch_tagged(self: &Arc<Self>, id: &str, ev: Event, tag: Option<&str>) -> (State, Vec<Effect>) {
        self.dispatch_inner(id, ev, tag, None)
    }

    pub(super) fn dispatch_inner(self: &Arc<Self>, id: &str, ev: Event, tag: Option<&str>, err_msg: Option<&str>) -> (State, Vec<Effect>) {
        self.dispatch_if(id, tag, err_msg, |_, _| Some(ev)).unwrap_or((State::Gone, vec![]))
    }

    /// Runs `prepare` and the machine step it asks for under one lock, so nothing (a Resume, a pass of the queue) can
    /// slip between a change to the record and its transition. `prepare` returns the event to step, or None to leave
    /// the record as it found it; the result is None then, and when the record is gone.
    pub(super) fn dispatch_if(
        self: &Arc<Self>,
        id: &str,
        tag: Option<&str>,
        err_msg: Option<&str>,
        prepare: impl FnOnce(&mut DlRecord, &mut Live) -> Option<Event>,
    ) -> Option<(State, Vec<Effect>)> {
        let mut guard = self.inner.lock();
        let inner = &mut *guard;
        let rec = inner.records.get_mut(id)?;
        let live = inner.live.entry(id.to_string()).or_default();
        let ev = prepare(rec, live)?;
        let before = rec.state;
        let (next, effects) = step(before, ev);
        rec.state = next;
        // Audio-extraction downloads always hold in Verifying with mux_needed = true until Kotlin finishes or removes them.
        if rec.extract_audio && next == State::Verifying {
            rec.mux_needed = true;
            // Only on the way in: an event that leaves a running conversion in `Verifying` must not wipe its percent.
            if before != State::Verifying {
                rec.mux_progress = None;
            }
        }
        // Count what the stretch that is ending downloaded, before the effects touch `held`.
        account_leave(rec, live, before, self.metered.load(Ordering::Relaxed));

        match next {
            State::Paused(PauseReason::User) => rec.paused_tag = Some("user".to_string()),
            State::Paused(PauseReason::Storage) => {
                rec.paused_tag = Some(storage_pause_tag(tag, rec.paused_tag.as_deref()));
            }
            State::Paused(_) => {
                if before != next || tag.is_some() {
                    rec.paused_tag = tag.map(str::to_string).or_else(|| rec.paused_tag.clone());
                }
            }
            _ => rec.paused_tag = None,
        }
        if next == State::Finished {
            rec.allowed_anyway = false;
        }
        match next {
            State::Error(e) => {
                let message = if e == DlError::MuxFailed && rec.extract_audio {
                    err_msg
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| "Couldn't take the sound from this video. Try again.".to_string())
                } else {
                    error_message(e, rec.status)
                };
                rec.error = Some(DlErrInfo {
                    code: e.as_str().to_string(),
                    message,
                    http_status: if e == DlError::HttpStatus { rec.status } else { None },
                });
            }
            State::NeedsLink => {
                rec.error = Some(needs_link_info(rec.status, rec.needs_login, rec.link_login, rec.from_read));
            }
            State::Downloading | State::Queued | State::Resolving | State::Verifying | State::Finished => {
                rec.error = None;
            }
            _ => {}
        }
        if next == State::Downloading && before != State::Downloading {
            live.bps = 0;
        }
        if next != State::Downloading {
            live.bps = 0;
            live.stalled = false;
        }

        for e in &effects {
            match e {
                Effect::Probe => {
                    rec.status = None;
                    rec.error = None;
                    let me = self.clone();
                    let id2 = id.to_string();
                    let jh = self.handle.spawn(async move { me.run_probe(id2).await });
                    if let Some(old) = live.task.replace(jh) {
                        old.abort();
                    }
                }
                Effect::StartSegments => {
                    live.attempts = 0;
                    live.denied = 0;
                    live.stalls = 0;
                    live.stalled = false;
                    rec.notice = None;
                    let me = self.clone();
                    let id2 = id.to_string();
                    let jh = self.handle.spawn(async move { me.transfer(id2).await });
                    if let Some(old) = live.task.replace(jh) {
                        old.abort();
                    }
                }
                Effect::CancelTasks => {
                    if let Some(t) = live.task.take() {
                        t.abort();
                    }
                }
                Effect::FlushSidecar => write_record_sidecar(rec, live),
                Effect::Notice(Notice::ServerSentWholeFile) => rec.notice = Some(WHOLE_FILE_NOTICE.to_string()),
                Effect::Notice(Notice::DiskFull) => rec.notice = None,
                Effect::RenamePart => {
                    if let Err(msg) = finish_files(rec) {
                        warn!("could not finish the download: {msg}");
                        rec.state = State::Error(DlError::Permission);
                        rec.error = Some(DlErrInfo {
                            code: DlError::Permission.as_str().to_string(),
                            message: error_message(DlError::Permission, None),
                            http_status: None,
                        });
                    }
                }
                Effect::DeletePartIf(delete) => {
                    delete_files(rec, *delete, before == State::Finished);
                }
                _ => {}
            }
        }

        account_settle(rec, live, now_secs());
        let final_state = rec.state;
        if final_state == State::Gone {
            inner.records.remove(id);
            inner.live.remove(id);
        }
        drop(guard);
        if before != next || !effects.is_empty() {
            self.save();
        }
        Some((final_state, effects))
    }

    pub(super) fn update<R>(&self, id: &str, f: impl FnOnce(&mut DlRecord, &mut Live) -> R) -> Option<R> {
        let mut guard = self.inner.lock();
        let inner = &mut *guard;
        let rec = inner.records.get_mut(id)?;
        let live = inner.live.entry(id.to_string()).or_default();
        Some(f(rec, live))
    }

    pub(super) fn state_of(&self, id: &str) -> Option<State> {
        self.inner.lock().records.get(id).map(|r| r.state)
    }
}

/// Will a link download in `state` write without anyone tapping anything? Queued, resolving and downloading ones will,
/// so will one paused by a rule other than storage (it goes on when the rule clears) and one in an error the
/// auto-retry retries. One paused by you, or held for storage, goes through the resume admission before it writes, so
/// it holds no room; finished, verifying and other errors write nothing.
pub(crate) fn writes_on_its_own(state: State) -> bool {
    match state {
        State::Queued | State::Resolving | State::Downloading => true,
        State::Paused(r) => r != PauseReason::User && r != PauseReason::Storage,
        State::Error(e) => matches!(e, DlError::Network | DlError::Stalled),
        _ => false,
    }
}
