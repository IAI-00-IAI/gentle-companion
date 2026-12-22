//! Recent activity per session, kept in memory so a browser that reconnects or reopens can
//! replay what it missed instead of waiting for the next live event.
//!
//! Every recorded message gets a per-session `seq`. The UI rebuilds its feed from the log and
//! then ignores live frames whose `seq` it has already applied, so fetch and stream can overlap.

use std::collections::{HashMap, VecDeque};

use serde_json::{Value, json};

/// Messages kept per session. Consecutive text deltas are merged, so this covers many turns.
const MAX_MESSAGES: usize = 800;
/// A single merged text block is capped so one long reply cannot grow without bound.
const MAX_TEXT_BYTES: usize = 64 * 1024;

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[derive(Default)]
pub struct ActivityLog {
    seq: u64,
    messages: VecDeque<Value>,
    /// Byte offset in the transcript where this window begins: the **frontier** between what the
    /// file holds and what the store holds.
    ///
    /// It lives beside the entries, in the same value, because no entry can carry it and nothing
    /// can derive it from them: the refill knows the offset because it just read the page, and the
    /// earlier refactor returned it only to throw it away. Keeping it here also means one write of
    /// the store sets the entries and the offset together, so they cannot disagree about a refill.
    ///
    /// It is deliberately not a `seq`. `merge_delta` reassigns the `seq` of the message a delta
    /// merges into, so a cursor spelled as a `seq` moves under the reader and the page after it
    /// silently repeats or skips an entry. This offset describes a file Pi appends to and never
    /// rewrites, so an append does not move it.
    ///
    /// Where the two disagree, each side keeps its own authority: at or after the frontier the
    /// store decides, because that is what happened since this process started -- including
    /// `session.update` patches the file never sees -- and before it the file decides, because the
    /// store holds no authority over the archive. The frontier is what says where one side ends,
    /// which is exactly why it is kept rather than recomputed. `None` means no archive could be
    /// read for this session: the store is all there is, and nothing may be claimed about older
    /// history.
    archive_offset: Option<u64>,
}

impl ActivityLog {
    /// The offset where this window begins, for the route that has to decide which side answers.
    pub fn archive_offset(&self) -> Option<u64> {
        self.archive_offset
    }

    /// Record where the window begins, together with the entries it was refilled from.
    pub fn set_archive_offset(&mut self, offset: u64) {
        self.archive_offset = Some(offset);
    }

    /// The newest `seq` stamped here, which a page read from the archive reports so the client's
    /// live-frame filter keeps working: the archive's entries are older than anything this log
    /// counts, and a `seq` of 0 would make every live frame look newer than it is.
    /// **The newest entry this log holds**, for comparing a window against what the store already has.
    ///
    /// The comparison exists because a store can hold entries the transcript has not been flushed with yet:
    /// replacing it with a re-read window would delete messages that had already been shown. **Identity, not
    /// size** — «the same last entry» is the question, and counting entries answers a different one.
    pub fn newest(&self) -> Option<Value> {
        self.messages.back().cloned()
    }

    pub fn seq(&self) -> u64 {
        self.seq
    }

    /// Record a bridge message and return it stamped with its `seq`.
    pub fn record(&mut self, mut message: Value) -> Value {
        self.seq += 1;
        let seq = self.seq;
        if let Some(object) = message.as_object_mut() {
            object.insert("seq".into(), json!(seq));
            // Original time, so a replayed feed shows when things happened, not when it loaded.
            object.entry("at").or_insert_with(|| json!(now_ms()));
        }
        if !self.merge_delta(&message, seq) {
            self.messages.push_back(message.clone());
            while self.messages.len() > MAX_MESSAGES {
                self.messages.pop_front();
            }
        }
        message
    }

    /// Fold a streaming text delta into the previous delta of the same kind.
    fn merge_delta(&mut self, message: &Value, seq: u64) -> bool {
        if message.get("event").and_then(Value::as_str) != Some("assistant.delta") {
            return false;
        }
        let Some(last) = self.messages.back_mut() else { return false };
        if last.get("event").and_then(Value::as_str) != Some("assistant.delta") {
            return false;
        }
        let kind = |value: &Value| value.pointer("/payload/kind").and_then(Value::as_str).unwrap_or("text").to_string();
        if kind(last) != kind(message) {
            return false;
        }
        let delta = message.pointer("/payload/delta").and_then(Value::as_str).unwrap_or_default();
        let Some(text) = last.pointer_mut("/payload/delta") else { return false };
        let Some(current) = text.as_str() else { return false };
        if current.len() + delta.len() > MAX_TEXT_BYTES {
            return false;
        }
        *text = Value::String(format!("{current}{delta}"));
        last["seq"] = json!(seq);
        true
    }

    pub fn snapshot(&self) -> Value {
        json!({ "seq": self.seq, "messages": self.messages })
    }

    /// A bounded slice of the log, for the paginated feed.
    ///
    /// Contract (PINTO, v2): four request shapes, one response shape.
    ///
    ///   none                         the whole log, byte-identical to `snapshot()`
    ///   limit only                   the `limit` most recent entries
    ///   before=<seq>&limit           the `limit` newest entries with `seq < before`
    ///   since=<seq>&limit            the `limit` oldest entries with `seq > since`
    ///
    /// `before` and `since` are both exclusive. The route rejects them together with a
    /// 400 rather than silently preferring one, because `hasMore` cannot mean two
    /// directions at once and a client that guessed wrong would read "no more" for "no
    /// more in the other direction".
    ///
    /// `hasMore` always answers the same question: **is there more in the direction the
    /// caller was looking?** With `since`, that is newer than the last entry returned;
    /// otherwise it is older than the first.
    ///
    /// It does not promise full history. The deque keeps `MAX_MESSAGES` and drops the
    /// rest, so `hasMore: false` means "nothing more in this buffer", not "nothing more
    /// ever happened". Claiming otherwise would be the silent-lie pattern.
    ///
    /// This is still the store's own answer, and the route pairs it with the archive: a page
    /// asked for by file offset, or for a `seq` the deque no longer holds, is answered from the
    /// transcript instead and carries `next_before_offset`/`first_seq` beside these keys. The
    /// store never grows to hold the archive; it stays a cache of the tail.
    pub fn page(&self, since: Option<u64>, before: Option<u64>, limit: Option<usize>) -> Value {
        // No bounds and no limit: the caller wants the snapshot, and must get exactly it.
        if since.is_none() && before.is_none() && limit.is_none() {
            return self.snapshot();
        }

        let total = self.messages.len();
        let limit = limit.unwrap_or(total).min(total);

        // Collect the window as (start, end) over the deque, so slicing is one operation.
        let (start, end) = if let Some(since) = since {
            // Forward: everything strictly newer, oldest first, capped at `limit`.
            let start = self.messages.iter().position(|m| m["seq"].as_u64().unwrap_or(0) > since).unwrap_or(total);
            (start, (start + limit).min(total))
        } else if let Some(before) = before {
            // Backward: everything strictly older, the newest `limit` of those, in order.
            let end = self
                .messages
                .iter()
                .position(|m| m["seq"].as_u64().unwrap_or(0) >= before)
                .unwrap_or(total);
            (end.saturating_sub(limit), end)
        } else {
            // No direction: the most recent `limit`.
            (total.saturating_sub(limit), total)
        };

        let messages: Vec<Value> = self.messages.iter().skip(start).take(end - start).cloned().collect();

        let has_more = if since.is_some() {
            end < total
        } else if start > 0 {
            true
        } else {
            false
        };

        let oldest = messages.first().and_then(|m| m["seq"].as_u64()).unwrap_or(0);
        json!({
            "seq": self.seq,
            "messages": messages,
            "hasMore": has_more,
            "oldestSeq": oldest,
        })
    }

    /// Whether anything the agent or its tools produced contains `needle`. What people typed
    /// into the companion is excluded, so a prompt cannot vouch for a path or URL.
    pub fn mentions(&self, needle: &str, kind: MentionKind) -> bool {
        if needle.is_empty() {
            return false;
        }
        self.messages
            .iter()
            .filter(|message| message.get("event").and_then(Value::as_str) != Some("user.message"))
            .any(|message| contains_text(message, needle, kind))
    }
}

/// What a mentioned reference is, which decides where it may continue after the match.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum MentionKind {
    /// `http://localhost:3000`: may be followed by a path, but not by more of the host or port.
    Origin,
    /// A file path or name: may not continue into a longer name, extension or sub-path.
    Path,
}

fn contains_text(value: &Value, needle: &str, kind: MentionKind) -> bool {
    match value {
        Value::String(text) => contains_reference(text, needle, kind),
        Value::Array(items) => items.iter().any(|item| contains_text(item, needle, kind)),
        Value::Object(fields) => fields.values().any(|field| contains_text(field, needle, kind)),
        _ => false,
    }
}

fn is_name_char(character: char) -> bool {
    character.is_alphanumeric() || character == '_' || character == '-'
}

/// Whether `text` holds `needle` as a whole reference. `http://localhost:30001` is not a mention of
/// `http://localhost:3000`, and `report.html.bak` is not a mention of `report.html`.
fn contains_reference(text: &str, needle: &str, kind: MentionKind) -> bool {
    text.match_indices(needle).any(|(start, matched)| {
        let before = text[..start].chars().next_back();
        let after_start = start + matched.len();
        let mut after = text[after_start..].chars();
        let next = after.next();
        let following = after.next();
        let starts_cleanly = match (kind, before) {
            (_, None) => true,
            (MentionKind::Origin, Some(c)) => !is_name_char(c),
            (MentionKind::Path, Some(c)) => !is_name_char(c) && !matches!(c, '/' | '\\' | '.' | '~'),
        };
        let ends_cleanly = match next {
            None => true,
            Some(c) if is_name_char(c) => false,
            Some('.') => !following.is_some_and(is_name_char),
            Some(':') if kind == MentionKind::Origin => !following.is_some_and(|c| c.is_ascii_digit()),
            Some('/' | '\\') if kind == MentionKind::Path => false,
            Some(_) => true,
        };
        starts_cleanly && ends_cleanly
    })
}

#[derive(Default)]
pub struct ActivityStore {
    logs: HashMap<String, ActivityLog>,
}

impl ActivityStore {
    pub fn record(&mut self, session_id: &str, message: Value) -> Value {
        self.logs.entry(session_id.to_string()).or_default().record(message)
    }

    pub fn snapshot(&self, session_id: &str) -> Value {
        self.logs.get(session_id).map(ActivityLog::snapshot).unwrap_or_else(|| json!({ "seq": 0, "messages": [] }))
    }

    /// Paginated view. A session with no log yet answers with an empty page, not a 404:
    /// the session may exist and simply have produced nothing.
    pub fn page(&self, session_id: &str, since: Option<u64>, before: Option<u64>, limit: Option<usize>) -> Value {
        self.logs.get(session_id).map(|log| log.page(since, before, limit)).unwrap_or_else(|| {
            json!({ "seq": 0, "messages": [], "hasMore": false, "oldestSeq": 0 })
        })
    }

    /// Install transcript entries only while this session has no in-memory log yet.
    pub fn refill(&mut self, session_id: &str, messages: impl IntoIterator<Item = Value>) {
        // **`has_entries`, not `contains_key`, and this is the third site with the same shape.** The
        // guard in `main.rs` was fixed, then the one in the refill body, and the refill itself still
        // refused to write because the slot existed -- so a session that re-registered with an empty
        // slot could never be filled, whatever the callers asked. Three checks, one question, and only
        // the last one actually writes.
        //
        // The property is the same as the other two: entries already there are not overwritten; a slot
        // that exists and holds nothing is not a reason to skip.
        if self.has_entries(session_id) {
            return;
        }
        // A slot with no entries is replaced rather than kept: it carries no information, and keeping it
        // is what made it permanent.
        self.logs.remove(session_id);
        let mut log = ActivityLog::default();
        for message in messages {
            log.record(message);
        }
        self.logs.insert(session_id.to_string(), log);
    }

    /// The newest entry held for a session, if any.
    pub fn newest(&self, session_id: &str) -> Option<Value> {
        self.logs.get(session_id).and_then(ActivityLog::newest)
    }

    /// **Replace a session's window with `messages` and record where it begins, in one write.**
    ///
    /// Unlike [`refill`](Self::refill), this does not refuse when entries already exist: **that refusal is what left
    /// a session that grew with deltas without a frontier, and therefore without any way back into its archive.**
    /// The caller is responsible for having compared the window against the store first — see
    /// `window_covers_store` in `main.rs` — because this method cannot tell whether the entries it is about to
    /// discard are held only in memory.
    ///
    /// Entries are renumbered from 1, as any fresh log is. **That is safe here because paging is by byte offset in
    /// the transcript, not by `seq`**, and the offset recorded beside the entries is the one a page from here holds.
    pub fn replace_window(&mut self, session_id: &str, messages: impl IntoIterator<Item = Value>, offset: u64) {
        let mut log = ActivityLog::default();
        for message in messages {
            log.record(message);
        }
        log.set_archive_offset(offset);
        self.logs.insert(session_id.to_string(), log);
    }

    /// The newest `seq` this store has stamped for a session, `0` when it has stamped none.
    pub fn seq(&self, session_id: &str) -> u64 {
        self.logs.get(session_id).map(ActivityLog::seq).unwrap_or(0)
    }

    /// Where a session's in-memory window begins in its transcript, if an archive was read.
    pub fn archive_offset(&self, session_id: &str) -> Option<u64> {
        self.logs.get(session_id).and_then(ActivityLog::archive_offset)
    }

    /// Record the frontier of a session's window. A session with no log yet has nothing to
    /// measure the frontier against, so there is nowhere to put it and nothing to say.
    pub fn set_archive_offset(&mut self, session_id: &str, offset: u64) {
        if let Some(log) = self.logs.get_mut(session_id) {
            log.set_archive_offset(offset);
        }
    }

    pub fn has_log(&self, session_id: &str) -> bool {
        self.logs.contains_key(session_id)
    }

    /// Whether this session has at least one **entry**, not merely a slot.
    ///
    /// **The two questions are different and the store is the only place that knows it.** A session
    /// acquires a slot the moment anything touches it -- `record` inserts one before writing, and
    /// `refill` inserts one even when the transcript it read was empty -- so `has_log` is true for a
    /// session whose feed is empty. Asking `has_log` «does it have content?» answers a different
    /// question, and answering it that way left a live session's feed empty with a 27-line transcript
    /// beside it.
    ///
    /// **Two scars, one place.** `3b9d256` measured the stretch behind the store as unreachable: the
    /// archive held records the store never showed. This is the same wound from the other side -- not
    /// that part of the feed was missing, but that the whole feed came back empty, because the refill
    /// that would have filled it was skipped by a slot that existed and held nothing.
    ///
    /// `seq` is the store's own count of entries, so this is the count and not a second opinion.
    pub fn has_entries(&self, session_id: &str) -> bool {
        self.seq(session_id) > 0
    }

    pub fn remove(&mut self, session_id: &str) {
        self.logs.remove(session_id);
    }

    pub fn mentions(&self, session_id: &str, needle: &str, kind: MentionKind) -> bool {
        self.logs.get(session_id).is_some_and(|log| log.mentions(needle, kind))
    }
}

/// Convert one Pi transcript record into the existing bridge-event vocabulary consumed by
/// `ui/src/lib/activity.ts`. Metadata (including compaction and context edits) deliberately
/// does not become a feed row: the client renders user-visible messages and tool activity,
/// not agent bookkeeping or summaries that could misrepresent what was said at the time.
pub fn transcript_entries(record: &Value) -> Vec<Value> {
    let timestamp = record.get("timestamp").and_then(Value::as_str)
        .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
        .map(|value| value.timestamp_millis() as u64);
    let mut entries = Vec::new();
    match record.get("type").and_then(Value::as_str) {
        Some("message") => {
            let message = &record["message"];
            let role = message.get("role").and_then(Value::as_str).unwrap_or_default();
            let blocks = message.get("content").and_then(Value::as_array);
            match role {
                "user" => {
                    let text = blocks.into_iter().flatten().filter(|block| block["type"] == "text")
                        .filter_map(|block| block.get("text").and_then(Value::as_str))
                        .collect::<Vec<_>>().join("\n");
                    if !text.is_empty() {
                        entries.push(json!({"type":"event","event":"user.message","payload":{"title":"You","text":text}}));
                    }
                }
                "assistant" => {
                    for block in blocks.into_iter().flatten() {
                        match block.get("type").and_then(Value::as_str) {
                            Some("text") => if let Some(text) = block.get("text").and_then(Value::as_str).filter(|text| !text.is_empty()) {
                                entries.push(json!({"type":"event","event":"assistant.delta","payload":{"kind":"text","delta":text}}));
                            },
                            Some("thinking") => if let Some(text) = block.get("thinking").and_then(Value::as_str).filter(|text| !text.is_empty()) {
                                entries.push(json!({"type":"event","event":"assistant.delta","payload":{"kind":"thinking","delta":text}}));
                            },
                            Some("toolCall") => {
                                entries.push(json!({"type":"event","event":"tool.start","payload":{
                                    "toolCallId":block.get("id"),"toolName":block.get("name"),"input":block.get("arguments"),"args":block.get("arguments").map(Value::to_string).unwrap_or_default()
                                }}));
                            }
                            _ => {}
                        }
                    }
                }
                "toolResult" => {
                    let text = blocks.into_iter().flatten().filter(|block| block["type"] == "text")
                        .filter_map(|block| block.get("text").and_then(Value::as_str))
                        .collect::<Vec<_>>().join("\n");
                    entries.push(json!({"type":"event","event":"tool.end","payload":{
                        "toolCallId":message.get("toolCallId"),"toolName":message.get("toolName"),"result":text,"isError":message.get("isError").and_then(Value::as_bool).unwrap_or(false)
                    }}));
                }
                _ => {}
            }
        }
        Some("custom_message") if record.get("display").and_then(Value::as_bool) == Some(true) => {
            if let Some(text) = record.get("content").and_then(Value::as_str).filter(|text| !text.is_empty()) {
                entries.push(json!({"type":"event","event":"assistant.delta","payload":{"kind":"text","delta":text}}));
            }
        }
        _ => {}
    }
    if let Some(at) = timestamp {
        for entry in &mut entries {
            entry["at"] = json!(at);
        }
    }
    entries
}

/// Whether a bridge message belongs in the activity feed (vs. diffs, file results, …).
pub fn is_activity(message: &Value) -> bool {
    matches!(message.get("type").and_then(Value::as_str), Some("event") | Some("error"))
}

/// The feed entry for something a person sent from the companion, or `None` for commands
/// that are not conversation (diff requests, aborts, …).
pub fn user_message(command: &Value) -> Option<Value> {
    let (title, text) = match command.get("type").and_then(Value::as_str)? {
        "prompt" => ("You", command.get("text")?.as_str()?.to_string()),
        "steer" => ("You · steer", command.get("text")?.as_str()?.to_string()),
        "ask_answer" => {
            let answers = command.get("answers")?.as_object()?;
            let summary = answers
                .values()
                .map(|values| values.as_array().map(|items| items.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")).unwrap_or_default())
                .collect::<Vec<_>>()
                .join(" · ");
            ("You · answer", summary)
        }
        _ => return None,
    };
    Some(json!({ "type": "event", "event": "user.message", "payload": { "title": title, "text": text } }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deltas_merge_and_seq_advances() {
        let mut log = ActivityLog::default();
        log.record(json!({"type":"event","event":"agent.start","payload":{}}));
        log.record(json!({"type":"event","event":"assistant.delta","payload":{"kind":"text","delta":"Hel"}}));
        let last = log.record(json!({"type":"event","event":"assistant.delta","payload":{"kind":"text","delta":"lo"}}));
        assert_eq!(last["seq"], 3);
        let snapshot = log.snapshot();
        assert_eq!(snapshot["seq"], 3);
        let messages = snapshot["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[1]["payload"]["delta"], "Hello");
        assert_eq!(messages[1]["seq"], 3);
    }

    #[test]
    fn mentions_ignore_what_people_typed() {
        let mut log = ActivityLog::default();
        log.record(json!({"type":"event","event":"assistant.delta","payload":{"kind":"text","delta":"Wrote /work/report.html"}}));
        log.record(json!({"type":"event","event":"user.message","payload":{"title":"You","text":"show /work/secret.txt"}}));
        assert!(log.mentions("/work/report.html", MentionKind::Path));
        assert!(!log.mentions("/work/secret.txt", MentionKind::Path));
        assert!(!log.mentions("", MentionKind::Path));
    }

    #[test]
    fn mentions_match_whole_references_not_prefixes() {
        let said = |text: &str| {
            let mut log = ActivityLog::default();
            log.record(json!({"type":"event","event":"assistant.delta","payload":{"kind":"text","delta":text}}));
            log
        };
        let cases = [
            ("Serving http://localhost:30001", "http://localhost:3000", MentionKind::Origin, false),
            ("Serving http://localhost:3000/app", "http://localhost:3000", MentionKind::Origin, true),
            ("Open http://localhost:3000.", "http://localhost:3000", MentionKind::Origin, true),
            ("Open (http://localhost:3000)", "http://localhost:3000", MentionKind::Origin, true),
            ("Open http://localhost:3000:", "http://localhost:3000", MentionKind::Origin, true),
            ("Open http://localhost:3000", "http://localhost", MentionKind::Origin, false),
            ("Open xhttp://localhost:3000", "http://localhost:3000", MentionKind::Origin, false),
            ("Open http://localhost.evil.com:3000", "http://localhost", MentionKind::Origin, false),
            ("Wrote /work/report.html.bak", "/work/report.html", MentionKind::Path, false),
            ("Wrote /work/report.html2", "/work/report.html", MentionKind::Path, false),
            ("Wrote /work/report.html.", "/work/report.html", MentionKind::Path, true),
            ("Wrote `/work/report.html`", "/work/report.html", MentionKind::Path, true),
            ("Wrote /other/work/report.html", "/work/report.html", MentionKind::Path, false),
            ("Wrote /work/report.html/extra", "/work/report.html", MentionKind::Path, false),
            ("Wrote ./docs/a.md", "docs/a.md", MentionKind::Path, false),
            ("Wrote mydocs/a.md", "docs/a.md", MentionKind::Path, false),
            ("See [x](docs/a.md)", "docs/a.md", MentionKind::Path, true),
            ("Wrote /work/My Docs/a b.md now", "/work/My Docs/a b.md", MentionKind::Path, true),
        ];
        for (text, needle, kind, expected) in cases {
            assert_eq!(said(text).mentions(needle, kind), expected, "{needle:?} in {text:?}");
        }
    }

    #[test]
    fn log_is_bounded() {
        let mut log = ActivityLog::default();
        for _ in 0..(MAX_MESSAGES + 50) {
            log.record(json!({"type":"event","event":"agent.start","payload":{}}));
        }
        assert_eq!(log.snapshot()["messages"].as_array().unwrap().len(), MAX_MESSAGES);
    }

    #[test]
    fn transcript_records_map_only_renderable_content_to_activity_events() {
        let user = json!({
            "type":"message","timestamp":"2026-01-01T00:00:00.000Z",
            "message":{"role":"user","content":[{"type":"text","text":"hello"}]}
        });
        let entries = transcript_entries(&user);
        assert_eq!(entries, vec![json!({"type":"event","event":"user.message","payload":{"title":"You","text":"hello"},"at":1767225600000_u64})]);

        let assistant = json!({
            "type":"message","message":{"role":"assistant","content":[
                {"type":"thinking","thinking":"hmm"},
                {"type":"text","text":"answer"},
                {"type":"toolCall","id":"call-1","name":"bash","arguments":{"command":"pwd"}}
            ]}
        });
        let entries = transcript_entries(&assistant);
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0]["event"], "assistant.delta");
        assert_eq!(entries[0]["payload"]["kind"], "thinking");
        assert_eq!(entries[1]["payload"]["delta"], "answer");
        assert_eq!(entries[2]["event"], "tool.start");
        assert_eq!(entries[2]["payload"]["toolCallId"], "call-1");

        let result = json!({"type":"message","message":{"role":"toolResult","toolCallId":"call-1","toolName":"bash","content":[{"type":"text","text":"done"}]}});
        let entries = transcript_entries(&result);
        assert_eq!(entries[0]["event"], "tool.end");
        assert_eq!(entries[0]["payload"]["result"], "done");

        // The client renderer reduces the normalized user/tool/assistant events only; it has
        // no custom-record state transition. `custom` is therefore ignored, not painted, and
        // compaction/context edits never rewrite the visible history into a summary.
        for kind in ["model_change", "thinking_level_change", "session", "session_info", "compaction", "context_edit", "custom"] {
            assert!(transcript_entries(&json!({"type":kind,"id":"metadata"})).is_empty(), "{kind} is metadata, not activity");
        }
        assert!(transcript_entries(&json!({"type":"future_record","id":"unknown"})).is_empty(), "unknown record types are skipped without failing the transcript");
        assert!(transcript_entries(&json!({"type":"custom_message","display":false,"content":"hidden"})).is_empty());
        assert_eq!(transcript_entries(&json!({"type":"custom_message","display":true,"content":"visible"}))[0]["payload"]["delta"], "visible");
    }

    #[test]
    fn user_commands_become_feed_entries() {
        let prompt = user_message(&json!({"type":"prompt","text":"hi"})).unwrap();
        assert_eq!(prompt["payload"]["title"], "You");
        let answer = user_message(&json!({"type":"ask_answer","answers":{"a":["x","y"],"b":["z"]}})).unwrap();
        assert!(answer["payload"]["text"].as_str().unwrap().contains("x, y"));
        assert!(user_message(&json!({"type":"git_diff"})).is_none());
    }

    // --- pagination (contract v2, PINTO) ---------------------------------------
    //
    // Four rules, each asserted:
    //   1. no parameters        -> byte-identical to today (the one that must not break)
    //   2. limit only           -> the N most recent
    //   3. before=<seq>         -> the N immediately older, EXCLUSIVE
    //   4. since=<seq>          -> the N immediately newer, EXCLUSIVE
    // hasMore always means "there is more in the direction you asked about".

    /// Build a log with `n` distinct entries, seq 1..=n.
    fn log_with(n: usize) -> ActivityLog {
        let mut log = ActivityLog::default();
        for i in 1..=n {
            log.record(json!({"type":"event","event":format!("e{i}"),"payload":{}}));
        }
        log
    }

    fn seqs(page: &Value) -> Vec<u64> {
        page["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["seq"].as_u64().unwrap())
            .collect()
    }

    #[test]
    fn no_parameters_is_identical_to_the_old_snapshot() {
        let log = log_with(5);
        // page() with no bounds must equal snapshot() exactly, key for key.
        assert_eq!(log.page(None, None, None), log.snapshot());
    }

    #[test]
    fn limit_alone_returns_the_most_recent() {
        let log = log_with(10);
        let page = log.page(None, None, Some(3));
        assert_eq!(seqs(&page), vec![8, 9, 10], "the last three, in order");
        assert_eq!(page["hasMore"], json!(true), "there are older entries");
        assert_eq!(page["oldestSeq"], json!(8));
    }

    #[test]
    fn before_is_exclusive_and_pages_backwards() {
        let log = log_with(10);
        let page = log.page(None, Some(8), Some(3));
        assert_eq!(seqs(&page), vec![5, 6, 7], "strictly older than 8, three newest of those");
        assert_eq!(page["hasMore"], json!(true));

        // The oldest page: nothing older exists, so hasMore is false.
        let oldest = log.page(None, Some(3), Some(5));
        assert_eq!(seqs(&oldest), vec![1, 2]);
        assert_eq!(oldest["hasMore"], json!(false), "nothing below seq 1");
    }

    #[test]
    fn since_is_exclusive_and_pages_forwards() {
        let log = log_with(10);
        let page = log.page(Some(7), None, Some(3));
        assert_eq!(seqs(&page), vec![8, 9, 10]);
        assert_eq!(page["hasMore"], json!(false), "nothing newer than seq 10");

        let partial = log.page(Some(7), None, Some(2));
        assert_eq!(seqs(&partial), vec![8, 9]);
        assert_eq!(partial["hasMore"], json!(true), "seq 10 is still newer");
    }

    #[test]
    fn paginated_request_never_returns_the_whole_snapshot() {
        // The guard PINTO asked for: if a bounded request returns everything, this fails.
        let log = log_with(200);
        let page = log.page(None, None, Some(10));
        assert_eq!(seqs(&page).len(), 10, "a limit of 10 must not return 200 entries");
        assert!(seqs(&page).len() < log.snapshot()["messages"].as_array().unwrap().len());
    }

    #[test]
    fn an_empty_log_pages_to_an_empty_page() {
        let log = ActivityLog::default();
        let page = log.page(None, None, Some(10));
        assert_eq!(seqs(&page).len(), 0);
        assert_eq!(page["hasMore"], json!(false));
    }

    #[test]
    fn limit_zero_returns_nothing_but_does_not_panic() {
        let log = log_with(5);
        let page = log.page(None, None, Some(0));
        assert_eq!(seqs(&page).len(), 0);
    }

    #[test]
    fn rejecting_both_directions_is_the_route_s_decision_not_the_log_s() {
        // page() itself accepts both and lets `since` win, because it is a pure function.
        // The 400 lives in the route (ActivityQuery::bounds). This test pins the reason:
        // the two are mutually exclusive by contract, so nothing downstream should rely
        // on page() resolving the conflict on its own.
        let log = log_with(10);
        let page = log.page(Some(2), Some(8), Some(3));
        assert_eq!(seqs(&page), vec![3, 4, 5], "since wins inside page(); the route must refuse first");
    }

    #[test]
    fn a_command_notice_vouches_for_an_origin_but_typed_text_does_not() {
        let mut log = ActivityLog::default();
        log.record(json!({"type":"event","event":"command.notice","payload":{
            "text":"Design canvas: http://127.0.0.1:44983/tok/d/gentle-graph/","level":"info"
        }}));
        assert!(log.mentions("http://127.0.0.1:44983", MentionKind::Origin));

        let mut typed = ActivityLog::default();
        typed.record(json!({"type":"event","event":"user.message","payload":{"title":"You","text":"open http://127.0.0.1:5000/"}}));
        assert!(!typed.mentions("http://127.0.0.1:5000", MentionKind::Origin));
    }

}
