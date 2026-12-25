<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import PageHero from '#lib/PageHero.svelte';
  import Icon from '#lib/Icon.svelte';
  import { companion } from '#lib/companion.svelte.ts';
  import { relativeTime } from '#lib/format.ts';
  import {
    VOICE_MAX_SECONDS,
    VOICE_STATUS_PATH,
    VOICE_TRANSCRIBE_PATH,
    VOICE_TRANSCRIBE_TIMEOUT_MS,
    formatVoiceTime,
    insertTranscript,
    voiceErrorState,
    voiceInstalled as voiceStatusInstalled,
    voiceMicFailure,
    voiceTakeRefusal,
    voiceTranscriptFrom,
    type VoiceFailure,
    type VoiceState
  } from '#lib/voice-input.ts';
  import { startVoiceCapture, type VoiceCapture } from '#lib/voice-capture.ts';
  import { toasts } from '#lib/toast.svelte.ts';
  import { t, langStore } from '#lib/i18n.svelte.ts';
  import {
    ROOMS_OPERATOR_KEY,
    ROOMS_PAGE_SIZE,
    ROOMS_PANEL_KEY,
    parsePanelOpen,
    cursorsKey,
    entryAuthor,
    entryKindKey,
    entryReferenceLabel,
    entrySummary,
    entryVia,
    hasOlderEntries,
    intercomContext,
    mergeEntries,
    moveCursor,
    newDecisions,
    olderWindow,
    parseCursors,
    pickOperator,
    roomEntriesFrom,
    roomEntriesPath,
    roomsErrorState,
    roomTitle,
    roomUnread,
    seedCursors,
    supersededIds,
    tailWindow,
    emptyDraft,
    loadedDecisions,
    roomDraftBody,
    roomAclBody,
    roomAclFrom,
    roomAclPath,
    ROOM_LINK_LEVELS,
    parseLinkTopics,
    roomLinkBody,
    roomLinksFrom,
    roomLinksPath,
    ROOM_MAX_ATTACHMENTS,
    ROOM_ATTACHMENT_MAX_BYTES,
    utf8Bytes,
    type RoomAttachment,
    type RoomOutgoingLink,
    roomsFederatedListPath,
    roomsPageFrom,
    roomPostOutcome,
    roomOutboxPath,
    roomFlushPath,
    roomOutboxFrom,
    roomFlushFrom,
    gatewayLabel,
    federatedKey,
    federatedRoom,
    mergeFederatedGroups,
    parseRememberedFederated,
    serializeRememberedFederated,
    type FederatedGroup,
    type FederatedRoom,
    type RoomOutboxEntry,
    abbreviateParticipant,
    participantDisplay,
    participantOptions,
    participantSource,
    aclResolvedDisplay,
    type ParticipantContext,
    roomEntryPostPath,
    roomJoinAnswer,
    roomJoinPath,
    roomLeavePath,
    validRoomName,
    ROOM_LEVELS,
    isRoomLevel,
    levelLabelKey,
    operatorLevel,
    canAdministerAcl,
    type RoomAclEntry,
    type RoomDraft,
    type RoomEntryKind,
    type RoomLevel,
    type RoomLink,
    type RoomLinkLevel,
    type RoomEntry,
    type RoomInfo,
    type RoomsErrorState
  } from '#lib/rooms.ts';

  // The context is the source; the daemon only signals changes (`intercom.update`).
  const context = $derived(intercomContext({
    available: companion.intercomAvailable,
    operators: companion.intercomOperators,
    defaultOperator: companion.intercomOperator
  }));
  /** What the operator picker says; a stored name survives while it is still configured. */
  let operatorChoice = $state('');
  const activeOperator = $derived(pickOperator(operatorChoice, context));

  let rooms = $state<RoomInfo[]>([]);
  /** The federated room groups per configured gateway (`rooms.federated`). */
  let federatedGroups = $state<FederatedGroup[]>([]);
  /** The federated rooms this console has seen per gateway; kept while the gateway is offline. */
  let rememberedFederated = $state<Record<string, FederatedRoom[]>>({});
  /** Which operator the remembered map belongs to (plain bookkeeping, not a render input). */
  let rememberedFor = '';
  const visibleRoomCount = $derived(rooms.length + federatedGroups.reduce((total, group) => total + group.rooms.length, 0));
  let roomsLoading = $state(false);
  let roomsError = $state<RoomsErrorState | null>(null);
  let roomsLoaded = $state(false);

  let selected = $state('');
  /** The gateway host when the open room is federated ('' for a local room). */
  let selectedHost = $state('');
  let entriesCached = $state(false);
  let entries = $state<RoomEntry[]>([]);
  let entriesLoading = $state(false);
  let entriesError = $state<RoomsErrorState | null>(null);
  let entriesLoaded = $state(false);
  let hasOlder = $state(false);
  let highlightSeq = $state(0);

  let cursors = $state<Record<string, number>>({});
  /** Which operator the loaded cursors belong to (plain: it is bookkeeping, not a render input). */
  let cursorOperator = '';
  /** Entry ids already seen in the open room; a decision outside this set is news. */
  const knownIds = new Set<string>();

  let entriesEl = $state<HTMLDivElement | null>(null);
  let highlightTimer: ReturnType<typeof setTimeout> | undefined;
  /** Following the newest entry unless the reader scrolled up; `unseen` counts what arrived
   *  meanwhile so the floating «Jump to the latest» can say there is something new (like the
   *  session feed). */
  let follow = $state(true);
  let unseen = $state(0);
  /** The last entry id the feed has already accounted for (new id at the end = new content). */
  let lastSeenEntryId = '';

  /** The rooms panel folds from its own title so it costs no room when folded; remembered. */
  let panelOpen = $state(true);
  function readPanelOpen(): boolean {
    try { return parsePanelOpen(localStorage.getItem(ROOMS_PANEL_KEY)); } catch { return true; }
  }
  function togglePanel() {
    panelOpen = !panelOpen;
    try { localStorage.setItem(ROOMS_PANEL_KEY, panelOpen ? 'open' : 'closed'); } catch { /* preference only */ }
  }

  // F2: the composer, the new-room dialog and leaving the room.
  let draft = $state<RoomDraft>(emptyDraft());
  let draftErrors = $state<string[]>([]);
  let postError = $state<RoomsErrorState | null>(null);
  /** A federated write that waited for an offline gateway (202 queued). */
  let postQueued = $state<{ room: string; host: string; requestId: string; message: string } | null>(null);
  let posting = $state(false);
  let composerText = $state<HTMLTextAreaElement | null>(null);
  /** Text files attached to the draft (local rooms only; content inline, ≤ 64 KB each). */
  let roomFileInput = $state<HTMLInputElement | null>(null);
  let attachmentErrorKey = $state('');

  // Voice dictation in the room composer: same flow as the session composer (mic only while
  // /api/voice/status says installed; transcript inserted into the draft, never sent alone).
  let voiceReady = $state(false);
  let voiceState = $state<VoiceState>('idle');
  let voiceSeconds = $state(0);
  let voiceError = $state<VoiceFailure | null>(null);
  let voiceCapture: VoiceCapture | null = null;
  let voiceTicker: ReturnType<typeof setInterval> | undefined;
  let voiceStartedAt = 0;
  const voiceAriaKey = $derived(
    voiceState === 'recording' ? 'voice.stop'
      : voiceState === 'requesting' ? 'voice.requesting'
        : voiceState === 'transcribing' ? 'voice.transcribing'
          : 'voice.action'
  );

  let newRoomDialog = $state<HTMLDialogElement | null>(null);
  let newRoomInput = $state<HTMLInputElement | null>(null);
  let newRoomName = $state('');
  let newRoomErrorKey = $state('');
  let joinError = $state<RoomsErrorState | null>(null);
  let joining = $state(false);

  let leaveConfirm = $state(false);
  let leaving = $state(false);
  let leaveError = $state<RoomsErrorState | null>(null);

  // F3: the room ACL dialog (participants, grant, revoke).
  let aclDialog = $state<HTMLDialogElement | null>(null);
  let aclLoading = $state(false);
  let aclLoaded = $state(false);
  let aclEntries = $state<RoomAclEntry[]>([]);
  let aclError = $state<RoomsErrorState | null>(null);
  let aclActionError = $state<RoomsErrorState | null>(null);
  let aclSaving = $state(false);
  let aclParticipant = $state('');
  let aclLevel = $state<RoomLevel>('comment');
  let aclFormErrors = $state<string[]>([]);
  /** The non-blocking sentence a grant returns for a participant that matches nothing. */
  let aclWarning = $state('');
  const aclLevelOfOperator = $derived(operatorLevel(aclEntries, activeOperator));
  // A federated room lists the operator as `<operator>@fed:<this daemon's fingerprint>`, which
  // the console cannot compute to compare (and another machine's same-named operator must not
  // count); the form is offered and the broker's 403 is drawn verbatim. Local rooms keep the
  // exact-name gate.
  const aclEditable = $derived(selectedHost ? true : canAdministerAcl(aclLevelOfOperator));
  /** The participant universe the picker offers: configured operators and known sessions. */
  const participantContext = $derived<ParticipantContext>({
    operators: context.operators,
    sessions: companion.sessions.map((session) => ({ id: session.id, name: session.name?.trim() || session.shortTitle || '' }))
  });
  const aclOptions = $derived(participantOptions(participantContext));
  /** The picked known option ('' when none) and whether the manual entry is open. */
  let aclPick = $state('');
  let aclManual = $state(false);

  // F4: local room-to-room links dialog (source room -> this room, level and optional filter).
  const LINK_KINDS: RoomEntryKind[] = ['message', 'proposal', 'decision'];
  let linksDialog = $state<HTMLDialogElement | null>(null);
  let linksLoading = $state(false);
  let linksLoaded = $state(false);
  let linksEntries = $state<RoomLink[]>([]);
  /** Links whose SOURCE is the open room (`outgoing` from the daemon; local rooms only). */
  let linksOutgoing = $state<RoomOutgoingLink[]>([]);
  let linksError = $state<RoomsErrorState | null>(null);
  let linksActionError = $state<RoomsErrorState | null>(null);
  let linksSaving = $state(false);
  let linkFrom = $state('');
  let linkLevel = $state<RoomLinkLevel>('comment');
  let linkKinds = $state<RoomEntryKind[]>([]);
  let linkTopics = $state('');
  let linksFormErrors = $state<string[]>([]);
  const linkSourceRooms = $derived(rooms.filter((item) => item.room !== selected));

  const selectedInfo = $derived(selectedHost ? null : (rooms.find((item) => item.room === selected) ?? null));

  // Federated outbox: writes queued for an offline gateway.
  let outboxDialog = $state<HTMLDialogElement | null>(null);
  let outboxLoading = $state(false);
  let outboxLoaded = $state(false);
  let outboxItems = $state<RoomOutboxEntry[]>([]);
  let outboxError = $state<RoomsErrorState | null>(null);
  let outboxFlushing = $state(false);
  let outboxResult = $state<{ sent: number; kept: number; refused: number } | null>(null);

  function selectionExists(list: RoomInfo[], groups: FederatedGroup[], room: string, host: string): boolean {
    if (!host) return list.some((item) => item.room === room);
    // Offline groups keep their remembered rooms: the open federated room must survive its
    // gateway going down so the cached copy can still be read.
    return groups.some((group) => group.host === host && group.rooms.some((item) => item.room === room));
  }

  function firstSelection(list: RoomInfo[], groups: FederatedGroup[]): { room: string; host: string } {
    if (list.length) return { room: list[0].room, host: '' };
    for (const group of groups) {
      const online = group.ok;
      if (group.rooms.length && online) return { room: group.rooms[0].room, host: group.rooms[0].host };
    }
    for (const group of groups) {
      if (group.rooms.length) return { room: group.rooms[0].room, host: group.rooms[0].host };
    }
    return { room: '', host: '' };
  }

  function loadRememberedFederated(operator: string): Record<string, FederatedRoom[]> {
    try {
      return parseRememberedFederated(localStorage.getItem(federatedKey(operator)));
    } catch {
      return {};
    }
  }

  function saveRememberedFederated(operator: string, remembered: Record<string, FederatedRoom[]>): void {
    try {
      localStorage.setItem(federatedKey(operator), serializeRememberedFederated(remembered));
    } catch { /* preference only */ }
  }

  /** Merge a list answer with the remembered rooms and persist what the next offline read needs. */
  function applyFederatedGroups(groups: FederatedGroup[], operator: string): FederatedGroup[] {
    const merged = mergeFederatedGroups(groups, rememberedFederated);
    rememberedFederated = merged.remembered;
    saveRememberedFederated(operator, merged.remembered);
    return merged.groups;
  }
  const seqById = $derived(new Map(entries.map((entry) => [entry.id, entry.seq])));
  const superseded = $derived(supersededIds(entries));

  function readStoredOperator(): string {
    try { return localStorage.getItem(ROOMS_OPERATOR_KEY) ?? ''; } catch { return ''; }
  }
  function storeOperator(name: string) {
    try { localStorage.setItem(ROOMS_OPERATOR_KEY, name); } catch { /* preference only */ }
  }
  function loadCursors(operator: string): Record<string, number> {
    cursorOperator = operator;
    try { return parseCursors(localStorage.getItem(cursorsKey(operator))); } catch { return {}; }
  }
  function saveCursors(next: Record<string, number>) {
    cursors = next;
    if (!cursorOperator) return;
    try { localStorage.setItem(cursorsKey(cursorOperator), JSON.stringify(next)); } catch { /* preference only */ }
  }
  function markRead(room: string, seq: number) {
    const next = moveCursor(cursors, room, seq);
    if (next !== cursors) saveCursors(next);
  }

  function toastDecision(room: string, entry: RoomEntry) {
    toasts.show(t('rooms.toast.decision', { room: roomTitle(room), text: entrySummary(entry) }), 'success');
  }

  function clearRoom() {
    entries = [];
    entriesLoaded = false;
    entriesError = null;
    hasOlder = false;
    entriesCached = false;
    follow = true;
    unseen = 0;
    lastSeenEntryId = '';
    postQueued = null;
    knownIds.clear();
    // A reply, basis or supersession naming an entry of the previous room is not a draft here.
    draft = emptyDraft(draft.kind);
    draftErrors = [];
    attachmentErrorKey = '';
    postError = null;
    leaveConfirm = false;
    leaveError = null;
  }

  async function loadTail(room: string, operator: string, host = '') {
    entriesLoading = true;
    entriesError = null;
    try {
      // A federated room carries no local lastSeq unless the gateway listed one: start from 0.
      const lastSeq = host
        ? (federatedRoom(federatedGroups, room, host)?.lastSeq ?? 0)
        : (rooms.find((item) => item.room === room)?.lastSeq ?? 0);
      const window = tailWindow(lastSeq, ROOMS_PAGE_SIZE);
      const answer = await companion.request<unknown>(roomEntriesPath(room, { ...window, operator, host }));
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      const page = roomEntriesFrom(answer);
      entries = page.entries;
      entriesCached = page.cached;
      hasOlder = hasOlderEntries(entries);
      entriesLoaded = true;
      knownIds.clear();
      for (const entry of entries) knownIds.add(entry.id);
      if (!host) markRead(room, Math.max(page.nextSeq, entries.at(-1)?.seq ?? 0));
    } catch (error) {
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      entriesError = roomsErrorState(error);
      entriesLoaded = true;
    } finally {
      entriesLoading = false;
    }
  }

  async function loadOlder() {
    const room = selected;
    const host = selectedHost;
    const operator = activeOperator;
    if (!room || !operator || !entries.length) return;
    entriesLoading = true;
    entriesError = null;
    try {
      const window = olderWindow(entries[0].seq, ROOMS_PAGE_SIZE);
      const answer = await companion.request<unknown>(roomEntriesPath(room, { ...window, operator, host }));
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      const page = roomEntriesFrom(answer);
      const before = entries[0].seq;
      entries = mergeEntries(page.entries, entries);
      hasOlder = hasOlderEntries(entries) && entries[0].seq < before;
      for (const entry of page.entries) knownIds.add(entry.id);
    } catch (error) {
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      entriesError = roomsErrorState(error);
    } finally {
      entriesLoading = false;
    }
  }

  async function loadRooms(operator: string) {
    if (!operator || !companion.intercomAvailable) return;
    roomsLoading = true;
    roomsError = null;
    try {
      const answer = await companion.request<unknown>(roomsFederatedListPath(operator));
      if (operator !== activeOperator) return;
      const page = roomsPageFrom(answer);
      rooms = page.rooms;
      if (rememberedFor !== operator) {
        rememberedFor = operator;
        rememberedFederated = loadRememberedFederated(operator);
      }
      federatedGroups = applyFederatedGroups(page.federated, operator);
      roomsLoaded = true;
      const loaded = loadCursors(operator);
      const seeded = seedCursors(loaded, rooms);
      if (JSON.stringify(seeded) !== JSON.stringify(loaded)) saveCursors(seeded);
      if (!selectionExists(rooms, federatedGroups, selected, selectedHost)) {
        const pick = firstSelection(rooms, federatedGroups);
        selected = pick.room;
        selectedHost = pick.host;
        clearRoom();
        if (selected) void loadTail(selected, operator, selectedHost);
      }
    } catch (error) {
      if (operator !== activeOperator) return;
      rooms = [];
      federatedGroups = [];
      roomsError = roomsErrorState(error);
      roomsLoaded = true;
    } finally {
      roomsLoading = false;
    }
  }

  function selectRoom(room: string, host = '') {
    if (room === selected && host === selectedHost && entriesLoaded) return;
    selected = room;
    selectedHost = host;
    clearRoom();
    void loadTail(room, activeOperator, host);
  }

  function changeOperator(name: string) {
    operatorChoice = name;
    storeOperator(name);
    selected = '';
    selectedHost = '';
    rooms = [];
    federatedGroups = [];
    rememberedFederated = {};
    rememberedFor = '';
    roomsLoaded = false;
    clearRoom();
  }

  /**
   * `rooms.update` is a signal with no content: the daemon never broadcasts entries (that would
   * cross ACLs), so the page re-reads the list and appends what is new in the open room. A
   * federated room has no local lastSeq to compare, so its tail is re-read on every signal.
   */
  async function onRoomsSignal() {
    const operator = activeOperator;
    if (!operator || !companion.intercomAvailable) return;
    let page: { rooms: RoomInfo[]; federated: FederatedGroup[] };
    try {
      page = roomsPageFrom(await companion.request<unknown>(roomsFederatedListPath(operator)));
    } catch {
      return;
    }
    if (operator !== activeOperator) return;
    rooms = page.rooms;
    federatedGroups = applyFederatedGroups(page.federated, operator);
    if (!selectionExists(rooms, federatedGroups, selected, selectedHost)) {
      const pick = firstSelection(rooms, federatedGroups);
      selected = pick.room;
      selectedHost = pick.host;
      clearRoom();
      if (selected) void loadTail(selected, operator, selectedHost);
      return;
    }
    const room = selected;
    const host = selectedHost;
    const since = entries.at(-1)?.seq ?? 0;
    if (!host) {
      const info = rooms.find((item) => item.room === room);
      if (!info || info.lastSeq <= since) return;
    }
    try {
      const answer = await companion.request<unknown>(roomEntriesPath(room, { since, limit: 200, operator, host }));
      if (operator !== activeOperator || room !== selected || host !== selectedHost) return;
      const entriesPage = roomEntriesFrom(answer);
      const fresh = newDecisions(knownIds, entriesPage.entries);
      entries = mergeEntries(entries, entriesPage.entries);
      for (const entry of entriesPage.entries) knownIds.add(entry.id);
      if (!host) markRead(room, Math.max(entriesPage.nextSeq, entries.at(-1)?.seq ?? 0));
      for (const decision of fresh) toastDecision(room, decision);
    } catch {
      /* the signal is best effort; the next one or a manual refresh retries */
    }
  }

  function jumpTo(id: string) {
    const seq = seqById.get(id);
    if (seq === undefined) return;
    const element = document.getElementById('entry-' + seq);
    element?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    highlightSeq = seq;
    clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => (highlightSeq = 0), 1600);
  }

  /** Scroll the feed to its newest entry without touching the page. */
  function pin() {
    const element = entriesEl;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
  }

  function jumpToLatest() {
    follow = true;
    unseen = 0;
    void tick().then(pin);
  }

  function onEntriesScroll() {
    const element = entriesEl;
    if (!element) return;
    follow = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    if (follow) unseen = 0;
  }

  function toggleBasis(id: string, checked: boolean) {
    const rest = draft.basis.filter((item) => item !== id);
    draft.basis = checked ? [...rest, id] : rest;
  }

  function startReply(entry: RoomEntry) {
    draft.replyTo = entry.id;
    composerText?.focus();
    composerText?.scrollIntoView({ block: 'nearest' });
  }

  /**
   * Publish the draft: `POST /api/rooms/{room}/entries` with the body the daemon's kind table
   * accepts. The 201 carries the appended entry, so it goes straight into the log (no waiting
   * for the signal); the daemon's refusal is drawn verbatim. A posted decision is recorded in
   * the room log and announced with a toast — no confirmation dialog, the ACL is the authority.
   */
  async function submitEntry() {
    if (posting || !selected || !activeOperator) return;
    const ids = new Set(entries.map((entry) => entry.id));
    const decisionIds = new Set(loadedDecisions(entries).map((entry) => entry.id));
    const result = roomDraftBody(draft, { entryIds: ids, decisionIds, federated: Boolean(selectedHost) });
    if (!result.ok) {
      draftErrors = result.errors;
      return;
    }
    draftErrors = [];
    postError = null;
    postQueued = null;
    posting = true;
    const room = selected;
    const host = selectedHost;
    const operator = activeOperator;
    try {
      const answer = await companion.request<unknown>(roomEntryPostPath(room, operator, host), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(result.body)
      });
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      const outcome = roomPostOutcome(answer);
      if (outcome.kind === 'queued') {
        // 202: the gateway is offline and the write waits in the local outbox; it is not in the
        // room yet, so it is not inserted in the log.
        postQueued = { room: outcome.room || room, host: outcome.host || host, requestId: outcome.requestId, message: outcome.message };
        draft = emptyDraft(result.body.kind);
        return;
      }
      const entry = outcome.entry;
      if (entry) {
        entries = mergeEntries(entries, [entry]);
        knownIds.add(entry.id);
        if (!host) {
          markRead(room, Math.max(outcome.seq, entries.at(-1)?.seq ?? 0));
          rooms = rooms.map((item) => (item.room === room ? { ...item, lastSeq: Math.max(item.lastSeq, outcome.seq, entry.seq) } : item));
        }
        if (entry.kind === 'decision') toasts.show(t('rooms.composer.success.decision', { room: roomTitle(room) }), 'success');
      } else {
        void loadTail(room, operator, host);
      }
      draft = emptyDraft(result.body.kind);
      jumpToLatest();
    } catch (error) {
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      postError = roomsErrorState(error);
    } finally {
      posting = false;
    }
  }

  function openNewRoom() {
    newRoomName = '';
    newRoomErrorKey = '';
    joinError = null;
    newRoomDialog?.showModal();
    queueMicrotask(() => newRoomInput?.focus());
  }

  /** Join (first join creates the room with the active operator as admin). */
  async function submitNewRoom() {
    if (joining || !activeOperator) return;
    const name = newRoomName.trim().replace(/^#+/, '');
    if (!validRoomName(name)) {
      newRoomErrorKey = 'rooms.new.error.name';
      return;
    }
    newRoomErrorKey = '';
    joinError = null;
    joining = true;
    const operator = activeOperator;
    try {
      const answer = roomJoinAnswer(await companion.request<unknown>(roomJoinPath(name, operator), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({})
      }));
      if (operator !== activeOperator) return;
      newRoomDialog?.close();
      const joined = answer.room || name;
      selected = joined;
      selectedHost = '';
      clearRoom();
      await loadRooms(operator);
      if (selected !== joined) {
        selected = joined;
        selectedHost = '';
        clearRoom();
      }
      void loadTail(joined, operator);
    } catch (error) {
      if (operator !== activeOperator) return;
      joinError = roomsErrorState(error);
    } finally {
      joining = false;
    }
  }

  async function leaveRoom() {
    if (leaving || !selected || !activeOperator) return;
    leaving = true;
    leaveError = null;
    const room = selected;
    const host = selectedHost;
    const operator = activeOperator;
    try {
      await companion.request(roomLeavePath(room, operator, host), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({})
      });
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      leaveConfirm = false;
      await loadRooms(operator);
    } catch (error) {
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      leaveConfirm = false;
      leaveError = roomsErrorState(error);
    } finally {
      leaving = false;
    }
  }

  async function loadAcl() {
    if (!selected || !activeOperator) return;
    const room = selected;
    const host = selectedHost;
    const operator = activeOperator;
    aclLoading = true;
    aclError = null;
    aclActionError = null;
    aclWarning = '';
    try {
      const answer = roomAclFrom(await companion.request<unknown>(roomAclPath(room, operator, host)));
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      aclEntries = answer.acl;
      aclLoaded = true;
    } catch (error) {
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      aclError = roomsErrorState(error);
      aclEntries = [];
    } finally {
      aclLoading = false;
    }
  }

  function openAcl() {
    aclEntries = [];
    aclLoaded = false;
    aclError = null;
    aclActionError = null;
    aclWarning = '';
    aclFormErrors = [];
    aclParticipant = '';
    aclPick = '';
    aclManual = false;
    aclLevel = 'comment';
    aclDialog?.showModal();
    void loadAcl();
  }

  /** Grant, re-level or revoke: `PUT /api/rooms/{room}/acl`; the answer carries the new list. */
  async function putAcl(action: 'grant' | 'revoke', participant: string, level?: RoomLevel) {
    if (aclSaving || !selected || !activeOperator) return;
    const built = roomAclBody(action, participant, level);
    if (!built.ok) {
      aclFormErrors = built.errors;
      return;
    }
    aclFormErrors = [];
    aclActionError = null;
    aclWarning = '';
    aclSaving = true;
    const room = selected;
    const host = selectedHost;
    const operator = activeOperator;
    try {
      const answer = roomAclFrom(await companion.request<unknown>(roomAclPath(room, operator, host), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(built.body)
      }));
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      aclEntries = answer.acl;
      aclLoaded = true;
      // The daemon's non-blocking sentence for a grant that matches nothing: kept beside the
      // list as a notice, never as an error — the grant did succeed.
      aclWarning = action === 'grant' ? answer.warning : '';
      if (action === 'grant' && built.body.participant === aclParticipant.trim()) aclParticipant = '';
      toasts.show(t('rooms.acl.saved'), 'success');
    } catch (error) {
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      aclActionError = roomsErrorState(error);
    } finally {
      aclSaving = false;
    }
  }

  function submitAclGrant() {
    void putAcl('grant', aclParticipant, aclLevel);
  }

  function pickAclParticipant(value: string) {
    aclPick = value;
    aclManual = false;
    aclParticipant = value;
    aclFormErrors = [];
  }

  function switchAclManual() {
    aclManual = true;
    aclPick = '';
    aclParticipant = '';
    aclFormErrors = [];
  }

  function changeAclLevel(participant: string, level: string) {
    if (isRoomLevel(level)) void putAcl('grant', participant, level);
  }

  function revokeAcl(participant: string) {
    void putAcl('revoke', participant);
  }

  async function loadLinks() {
    if (!selected || !activeOperator) return;
    const room = selected;
    const host = selectedHost;
    const operator = activeOperator;
    linksLoading = true;
    linksError = null;
    linksActionError = null;
    try {
      const answer = roomLinksFrom(await companion.request<unknown>(roomLinksPath(room, operator, host)));
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      linksEntries = answer.links;
      linksOutgoing = answer.outgoing;
      linksLoaded = true;
    } catch (error) {
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      linksError = roomsErrorState(error);
      linksEntries = [];
      linksOutgoing = [];
    } finally {
      linksLoading = false;
    }
  }

  function openLinks() {
    linksEntries = [];
    linksOutgoing = [];
    linksLoaded = false;
    linksError = null;
    linksActionError = null;
    linksFormErrors = [];
    linkFrom = '';
    linkLevel = 'comment';
    linkKinds = [];
    linkTopics = '';
    linksDialog?.showModal();
    void loadLinks();
  }

  /**
   * Link or unlink a source room: `PUT /api/rooms/{room}/links`. Who may change the links is
   * decided by the intercom broker — the form is offered and its refusal is drawn verbatim.
   */
  async function putLink(action: 'link' | 'unlink', from: string, level?: RoomLinkLevel, kinds?: RoomEntryKind[], topics?: string[]) {
    if (linksSaving || !selected || !activeOperator) return;
    const built = roomLinkBody(action, from, level, { kinds, topics });
    if (!built.ok) {
      linksFormErrors = built.errors;
      return;
    }
    linksFormErrors = [];
    linksActionError = null;
    linksSaving = true;
    const room = selected;
    const host = selectedHost;
    const operator = activeOperator;
    try {
      const answer = roomLinksFrom(await companion.request<unknown>(roomLinksPath(room, operator, host), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(built.body)
      }));
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      linksEntries = answer.links;
      linksOutgoing = answer.outgoing;
      linksLoaded = true;
      if (action === 'link') {
        linkFrom = '';
        linkKinds = [];
        linkTopics = '';
      }
      toasts.show(t('rooms.links.saved'), 'success');
    } catch (error) {
      if (room !== selected || host !== selectedHost || operator !== activeOperator) return;
      linksActionError = roomsErrorState(error);
    } finally {
      linksSaving = false;
    }
  }

  function submitLink() {
    void putLink('link', linkFrom, linkLevel, linkKinds, parseLinkTopics(linkTopics));
  }

  function removeLink(from: string) {
    void putLink('unlink', from);
  }

  function toggleLinkKind(kind: RoomEntryKind, checked: boolean) {
    linkKinds = checked ? [...new Set([...linkKinds, kind])] : linkKinds.filter((item) => item !== kind);
  }

  /**
   * Remove an outgoing link: the link lives on the destination room, so the unlink is a PUT to
   * `/api/rooms/{destination}/links` with `from` = the open room, then the list is re-read.
   */
  async function removeOutgoingLink(destination: string) {
    if (linksSaving || !selected || !activeOperator) return;
    const room = selected;
    const operator = activeOperator;
    linksActionError = null;
    linksSaving = true;
    try {
      const built = roomLinkBody('unlink', room);
      if (!built.ok) {
        linksFormErrors = built.errors;
        return;
      }
      const answer = roomLinksFrom(await companion.request<unknown>(roomLinksPath(destination, operator), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(built.body)
      }));
      if (room !== selected || operator !== activeOperator) return;
      // The destination's own list is the answer; the outgoing list of this room is re-read
      // because it lives in the other room's document.
      linksOutgoing = linksOutgoing.filter((link) => link.room !== destination);
      linksLoaded = true;
      void answer;
      await loadLinks();
      toasts.show(t('rooms.links.saved'), 'success');
    } catch (error) {
      if (room !== selected || operator !== activeOperator) return;
      linksActionError = roomsErrorState(error);
    } finally {
      linksSaving = false;
    }
  }

  // ---- Composer: attachments (text files, local rooms only) ----

  async function sha256Hex(text: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  async function attachRoomFiles(list: FileList | File[] | null | undefined) {
    if (!list) return;
    attachmentErrorKey = '';
    for (const file of Array.from(list)) {
      if (draft.attachments.length >= ROOM_MAX_ATTACHMENTS) {
        attachmentErrorKey = 'rooms.composer.error.attachments_max';
        break;
      }
      if (file.size > ROOM_ATTACHMENT_MAX_BYTES) {
        attachmentErrorKey = 'rooms.composer.error.attachment_too_large';
        continue;
      }
      let content: string;
      try {
        content = await file.text();
      } catch {
        attachmentErrorKey = 'rooms.composer.error.attachment_not_text';
        continue;
      }
      if (content.includes('\u0000') || utf8Bytes(content) > ROOM_ATTACHMENT_MAX_BYTES) {
        attachmentErrorKey = 'rooms.composer.error.attachment_not_text';
        continue;
      }
      if (draft.attachments.reduce((total, item) => total + utf8Bytes(item.content), 0) + utf8Bytes(content) > 200 * 1024) {
        attachmentErrorKey = 'rooms.composer.error.attachments_total';
        break;
      }
      const attachment: RoomAttachment = { type: 'file', name: file.name.slice(0, 200), content };
      try { attachment.sha256 = await sha256Hex(content); } catch { /* hash is optional */ }
      draft.attachments = [...draft.attachments, attachment];
    }
    if (roomFileInput) roomFileInput.value = '';
  }

  function removeRoomAttachment(index: number) {
    draft.attachments = draft.attachments.filter((_, position) => position !== index);
    attachmentErrorKey = '';
  }

  // ---- Composer: voice dictation (same contract as the session composer) ----

  async function refreshVoiceStatus() {
    try {
      voiceReady = voiceStatusInstalled(await companion.request<unknown>(VOICE_STATUS_PATH));
    } catch {
      voiceReady = false;
    }
  }

  function stopVoiceTicker() {
    if (voiceTicker !== undefined) clearInterval(voiceTicker);
    voiceTicker = undefined;
  }

  async function toggleVoice() {
    if (voiceState === 'recording') {
      stopVoice(false);
      return;
    }
    if (voiceState === 'requesting' || voiceState === 'transcribing') return;
    voiceError = null;
    voiceState = 'requesting';
    try {
      voiceCapture = await startVoiceCapture();
      voiceState = 'recording';
      voiceStartedAt = Date.now();
      voiceSeconds = 0;
      stopVoiceTicker();
      voiceTicker = setInterval(() => {
        voiceSeconds = (Date.now() - voiceStartedAt) / 1000;
        if (voiceSeconds >= VOICE_MAX_SECONDS) stopVoice(false);
      }, 250);
    } catch (error) {
      voiceState = 'error';
      voiceError = voiceMicFailure(error);
    }
  }

  function stopVoice(cancel: boolean) {
    stopVoiceTicker();
    const capture = voiceCapture;
    voiceCapture = null;
    voiceSeconds = 0;
    if (!capture) {
      voiceState = 'idle';
      return;
    }
    if (cancel) {
      capture.cancel();
      voiceState = 'idle';
      return;
    }
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = capture.stop();
    } catch (error) {
      voiceState = 'error';
      voiceError = voiceMicFailure(error);
      return;
    }
    const refusal = voiceTakeRefusal(bytes.byteLength);
    if (refusal) {
      voiceState = 'error';
      voiceError = { state: 'error', messageKey: refusal, detail: '' };
      return;
    }
    void transcribeVoice(bytes);
  }

  async function transcribeVoice(bytes: Uint8Array<ArrayBuffer>) {
    voiceState = 'transcribing';
    try {
      const answer = await companion.request<unknown>(VOICE_TRANSCRIBE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'audio/pcm' },
        body: bytes
      }, VOICE_TRANSCRIBE_TIMEOUT_MS);
      const text = voiceTranscriptFrom(answer);
      if (!text) {
        voiceState = 'error';
        voiceError = { state: 'error', messageKey: 'voice.error.empty_transcript', detail: '' };
        return;
      }
      insertVoiceTranscript(text);
      voiceState = 'idle';
    } catch (error) {
      voiceState = 'error';
      voiceError = voiceErrorState(error);
    }
  }

  function insertVoiceTranscript(text: string) {
    const element = composerText;
    const next = insertTranscript(draft.text, text, element?.selectionStart ?? null, element?.selectionEnd ?? null);
    draft.text = next.text;
    void tick().then(() => {
      if (!composerText) return;
      composerText.focus();
      composerText.setSelectionRange(next.caret, next.caret);
    });
  }

  async function loadOutbox() {
    if (!activeOperator) return;
    outboxLoading = true;
    outboxError = null;
    try {
      outboxItems = roomOutboxFrom(await companion.request<unknown>(roomOutboxPath(activeOperator)));
      outboxLoaded = true;
    } catch (error) {
      outboxError = roomsErrorState(error);
      outboxItems = [];
      outboxLoaded = true;
    } finally {
      outboxLoading = false;
    }
  }

  function openOutbox() {
    outboxItems = [];
    outboxLoaded = false;
    outboxError = null;
    outboxResult = null;
    outboxDialog?.showModal();
    void loadOutbox();
  }

  async function flushOutbox() {
    if (outboxFlushing || !activeOperator) return;
    outboxFlushing = true;
    outboxError = null;
    try {
      outboxResult = roomFlushFrom(await companion.request<unknown>(roomFlushPath(activeOperator), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({})
      }));
      await loadOutbox();
    } catch (error) {
      outboxError = roomsErrorState(error);
    } finally {
      outboxFlushing = false;
    }
  }

  onMount(() => {
    operatorChoice = readStoredOperator();
    panelOpen = readPanelOpen();
    companion.onRoomsUpdate = () => void onRoomsSignal();
  });

  onDestroy(() => {
    if (companion.onRoomsUpdate) companion.onRoomsUpdate = undefined;
    clearTimeout(highlightTimer);
    stopVoiceTicker();
    voiceCapture?.cancel();
    voiceCapture = null;
  });

  // Voice status while the view is open: a model installed later makes the mic appear.
  $effect(() => {
    void refreshVoiceStatus();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refreshVoiceStatus(); }, 30_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void refreshVoiceStatus(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  });

  // Escape cancels a take wherever the focus is (capture phase, before page shortcuts).
  $effect(() => {
    if (voiceState !== 'recording' && voiceState !== 'requesting') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      stopVoice(true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  // Reload whenever the operator in force or intercom availability changes.
  $effect(() => {
    const operator = activeOperator;
    const available = companion.intercomAvailable;
    if (!available || !operator) {
      if (!available) {
        rooms = [];
        roomsLoaded = false;
        selected = '';
        clearRoom();
      }
      return;
    }
    if (operator !== cursorOperator) cursors = loadCursors(operator);
    void loadRooms(operator);
  });

  // New entries at the end: follow pins the feed, otherwise they wait behind the floating
  // jump button. Prepending older pages does not move the last id, so it never counts as new.
  $effect(() => {
    const lastId = entries.at(-1)?.id ?? '';
    if (lastId === lastSeenEntryId) return;
    lastSeenEntryId = lastId;
    if (follow) void tick().then(pin);
    else unseen += 1;
  });

  $effect(() => { $langStore; });
</script>

<svelte:head><title>{t('rooms.title')} · Gentle Companion</title></svelte:head>

<div class="page automation-workspace rooms-page">
  <PageHero art="rooms" eyebrow={t('rooms.eyebrow')} title={t('rooms.title')} subtitle={t('rooms.subtitle')}>
    {#if companion.intercomAvailable && context.operators.length}
      <label class="operator-pick">
        <span class="field-label">{t('rooms.operator.label')}</span>
        <select
          class="input"
          value={activeOperator}
          aria-label={t('rooms.operator.aria')}
          onchange={(event) => changeOperator(event.currentTarget.value)}>
          {#each context.operators as name (name)}
            <option value={name}>{name}</option>
          {/each}
        </select>
      </label>
    {/if}
  </PageHero>

  {#if !companion.intercomAvailable}
    <section class="card card-pad rooms-unavailable" role="status">
      <h2>{t('rooms.unavailable.title')}</h2>
      <p class="subtle">{t('rooms.unavailable.body')}</p>
    </section>
  {:else if !context.operators.length}
    <section class="card card-pad rooms-unavailable" role="status">
      <h2>{t('rooms.unavailable.title')}</h2>
      <p class="subtle">{t('rooms.unavailable.operators')}</p>
    </section>
  {:else}
    <section class="room-panel card" aria-label={selected ? roomTitle(selected) : t('rooms.log.label')}>
      <!-- One panel: the rooms subpanel and its switch live inside it, at the left of the
           header; the active room's title is centred there. -->
      <header class="room-head">
        <div class="head-left">
          <!-- «Salas» is the switch of the rooms subpanel: folded, only this line stays and
               the log keeps the width. The count says how many rooms this operator can read. -->
          <button
            type="button"
            class="rooms-toggle"
            aria-expanded={panelOpen}
            aria-controls="rooms-list-items"
            onclick={togglePanel}>
            <Icon name="chevron" size={14} class="panel-caret" />
            <span>{t('rooms.list.label')}</span>
            <span class="badge count quiet" aria-label={t('rooms.list.count.aria', { count: visibleRoomCount })}>{visibleRoomCount}</span>
          </button>
        </div>
        <div class="head-center">
          {#if selected}
            <h2>{roomTitle(selected)}</h2>
            {#if selectedHost}
              <span class="chip host-chip" title={selectedHost}>{gatewayLabel(selectedHost)}</span>
            {:else if selectedInfo}
              <span class="subtle">{t('rooms.list.members', { count: selectedInfo.members })}</span>
            {/if}
          {:else}
            <h2>{t('rooms.title')}</h2>
          {/if}
        </div>
        <div class="head-right">
          {#if selected}
            <button type="button" class="btn btn-ghost btn-sm" onclick={openOutbox} aria-haspopup="dialog">
              <Icon name="archive" size={14} />{t('rooms.outbox.action')}
            </button>
            <button type="button" class="btn btn-ghost btn-sm" onclick={openLinks} aria-haspopup="dialog">
              <Icon name="link" size={14} />{t('rooms.links.action')}
            </button>
            <button type="button" class="btn btn-ghost btn-sm" onclick={openAcl} aria-haspopup="dialog">
              <Icon name="user" size={14} />{t('rooms.acl.action')}
            </button>
            {#if leaveConfirm}
              <span class="leave-confirm" role="alert">{t('rooms.leave.confirm', { room: roomTitle(selected) })}</span>
              <button type="button" class="btn btn-sm" disabled={leaving} onclick={() => void leaveRoom()}>{t('rooms.leave.confirm.action')}</button>
              <button type="button" class="btn btn-ghost btn-sm" disabled={leaving} onclick={() => (leaveConfirm = false)}>{t('rooms.leave.confirm.cancel')}</button>
            {:else}
              <button type="button" class="btn btn-ghost btn-sm" onclick={() => { leaveError = null; leaveConfirm = true; }}>{t('rooms.leave.action')}</button>
            {/if}
          {/if}
        </div>
      </header>

      <div class="room-body" class:with-list={panelOpen}>
        {#if panelOpen}
          <aside id="rooms-list-items" class="rooms-subpanel" aria-label={t('rooms.list.label')}>
            <button type="button" class="btn btn-ghost btn-sm new-room-action" onclick={openNewRoom} aria-haspopup="dialog">
              <Icon name="plus" size={14} />{t('rooms.new.action')}
            </button>
        {#if roomsError}
          <p class="rooms-message error" role="alert">
            <span>{t(roomsError.messageKey)}</span>
            {#if roomsError.detail}<span class="detail">{roomsError.detail}</span>{/if}
          </p>
        {:else if roomsLoading && !roomsLoaded}
          <p class="rooms-note" role="status">{t('rooms.loading')}</p>
        {:else if !rooms.length && !federatedGroups.length}
          <p class="rooms-note">{t('rooms.list.empty')}</p>
        {:else}
          {#if rooms.length}
            <ul class="room-items">
              {#each rooms as info (info.room)}
                <li>
                  <button
                    type="button"
                    class="room-item"
                    class:picked={info.room === selected && selectedHost === ''}
                    aria-current={info.room === selected && selectedHost === '' ? 'true' : undefined}
                    onclick={() => selectRoom(info.room)}>
                    <span class="room-name">{roomTitle(info.room)}</span>
                    <span class="room-meta">
                      <span>{t('rooms.list.members', { count: info.members })}</span>
                      {#if roomUnread(info, cursors[info.room]) > 0}
                        <span class="badge count" aria-label={t('rooms.list.unread.aria', { count: roomUnread(info, cursors[info.room]) })}>{roomUnread(info, cursors[info.room])}</span>
                      {/if}
                    </span>
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
          {#if federatedGroups.length}
            <p class="rooms-subgroup">{t('rooms.list.federated')}</p>
            {#each federatedGroups as group (group.host)}
              <div class="federated-group">
                <span class="federated-host" title={group.host}>{gatewayLabel(group.host)}</span>
                {#if !group.ok}
                  <p class="rooms-note federated-offline" role="status">{t('rooms.list.federated.offline', { error: group.error || group.code })}</p>
                {/if}
                {#if group.rooms.length}
                  <ul class="room-items">
                    {#each group.rooms as info (info.host + '/' + info.room)}
                      <li>
                        <button
                          type="button"
                          class="room-item"
                          class:picked={info.room === selected && info.host === selectedHost}
                          aria-current={info.room === selected && info.host === selectedHost ? 'true' : undefined}
                          onclick={() => selectRoom(info.room, info.host)}>
                          <span class="room-name">
                            {roomTitle(info.room)} <span class="chip federated-chip">{t('rooms.list.federated.chip')}</span>
                            {#if !group.ok}<span class="chip offline-chip">{t('rooms.list.federated.offline_chip')}</span>{/if}
                          </span>
                          {#if typeof info.lastSeq === 'number' || typeof info.members === 'number'}
                            <span class="room-meta">
                              {#if typeof info.members === 'number'}<span>{t('rooms.list.members', { count: info.members })}</span>{/if}
                              {#if typeof info.lastSeq === 'number'}<span>#{info.lastSeq}</span>{/if}
                            </span>
                          {/if}
                        </button>
                      </li>
                    {/each}
                  </ul>
                {:else if group.ok}
                  <p class="rooms-note">{t('rooms.list.federated.empty')}</p>
                {/if}
              </div>
            {/each}
          {/if}
        {/if}
          </aside>
        {/if}

        <div class="room-main">
          {#if !selected}
            <p class="rooms-note">{t('rooms.list.pick')}</p>
          {:else}
            {#if entriesCached}
              <p class="rooms-note cached-note" role="status">{t('rooms.entries.cached')}</p>
            {/if}
          {#if leaveError}
            <p class="rooms-message error" role="alert">
              <span>{t(leaveError.messageKey)}</span>
              {#if leaveError.detail}<span class="detail">{leaveError.detail}</span>{/if}
            </p>
          {/if}
          <div class="feed-wrap">
          <div class="entries" bind:this={entriesEl} onscroll={onEntriesScroll}>
            {#if entriesError}
              <p class="rooms-message error" role="alert">
                <span>{t(entriesError.messageKey)}</span>
                {#if entriesError.detail}<span class="detail">{entriesError.detail}</span>{/if}
              </p>
            {:else if entriesLoading && !entriesLoaded}
              <p class="rooms-note" role="status">{t('rooms.entries.loading')}</p>
            {:else if !entries.length}
              <p class="rooms-note">{t('rooms.entries.empty')}</p>
            {:else}
              {#if hasOlder}
                <button type="button" class="btn btn-ghost btn-sm load-older" disabled={entriesLoading} onclick={() => void loadOlder()}>
                  {t('rooms.entries.older')}
                </button>
              {/if}
              <ol class="entry-list">
                {#each entries as entry (entry.id)}
                  {@const where = entryVia(entry)}
                  <li
                    id={'entry-' + entry.seq}
                    class="entry {entry.kind}"
                    class:revealed={highlightSeq === entry.seq}
                    class:superseded={superseded.has(entry.id)}>
                    <header class="entry-head">
                      <span class="entry-kind {entry.kind}">{t(entryKindKey(entry.kind))}</span>
                      <span class="entry-seq">#{entry.seq}</span>
                      <strong class="entry-author">{entryAuthor(entry)}</strong>
                      <span class="entry-via">{where.console ? t('rooms.entry.via.console') : t('rooms.entry.via.device', { device: where.device })}</span>
                      <time class="entry-time" datetime={new Date(entry.ts).toISOString()}>{relativeTime(entry.ts)}</time>
                      {#if entry.origin}
                        <span class="chip via">{t('rooms.entry.via', { room: roomTitle(entry.origin.room) })}</span>
                      {/if}
                      {#if superseded.has(entry.id)}
                        <span class="chip superseded-mark">{t('rooms.entry.superseded')}</span>
                      {/if}
                    </header>
                    {#if entry.topic}
                      <p class="entry-topic"><span class="chip topic" aria-label={t('rooms.entry.topic.aria', { topic: entry.topic })}>{entry.topic}</span></p>
                    {/if}
                    <p class="entry-text">{entry.text}</p>
                    {#if entry.attachments?.length}
                      <ul class="entry-attachments">
                        {#each entry.attachments as attachment, index (attachment.name + '|' + index)}
                          <li>
                            <details class="entry-attachment">
                              <summary>
                                <Icon name="file" size={14} />
                                <span class="attachment-name">{attachment.name}</span>
                                <span class="chip kind-label">{attachment.type}</span>
                                {#if attachment.language}<span class="chip kind-label">{attachment.language}</span>{/if}
                              </summary>
                              <pre class="attachment-content">{attachment.content}</pre>
                            </details>
                          </li>
                        {/each}
                      </ul>
                    {/if}
                    <footer class="entry-refs">
                      {#if entry.replyTo}
                        <button
                          type="button"
                          class="chip ref"
                          onclick={() => jumpTo(entry.replyTo!)}
                          aria-label={t('rooms.entry.reply.aria', { ref: entryReferenceLabel(entry.replyTo, seqById) })}>
                          ↳ {entryReferenceLabel(entry.replyTo, seqById)}
                        </button>
                      {/if}
                      {#if entry.basis?.length}
                        <span class="ref-label">{t('rooms.entry.basis')}</span>
                        {#each entry.basis as ref (ref)}
                          <button type="button" class="chip ref" onclick={() => jumpTo(ref)}>{entryReferenceLabel(ref, seqById)}</button>
                        {/each}
                      {/if}
                      {#if entry.supersedes}
                        <button type="button" class="chip ref" onclick={() => jumpTo(entry.supersedes!)}>
                          {t('rooms.entry.supersedes', { ref: entryReferenceLabel(entry.supersedes, seqById) })}
                        </button>
                      {/if}
                      <button type="button" class="chip ref reply-action" onclick={() => startReply(entry)}>{t('rooms.entry.reply.action')}</button>
                    </footer>
                  </li>
                {/each}
              </ol>
            {/if}
          </div>
          {#if unseen > 0 && !follow && entries.length}
            <!-- Floating over the feed like the session's: shown when something new arrived
                 while the reader is scrolled up. -->
            <button type="button" class="btn btn-sm jump" onclick={jumpToLatest}>
              {t('rooms.entries.latest')}<Icon name="chevron" size={14} />
            </button>
          {/if}
          </div>

          <!-- The composer, laid out like the session one: a scrolling feed above and a fixed
               composer at the foot with the controls on the send line. Kind decides the fields
               (proposal needs a topic, message forbids it, only a decision takes basis and
               supersedes) and `roomDraftBody` reproduces the daemon's kind table before asking.
               Attachments are text files read in the browser (local rooms only); the mic reuses
               the voice contract of the session composer. -->
          <form class="composer" onsubmit={(event) => { event.preventDefault(); void submitEntry(); }}>
            {#if draft.kind === 'decision'}
              <fieldset class="composer-basis">
                <legend class="field-label">{t('rooms.composer.basis.label')} <span class="subtle">{t('rooms.composer.basis.hint')}</span></legend>
                <div class="chips">
                  {#each entries as option (option.id)}
                    <label class="chip basis-chip" class:picked={draft.basis.includes(option.id)}>
                      <input
                        type="checkbox"
                        checked={draft.basis.includes(option.id)}
                        onchange={(event) => toggleBasis(option.id, event.currentTarget.checked)} />
                      <span>#{option.seq} {entryAuthor(option)}</span>
                    </label>
                  {/each}
                </div>
              </fieldset>
            {/if}
            <label class="sr-only" for="room-entry-text">{t('rooms.composer.text.label')}</label>
            <textarea
              id="room-entry-text"
              class="textarea room-textarea"
              rows="2"
              bind:this={composerText}
              bind:value={draft.text}
              placeholder={t('rooms.composer.text.placeholder')}></textarea>
            {#if draft.attachments.length}
              <ul class="composer-attachments" aria-label={t('rooms.composer.attachments.label')}>
                {#each draft.attachments as attachment, index (attachment.name + '|' + index)}
                  <li class="chip attachment-chip">
                    <Icon name="file" size={13} />
                    <span title={attachment.name}>{attachment.name}</span>
                    <button
                      type="button"
                      class="attachment-remove"
                      aria-label={t('rooms.composer.attachments.remove', { name: attachment.name })}
                      title={t('rooms.composer.attachments.remove', { name: attachment.name })}
                      onclick={() => removeRoomAttachment(index)}>
                      <Icon name="close" size={12} />
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
            {#if attachmentErrorKey}
              <p class="rooms-message error" role="alert">{t(attachmentErrorKey)}</p>
            {/if}
            {#if draftErrors.length}
              <p class="rooms-message error" role="alert">
                {#each draftErrors as key (key)}<span>{t(key)}</span>{/each}
              </p>
            {/if}
            {#if postError}
              <p class="rooms-message error" role="alert">
                <span>{t(postError.messageKey)}</span>
                {#if postError.detail}<span class="detail">{postError.detail}</span>{/if}
              </p>
            {/if}
            {#if postQueued}
              <!-- 202: the gateway is offline and the write waits in the local outbox. -->
              <p class="rooms-message acl-warning" role="status">
                <span><strong>{t('rooms.composer.queued.title', { host: postQueued.host || selectedHost })}</strong> — {t('rooms.composer.queued.body')}</span>
                {#if postQueued.message}<span class="detail">{postQueued.message}</span>{/if}
              </p>
            {/if}
            {#if voiceState === 'recording'}
              <p class="composer-notice voice-status" role="status">
                <span class="mic-dot" aria-hidden="true"></span>
                <span>{t('voice.recording', { time: formatVoiceTime(voiceSeconds) })}</span>
                <button type="button" class="btn btn-ghost btn-sm" onclick={() => stopVoice(true)}>{t('voice.cancel')}</button>
              </p>
            {:else if voiceState === 'requesting'}
              <p class="composer-notice voice-status" role="status">{t('voice.requesting')}</p>
            {:else if voiceState === 'transcribing'}
              <p class="composer-notice voice-status" role="status">{t('voice.transcribing')}</p>
            {:else if voiceState === 'error' && voiceError}
              <p class="composer-notice voice-error" role="alert">
                <span>{t(voiceError.messageKey)}</span>
                {#if voiceError.detail}<span class="voice-error-detail">{voiceError.detail}</span>{/if}
              </p>
            {/if}
            <div class="composer-bar">
              <div class="composer-controls">
                <label class="inline-field">
                  <span class="field-label">{t('rooms.composer.kind')}</span>
                  <select class="input" bind:value={draft.kind} aria-label={t('rooms.composer.kind')}>
                    <option value="message">{t('rooms.kind.message')}</option>
                    <option value="proposal">{t('rooms.kind.proposal')}</option>
                    <option value="decision">{t('rooms.kind.decision')}</option>
                  </select>
                </label>
                {#if draft.kind !== 'message'}
                  <label class="inline-field">
                    <span class="field-label">
                      {t('rooms.composer.topic.label')}
                      {#if draft.kind === 'proposal'}<span class="req" aria-hidden="true">*</span>{/if}
                    </span>
                    <input class="input" type="text" bind:value={draft.topic} placeholder={t('rooms.composer.topic.placeholder')} autocomplete="off" />
                  </label>
                {/if}
                <label class="inline-field reply-field">
                  <span class="field-label">{t('rooms.composer.reply.label')}</span>
                  <select class="input" bind:value={draft.replyTo} aria-label={t('rooms.composer.reply.label')}>
                    <option value="">{t('rooms.composer.reply.none')}</option>
                    {#each [...entries].reverse() as option (option.id)}
                      <option value={option.id}>#{option.seq} · {entryAuthor(option)} · {entrySummary(option, 48)}</option>
                    {/each}
                  </select>
                </label>
                {#if draft.kind === 'decision'}
                  <label class="inline-field">
                    <span class="field-label">{t('rooms.composer.supersedes.label')}</span>
                    <select class="input" bind:value={draft.supersedes} aria-label={t('rooms.composer.supersedes.label')}>
                      <option value="">{t('rooms.composer.supersedes.none')}</option>
                      {#each loadedDecisions(entries) as option (option.id)}
                        <option value={option.id}>#{option.seq} · {entrySummary(option, 48)}</option>
                      {/each}
                    </select>
                  </label>
                {/if}
              </div>
              <div class="composer-actions">
                {#if voiceReady}
                  <button
                    type="button"
                    class="btn btn-ghost btn-icon mic"
                    class:recording={voiceState === 'recording'}
                    aria-label={t(voiceAriaKey)}
                    title={t(voiceAriaKey)}
                    aria-pressed={voiceState === 'recording'}
                    disabled={companion.connection !== 'online' || voiceState === 'requesting' || voiceState === 'transcribing'}
                    onclick={() => void toggleVoice()}>
                    <Icon name="mic" size={20} />
                    {#if voiceState === 'recording'}<span class="mic-dot" aria-hidden="true"></span>{/if}
                  </button>
                {/if}
                {#if !selectedHost}
                  <button
                    type="button"
                    class="btn btn-ghost btn-icon attach"
                    aria-label={t('rooms.composer.attach.aria')}
                    title={t('rooms.composer.attach.aria')}
                    disabled={posting || draft.attachments.length >= ROOM_MAX_ATTACHMENTS}
                    onclick={() => roomFileInput?.click()}>
                    <Icon name="attach" size={20} />
                  </button>
                  <input type="file" multiple hidden bind:this={roomFileInput} onchange={(event) => void attachRoomFiles(event.currentTarget.files)} />
                {/if}
                <button type="submit" class="btn btn-primary send" disabled={posting}>
                  <Icon name="send" size={16} /><span>{posting ? t('rooms.composer.sending') : t('rooms.composer.send.' + draft.kind)}</span>
                </button>
              </div>
            </div>
          </form>
          {/if}
        </div>
      </div>
    </section>

    <dialog class="dialog new-room" bind:this={newRoomDialog} aria-labelledby="new-room-title">
      <form class="new-room-form" onsubmit={(event) => { event.preventDefault(); void submitNewRoom(); }}>
        <h2 id="new-room-title">{t('rooms.new.title')}</h2>
        <p class="subtle">{t('rooms.new.body')}</p>
        <label class="field">
          <span class="field-label">{t('rooms.new.name.label')}</span>
          <input class="input" type="text" bind:this={newRoomInput} bind:value={newRoomName} placeholder={t('rooms.new.name.placeholder')} autocomplete="off" spellcheck="false" maxlength={64} />
        </label>
        {#if newRoomErrorKey}<p class="rooms-message error" role="alert">{t(newRoomErrorKey)}</p>{/if}
        {#if joinError}
          <p class="rooms-message error" role="alert">
            <span>{t(joinError.messageKey)}</span>
            {#if joinError.detail}<span class="detail">{joinError.detail}</span>{/if}
          </p>
        {/if}
        <div class="composer-actions">
          <button type="button" class="btn" onclick={() => newRoomDialog?.close()}>{t('rooms.new.cancel')}</button>
          <button type="submit" class="btn btn-primary" disabled={joining}>
            {joining ? t('rooms.composer.sending') : t('rooms.new.create')}
          </button>
        </div>
      </form>
    </dialog>

    <dialog class="dialog room-acl" bind:this={aclDialog} aria-labelledby="acl-title">
      <div class="acl-panel">
        <header class="acl-head">
          <div>
            <h2 id="acl-title">{t('rooms.acl.title')}</h2>
            <p class="subtle">{t('rooms.acl.subtitle', { room: roomTitle(selected) })}</p>
          </div>
          <button type="button" class="btn btn-ghost btn-icon" aria-label={t('rooms.acl.close')} onclick={() => aclDialog?.close()}>
            <Icon name="close" />
          </button>
        </header>
        <p class="hint acl-help">{t('rooms.acl.help')}</p>
        {#if aclLoading && !aclLoaded}
          <p class="rooms-note" role="status">{t('rooms.acl.loading')}</p>
        {:else if aclError}
          <p class="rooms-message error" role="alert">
            <span>{t(aclError.messageKey)}</span>
            {#if aclError.detail}<span class="detail">{aclError.detail}</span>{/if}
          </p>
          <button type="button" class="btn" onclick={() => void loadAcl()}>{t('rooms.acl.retry')}</button>
        {:else}
          {#if !aclEditable}
            <p class="rooms-note">{t('rooms.acl.readonly')}</p>
          {/if}
          {#if aclActionError}
            <p class="rooms-message error" role="alert">
              <span>{t(aclActionError.messageKey)}</span>
              {#if aclActionError.detail}<span class="detail">{aclActionError.detail}</span>{/if}
            </p>
          {/if}
          {#if aclWarning}
            <!-- Non-blocking: the grant succeeded; the daemon says the participant matches nothing
                 connected, saved as-is. Amber notice (role=status), not an error. -->
            <p class="rooms-message acl-warning" role="status">
              <span>{aclWarning}</span>
            </p>
          {/if}
          {#if !aclEntries.length}
            <p class="rooms-note">{t('rooms.acl.empty')}</p>
          {:else}
            <ul class="acl-list">
              {#each aclEntries as entry (entry.participant)}
                {@const display = participantDisplay(entry.participant, participantContext)}
                {@const resolved = aclResolvedDisplay(entry.resolved)}
                <li class="acl-row">
                  <span class="acl-who">
                    <strong title={display.full}>{display.label}</strong>
                    {#if !(resolved && (display.source === 'federated' || display.source === 'link'))}
                      <span class="chip kind-label">{t('rooms.acl.kind.' + display.source)}</span>
                    {/if}
                    {#if resolved}
                      <span
                        class="chip resolved-chip {entry.resolved?.status ?? ''}"
                        title={entry.resolved?.status === 'connected'
                          ? [entry.resolved.name, entry.resolved.sessionId].filter(Boolean).join(' · ') || undefined
                          : undefined}>
                        {resolved.params ? t(resolved.key, resolved.params) : t(resolved.key)}
                      </span>
                    {/if}
                    {#if entry.participant === activeOperator}<span class="subtle">{t('rooms.acl.you')}</span>{/if}
                  </span>
                  {#if aclEditable}
                    <select
                      class="input acl-level"
                      value={entry.level}
                      disabled={aclSaving}
                      aria-label={t('rooms.acl.level.aria', { participant: entry.participant })}
                      onchange={(event) => changeAclLevel(entry.participant, event.currentTarget.value)}>
                      {#each ROOM_LEVELS as level (level)}
                        <option value={level}>{t(levelLabelKey(level))}</option>
                      {/each}
                    </select>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      disabled={aclSaving}
                      aria-label={t('rooms.acl.revoke.aria', { participant: entry.participant })}
                      onclick={() => revokeAcl(entry.participant)}>
                      <Icon name="trash" size={14} />{t('rooms.acl.revoke')}
                    </button>
                  {:else}
                    <span class="chip level-chip">{t(levelLabelKey(entry.level))}</span>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
          {#if aclEditable}
            <form class="acl-grant" onsubmit={(event) => { event.preventDefault(); submitAclGrant(); }}>
              <h3>{t('rooms.acl.grant.title')}</h3>
              <!-- A participant is the session's long UUID, the full session name or its alias
                   (case-insensitive), an operator name, or <id>@fed:<fp>; the broker does not
                   validate existence, so the form offers what is known and lets a manual entry
                   through with a non-blocking hint about whether it matches anything. -->
              <div class="acl-pick">
                <label class="composer-field grow">
                  <span class="field-label">{t('rooms.acl.pick.label')}</span>
                  <select class="input" value={aclPick} aria-label={t('rooms.acl.pick.label')} onchange={(event) => pickAclParticipant(event.currentTarget.value)}>
                    <option value="">{t('rooms.acl.pick.none')}</option>
                    {#each aclOptions as option (option.value)}
                      <option value={option.value}>
                        {option.source === 'operator'
                          ? t('rooms.acl.option.operator', { name: option.label })
                          : t('rooms.acl.option.session', { name: option.label, id: option.detail })}
                      </option>
                    {/each}
                  </select>
                </label>
                <button type="button" class="btn" onclick={switchAclManual}>{t('rooms.acl.pick.other')}</button>
              </div>
              {#if !aclManual && aclPick}
                <p class="hint acl-match known" role="status">{aclPick}</p>
              {/if}
              {#if aclManual}
                <label class="composer-field">
                  <span class="field-label">{t('rooms.acl.participant')}</span>
                  <input class="input" type="text" bind:value={aclParticipant} placeholder={t('rooms.acl.participant.placeholder')} autocomplete="off" spellcheck="false" />
                </label>
                {#if aclParticipant.trim()}
                  {@const source = participantSource(aclParticipant, participantContext)}
                  <p class="hint acl-match" class:known={source === 'operator' || source === 'session'} role="status">
                    {source === 'operator' || source === 'session'
                      ? t('rooms.acl.hint.known', { kind: t('rooms.acl.kind.' + source) })
                      : source === 'federated'
                        ? t('rooms.acl.hint.federated')
                        : t('rooms.acl.hint.unknown')}
                  </p>
                {/if}
              {/if}
              <div class="acl-grant-row">
                <label class="composer-field">
                  <span class="field-label">{t('rooms.acl.levels.legend')}</span>
                  <select class="input" bind:value={aclLevel} aria-label={t('rooms.acl.levels.legend')}>
                    {#each ROOM_LEVELS as level (level)}
                      <option value={level}>{t(levelLabelKey(level))}</option>
                    {/each}
                  </select>
                </label>
              </div>
              {#if aclFormErrors.length}
                <p class="rooms-message error" role="alert">
                  {#each aclFormErrors as key (key)}<span>{t(key)}</span>{/each}
                </p>
              {/if}
              <div class="composer-actions">
                <button type="submit" class="btn btn-primary" disabled={aclSaving}>{t('rooms.acl.grant')}</button>
              </div>
            </form>
          {/if}
        {/if}
      </div>
    </dialog>

    <dialog class="dialog room-links" bind:this={linksDialog} aria-labelledby="links-title">
      <div class="acl-panel">
        <header class="acl-head">
          <div>
            <h2 id="links-title">{t('rooms.links.title')}</h2>
            <p class="subtle">{t('rooms.links.subtitle', { room: roomTitle(selected) })}</p>
          </div>
          <button type="button" class="btn btn-ghost btn-icon" aria-label={t('rooms.links.close')} onclick={() => linksDialog?.close()}>
            <Icon name="close" />
          </button>
        </header>
        {#if linksLoading && !linksLoaded}
          <p class="rooms-note" role="status">{t('rooms.links.loading')}</p>
        {:else if linksError}
          <p class="rooms-message error" role="alert">
            <span>{t(linksError.messageKey)}</span>
            {#if linksError.detail}<span class="detail">{linksError.detail}</span>{/if}
          </p>
          <button type="button" class="btn" onclick={() => void loadLinks()}>{t('rooms.links.retry')}</button>
        {:else}
          {#if linksActionError}
            <p class="rooms-message error" role="alert">
              <span>{t(linksActionError.messageKey)}</span>
              {#if linksActionError.detail}<span class="detail">{linksActionError.detail}</span>{/if}
            </p>
          {/if}
          {#if !linksEntries.length && !linksOutgoing.length}
            <p class="rooms-note">{t('rooms.links.empty')}</p>
          {:else}
            {#if linksEntries.length}
              <h3 class="links-heading">{t('rooms.links.incoming.title')}</h3>
              <ul class="acl-list">
                {#each linksEntries as link (link.from)}
                  <li class="acl-row link-row">
                    <span class="link-main">
                      <strong>{t('rooms.links.row', { from: roomTitle(link.from), room: roomTitle(selected) })}</strong>
                      <span class="chip level-chip">{t(levelLabelKey(link.level))}</span>
                      {#if link.filter?.kinds?.length}
                        <span class="link-filter">
                          <span class="ref-label">{t('rooms.links.filter.kinds')}</span>
                          {#each link.filter.kinds as kind (kind)}
                            <span class="chip kind-chip">{t(entryKindKey(kind))}</span>
                          {/each}
                        </span>
                      {/if}
                      {#if link.filter?.topics?.length}
                        <span class="link-filter">
                          <span class="ref-label">{t('rooms.links.filter.topics')}</span>
                          {#each link.filter.topics as topic (topic)}
                            <span class="chip topic">{topic}</span>
                          {/each}
                        </span>
                      {/if}
                      {#if !link.filter}<span class="subtle">{t('rooms.links.filter.all')}</span>{/if}
                    </span>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      disabled={linksSaving}
                      aria-label={t('rooms.links.remove.aria', { from: roomTitle(link.from) })}
                      onclick={() => removeLink(link.from)}>
                      <Icon name="trash" size={14} />{t('rooms.links.remove')}
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
            {#if linksOutgoing.length}
              <h3 class="links-heading">{t('rooms.links.outgoing.title')}</h3>
              <ul class="acl-list">
                {#each linksOutgoing as link (link.room)}
                  <li class="acl-row link-row">
                    <span class="link-main">
                      <strong>{t('rooms.links.outgoing.row', { from: roomTitle(selected), room: roomTitle(link.room) })}</strong>
                      <span class="chip level-chip">{t(levelLabelKey(link.level))}</span>
                      {#if link.filter?.kinds?.length}
                        <span class="link-filter">
                          <span class="ref-label">{t('rooms.links.filter.kinds')}</span>
                          {#each link.filter.kinds as kind (kind)}
                            <span class="chip kind-chip">{t(entryKindKey(kind))}</span>
                          {/each}
                        </span>
                      {/if}
                      {#if link.filter?.topics?.length}
                        <span class="link-filter">
                          <span class="ref-label">{t('rooms.links.filter.topics')}</span>
                          {#each link.filter.topics as topic (topic)}
                            <span class="chip topic">{topic}</span>
                          {/each}
                        </span>
                      {/if}
                      {#if !link.filter}<span class="subtle">{t('rooms.links.filter.all')}</span>{/if}
                    </span>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      disabled={linksSaving}
                      aria-label={t('rooms.links.remove.outgoing.aria', { room: roomTitle(link.room) })}
                      onclick={() => void removeOutgoingLink(link.room)}>
                      <Icon name="trash" size={14} />{t('rooms.links.remove')}
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
          {/if}
          <form class="acl-grant" onsubmit={(event) => { event.preventDefault(); submitLink(); }}>
            <h3>{t('rooms.links.add.title')}</h3>
            {#if !linkSourceRooms.length}
              <p class="rooms-note">{t('rooms.links.from.none')}</p>
            {:else}
              <div class="acl-grant-row">
                <label class="composer-field grow">
                  <span class="field-label">{t('rooms.links.from.label')}</span>
                  <select class="input" bind:value={linkFrom} aria-label={t('rooms.links.from.label')}>
                    <option value="">{t('rooms.links.from.pick')}</option>
                    {#each linkSourceRooms as option (option.room)}
                      <option value={option.room}>{roomTitle(option.room)}</option>
                    {/each}
                  </select>
                </label>
                <label class="composer-field">
                  <span class="field-label">{t('rooms.links.level.label')}</span>
                  <select class="input" bind:value={linkLevel} aria-label={t('rooms.links.level.label')}>
                    {#each ROOM_LINK_LEVELS as level (level)}
                      <option value={level}>{t(levelLabelKey(level))}</option>
                    {/each}
                  </select>
                </label>
              </div>
              <fieldset class="composer-basis">
                <legend class="field-label">{t('rooms.links.kinds.label')} <span class="subtle">{t('rooms.links.kinds.hint')}</span></legend>
                <div class="chips">
                  {#each LINK_KINDS as kind (kind)}
                    <label class="chip basis-chip" class:picked={linkKinds.includes(kind)}>
                      <input type="checkbox" checked={linkKinds.includes(kind)} onchange={(event) => toggleLinkKind(kind, event.currentTarget.checked)} />
                      <span>{t(entryKindKey(kind))}</span>
                    </label>
                  {/each}
                </div>
              </fieldset>
              <label class="composer-field">
                <span class="field-label">{t('rooms.links.topics.label')}</span>
                <input class="input" type="text" bind:value={linkTopics} placeholder={t('rooms.links.topics.placeholder')} autocomplete="off" />
              </label>
              {#if linksFormErrors.length}
                <p class="rooms-message error" role="alert">
                  {#each linksFormErrors as key (key)}<span>{t(key)}</span>{/each}
                </p>
              {/if}
              <div class="composer-actions">
                <button type="submit" class="btn btn-primary" disabled={linksSaving}>{t('rooms.links.add')}</button>
              </div>
            {/if}
          </form>
          <p class="subtle link-authority">{t('rooms.links.authority')}</p>
        {/if}
      </div>
    </dialog>

    <dialog class="dialog room-outbox" bind:this={outboxDialog} aria-labelledby="outbox-title">
      <div class="acl-panel">
        <header class="acl-head">
          <div>
            <h2 id="outbox-title">{t('rooms.outbox.title')}</h2>
            <p class="subtle">{t('rooms.outbox.subtitle')}</p>
          </div>
          <button type="button" class="btn btn-ghost btn-icon" aria-label={t('rooms.outbox.close')} onclick={() => outboxDialog?.close()}>
            <Icon name="close" />
          </button>
        </header>
        {#if outboxLoading && !outboxLoaded}
          <p class="rooms-note" role="status">{t('rooms.outbox.loading')}</p>
        {:else if outboxError}
          <p class="rooms-message error" role="alert">
            <span>{t(outboxError.messageKey)}</span>
            {#if outboxError.detail}<span class="detail">{outboxError.detail}</span>{/if}
          </p>
          <button type="button" class="btn" onclick={() => void loadOutbox()}>{t('rooms.outbox.retry')}</button>
        {:else}
          {#if outboxResult}
            <p class="rooms-message" role="status">{t('rooms.outbox.result', outboxResult)}</p>
          {/if}
          {#if !outboxItems.length}
            <p class="rooms-note">{t('rooms.outbox.empty')}</p>
          {:else}
            <ul class="acl-list">
              {#each outboxItems as item, index (item.room + '|' + item.host + '|' + index)}
                <li class="acl-row">
                  <span class="link-main">
                    <strong>{roomTitle(item.room)}</strong>
                    {#if item.host}<span class="chip host-chip" title={item.host}>{gatewayLabel(item.host)}</span>{/if}
                  </span>
                </li>
              {/each}
            </ul>
          {/if}
          <div class="composer-actions">
            <button type="button" class="btn btn-primary" disabled={outboxFlushing || !outboxItems.length} onclick={() => void flushOutbox()}>
              {outboxFlushing ? t('rooms.outbox.flushing') : t('rooms.outbox.flush')}
            </button>
          </div>
        {/if}
      </div>
    </dialog>
  {/if}
</div>

<style>
  .operator-pick { display: grid; gap: calc(6px * var(--dens)); min-width: 0; }
  .operator-pick .input { min-height: 44px; min-width: 180px; }
  .rooms-unavailable { display: grid; gap: calc(8px * var(--dens)); }
  .rooms-unavailable h2 { font-size: 1rem; }
  .rooms-unavailable p { margin: 0; }
  /* The page takes the whole height of the content box and the panel fills what the hero
     leaves: the feed scrolls inside it and the composer stays fixed at the foot, without a
     fixed height of its own (Ricardo: «que al panel de salas ocupe el espacio disponible»). */
  .rooms-page { display: flex; flex-direction: column; min-height: 0; }
  /* overflow: hidden keeps the composer's bottom corners inside the card's radius. */
  .room-panel { flex: 1 1 auto; display: grid; grid-template-rows: auto minmax(0, 1fr); min-width: 0; min-height: 0; overflow: hidden; }
  /* Aligned like a title bar: the switch, the active room's name and its badge on one line at
     the left, the actions at the right (Ricardo: the name does not need to be centred). */
  .room-head { display: flex; align-items: center; gap: calc(10px * var(--dens)); flex-wrap: wrap; padding: calc(10px * var(--dens)) calc(14px * var(--dens)); border-bottom: 1px solid var(--border); }
  .head-left { display: flex; align-items: center; gap: calc(6px * var(--dens)); min-width: 0; }
  .head-center { display: flex; align-items: center; gap: calc(8px * var(--dens)); flex-wrap: wrap; min-width: 0; text-align: left; }
  .head-center h2 { font-size: 1rem; overflow-wrap: anywhere; }
  .head-right { display: flex; align-items: center; gap: calc(6px * var(--dens)); flex-wrap: wrap; min-width: 0; margin-left: auto; }
  .room-body { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; min-height: 0; overflow: hidden; }
  .room-body.with-list { grid-template-columns: minmax(190px, 240px) minmax(0, 1fr); }
  .rooms-subpanel { display: grid; gap: calc(6px * var(--dens)); align-content: start; padding: calc(10px * var(--dens)); border-right: 1px solid var(--border); min-width: 0; min-height: 0; overflow-y: auto; }
  .new-room-action { justify-self: start; }
  .room-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  .room-items { display: grid; gap: calc(4px * var(--dens)); margin: 0; padding: 0; list-style: none; }
  .room-item { display: grid; gap: calc(4px * var(--dens)); width: 100%; padding: calc(10px * var(--dens)) calc(10px * var(--dens)); border: 1px solid transparent; border-radius: 14px; background: transparent; color: var(--text); text-align: left; cursor: pointer; }
  .room-item:hover { background: var(--surface-2); }
  .room-item.picked { border-color: var(--border); background: var(--surface-2); box-shadow: var(--clay-soft); }
  .room-name { font-weight: 650; font-size: 0.88rem; overflow-wrap: anywhere; }
  .room-meta { display: flex; align-items: center; gap: calc(8px * var(--dens)); color: var(--text-2); font-size: 0.74rem; }
  .feed-wrap { position: relative; flex: 1 1 auto; display: flex; min-width: 0; min-height: 0; }
  .entries { flex: 1 1 auto; display: grid; gap: calc(8px * var(--dens)); align-content: start; padding: calc(14px * var(--dens)); min-width: 0; min-height: 0; overflow-y: auto; }
  .jump { position: absolute; left: 50%; bottom: 12px; translate: -50% 0; box-shadow: var(--shadow); z-index: 2; }
  .load-older { justify-self: start; }
  .entry-list { display: grid; gap: calc(10px * var(--dens)); margin: 0; padding: 0; list-style: none; }
  .entry { display: grid; gap: calc(6px * var(--dens)); padding: calc(12px * var(--dens)) calc(14px * var(--dens)); border: 1px solid var(--border); border-left: 3px solid var(--border-strong, var(--border)); border-radius: 14px; background: var(--surface-2); min-width: 0; }
  .entry.proposal { border-left-color: var(--accent); }
  .entry.decision { border-left-color: var(--ok); background: var(--surface-2); }
  .entry.revealed { outline: 2px solid var(--accent); outline-offset: 1px; }
  .entry.superseded .entry-text { color: var(--text-2); text-decoration: line-through; text-decoration-color: var(--text-3); }
  .entry-head { display: flex; align-items: baseline; gap: calc(8px * var(--dens)); flex-wrap: wrap; font-size: 0.78rem; color: var(--text-2); }
  .entry-kind { padding: calc(1px * var(--dens)) calc(8px * var(--dens)); border-radius: 999px; border: 1px solid var(--border); font-size: 0.68rem; font-weight: 700; letter-spacing: 0.02em; text-transform: uppercase; }
  .entry-kind.proposal { color: var(--accent-text); border-color: var(--accent); }
  .entry-kind.decision { color: var(--ok); border-color: var(--ok); }
  .entry-seq { font-family: var(--mono); color: var(--text-3); }
  .entry-author { color: var(--text); font-size: 0.82rem; }
  .entry-via { color: var(--text-3); font-size: 0.72rem; }
  .entry-via::before { content: '·'; margin-right: calc(5px * var(--dens)); color: var(--text-3); }
  .entry-time { color: var(--text-3); }
  .entry-topic { margin: 0; }
  .chip.topic { color: var(--text); background: var(--accent-soft, var(--surface-3)); border-color: transparent; }
  .entry-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.88rem; line-height: 1.45; }
  .entry-refs { display: flex; align-items: center; gap: calc(6px * var(--dens)); flex-wrap: wrap; }
  .entry-attachments { display: grid; gap: calc(4px * var(--dens)); margin: 0; padding: 0; list-style: none; }
  .entry-attachment { border: 1px solid var(--border); border-radius: 10px; background: var(--surface); padding: calc(4px * var(--dens)) calc(8px * var(--dens)); font-size: 0.78rem; }
  .entry-attachment summary { display: flex; align-items: center; gap: calc(6px * var(--dens)); cursor: pointer; list-style: none; min-width: 0; }
  .entry-attachment summary::-webkit-details-marker { display: none; }
  .attachment-name { font-weight: 600; overflow-wrap: anywhere; }
  .attachment-content { margin: calc(6px * var(--dens)) 0 0; padding: calc(8px * var(--dens)); max-height: 240px; overflow: auto; border-radius: 8px; background: var(--code-bg); color: var(--text); font: 0.74rem/1.45 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; }
  .links-heading { margin: calc(4px * var(--dens)) 0 0; font-size: 0.76rem; color: var(--text-2); font-weight: 650; text-transform: uppercase; letter-spacing: 0.06em; }
  .ref-label { color: var(--text-2); font-size: 0.74rem; }
  .chip.ref { cursor: pointer; font-size: 0.74rem; }
  .chip.ref:hover { color: var(--text); }
  .chip.superseded-mark { color: var(--text-2); border-style: dashed; }
  .rooms-note { margin: 0; padding: calc(10px * var(--dens)); color: var(--text-2); font-size: 0.82rem; }
  .rooms-message { display: grid; gap: calc(4px * var(--dens)); margin: calc(8px * var(--dens)); padding: calc(10px * var(--dens)) calc(12px * var(--dens)); border: 1px solid var(--border); border-radius: 12px; background: var(--surface-2); font-size: 0.84rem; }
  .rooms-message.error { border-color: var(--danger); color: var(--danger); background: var(--danger-soft); }
  .rooms-message .detail { color: var(--text-2); font-size: 0.78rem; overflow-wrap: anywhere; }
  .rooms-message.error .detail { color: var(--danger); }
  .rooms-toggle { display: inline-flex; align-items: center; gap: calc(6px * var(--dens)); min-height: 44px; padding: 0 calc(4px * var(--dens)); border: 0; border-radius: 10px; background: transparent; color: var(--text); font: inherit; font-weight: 700; cursor: pointer; }
  .rooms-toggle:hover { color: var(--accent-text); }
  .rooms-toggle :global(.panel-caret) { flex: none; color: var(--text-3); transition: rotate 150ms var(--ease); }
  .rooms-toggle[aria-expanded='true'] :global(.panel-caret) { rotate: 90deg; }
  .leave-confirm { color: var(--text); font-size: 0.8rem; }
  .composer { flex: none; display: grid; gap: calc(8px * var(--dens)); padding: calc(10px * var(--dens)) calc(12px * var(--dens)) calc(12px * var(--dens)); border-top: 1px solid var(--border); background: var(--surface); }
  .room-textarea { min-height: 46px; max-height: 160px; resize: none; line-height: 1.45; }
  .composer-bar { display: flex; align-items: flex-end; gap: calc(8px * var(--dens)); flex-wrap: wrap; min-width: 0; }
  .composer-controls { display: flex; align-items: flex-end; gap: calc(6px * var(--dens)); flex-wrap: wrap; flex: 1 1 auto; min-width: 0; }
  .inline-field { display: grid; gap: calc(3px * var(--dens)); min-width: 0; }
  .inline-field .field-label { font-size: 0.68rem; color: var(--text-2); }
  .inline-field .input { min-height: 40px; padding: calc(6px * var(--dens)) calc(9px * var(--dens)); font-size: 0.8rem; }
  .inline-field.reply-field { flex: 1 1 180px; }
  .composer-attachments { display: flex; flex-wrap: wrap; gap: calc(6px * var(--dens)); margin: 0; padding: 0; list-style: none; }
  .attachment-chip { gap: calc(4px * var(--dens)); max-width: 100%; }
  .attachment-chip > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 28ch; }
  .attachment-remove { display: inline-grid; place-items: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--text-2); cursor: pointer; }
  .attachment-remove:hover { color: var(--text); background: var(--surface-3); }
  .composer-notice { margin: 0; font-size: 0.76rem; color: var(--text-2); }
  .voice-status { display: flex; align-items: center; gap: calc(6px * var(--dens)); flex-wrap: wrap; }
  .mic.recording { color: var(--danger); }
  .mic-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--danger); flex: none; }
  .voice-status .mic-dot { animation: mic-pulse 1s ease-in-out infinite; }
  .voice-error { color: var(--danger); }
  .voice-error-detail { color: var(--text-2); }
  @keyframes mic-pulse { 50% { opacity: 0.35; } }
  .composer-field { display: grid; gap: calc(5px * var(--dens)); min-width: 0; }
  .composer-field.grow { flex: 1 1 200px; }
  .composer-field .input, .composer-field .textarea { min-height: 44px; }
  .req { color: var(--accent-text); }
  .composer-basis { display: grid; gap: calc(6px * var(--dens)); margin: 0; padding: 0; border: 0; min-width: 0; }
  .composer-basis legend { padding: 0; }
  .basis-chip { cursor: pointer; gap: calc(4px * var(--dens)); }
  .basis-chip input { position: absolute; opacity: 0; width: 1px; height: 1px; }
  .basis-chip.picked { color: var(--text); border-color: var(--accent); background: var(--accent-soft, var(--surface-3)); }
  .composer-actions { display: flex; gap: calc(8px * var(--dens)); justify-content: flex-end; flex-wrap: wrap; }
  .reply-action { margin-left: auto; }
  .dialog.room-acl, .dialog.room-links, .dialog.room-outbox { width: min(520px, calc(100vw - 24px)); max-height: calc(100dvh - 48px); overflow: auto; padding: calc(20px * var(--dens)); border: 1px solid var(--border-strong); border-radius: var(--radius-lg); background: var(--surface); color: var(--text); box-shadow: var(--shadow); }
  .dialog.room-acl::backdrop, .dialog.room-links::backdrop, .dialog.room-outbox::backdrop { background: var(--overlay); }
  .host-chip { font-size: 0.68rem; font-family: var(--mono); }
  .federated-chip { font-size: 0.64rem; padding: 0 calc(6px * var(--dens)); min-height: 18px; }
  .rooms-subgroup { margin: calc(8px * var(--dens)) 0 calc(2px * var(--dens)); padding: 0 calc(6px * var(--dens)); color: var(--text-3); font-size: 0.68rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
  .federated-group { display: grid; gap: calc(2px * var(--dens)); min-width: 0; }
  .federated-host { display: block; padding: calc(2px * var(--dens)) calc(6px * var(--dens)); color: var(--text-2); font-family: var(--mono); font-size: 0.68rem; overflow-wrap: anywhere; }
  .federated-offline { color: var(--warning); }
  .offline-chip { font-size: 0.64rem; padding: 0 calc(6px * var(--dens)); min-height: 18px; color: var(--warning); border-color: color-mix(in srgb, var(--warning) 40%, transparent); }
  .cached-note { border-bottom: 1px solid var(--border); }
  .link-row { align-items: flex-start; }
  .link-main { display: flex; align-items: center; gap: calc(6px * var(--dens)); flex-wrap: wrap; flex: 1 1 200px; min-width: 0; }
  .link-filter { display: inline-flex; align-items: center; gap: calc(4px * var(--dens)); flex-wrap: wrap; }
  .kind-chip { font-size: 0.72rem; }
  .link-authority { margin: 0; font-size: 0.76rem; }
  .acl-panel { display: grid; gap: calc(12px * var(--dens)); }
  .acl-head { display: flex; align-items: flex-start; justify-content: space-between; gap: calc(8px * var(--dens)); }
  .acl-head h2 { font-size: 1rem; }
  .acl-head p { margin: calc(4px * var(--dens)) 0 0; }
  .acl-list { display: grid; gap: calc(6px * var(--dens)); margin: 0; padding: 0; list-style: none; }
  .acl-row { display: flex; align-items: center; gap: calc(8px * var(--dens)); flex-wrap: wrap; padding: calc(8px * var(--dens)) calc(10px * var(--dens)); border: 1px solid var(--border); border-radius: 12px; background: var(--surface-2); min-width: 0; }
  .acl-who { display: flex; align-items: center; gap: calc(6px * var(--dens)); flex: 1 1 100%; flex-wrap: wrap; min-width: 0; overflow-wrap: anywhere; }
  .acl-row .acl-level { margin-left: auto; }
  .acl-level { min-height: 44px; flex: 0 1 150px; }
  .acl-grant { display: grid; gap: calc(8px * var(--dens)); border-top: 1px solid var(--border); padding-top: calc(10px * var(--dens)); }
  .acl-grant h3 { font-size: 0.86rem; color: var(--text-2); font-weight: 650; }
  .acl-grant-row { display: flex; gap: calc(10px * var(--dens)); flex-wrap: wrap; align-items: end; }
  .acl-help { margin: 0; font-size: 0.76rem; }
  .acl-pick { display: flex; gap: calc(8px * var(--dens)); flex-wrap: wrap; align-items: end; }
  .acl-match { margin: 0; font-size: 0.76rem; }
  .acl-match.known { color: var(--ok); }
  .kind-label { font-size: 0.7rem; }
  .resolved-chip { font-size: 0.7rem; }
  .resolved-chip.connected { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 35%, transparent); }
  .resolved-chip.unknown { color: var(--warning); border-color: color-mix(in srgb, var(--warning) 40%, transparent); }
  .rooms-message.acl-warning { border-color: var(--warning); background: var(--warning-soft); color: var(--text); }
  .level-chip { font-size: 0.74rem; }
  .dialog.new-room { width: min(420px, calc(100vw - 24px)); padding: calc(20px * var(--dens)); border: 1px solid var(--border-strong); border-radius: var(--radius-lg); background: var(--surface); color: var(--text); box-shadow: var(--shadow); }
  .dialog.new-room::backdrop { background: var(--overlay); }
  .new-room-form { display: grid; gap: calc(12px * var(--dens)); }
  .new-room-form h2 { font-size: 1rem; }
  .new-room-form p { margin: 0; }
  @media (max-width: 900px) {
    /* On a phone the page grows with its content and the content area scrolls, so the panel
       keeps a usable height instead of squeezing the feed to a few pixels. */
    .rooms-page { flex: 1 0 auto; }
    .room-panel { flex: none; }
    .room-body { overflow: visible; }
    .room-body.with-list { grid-template-columns: minmax(0, 1fr); }
    .rooms-subpanel { max-height: 34vh; overflow: auto; border-right: 0; border-bottom: 1px solid var(--border); }
    .entries { max-height: 58dvh; }
  }
  @media (max-width: 700px) {
    /* Two lines: the «Salas» switch with the room title on the first, the actions on the second
       (compact enough that the four fit one line). */
    .room-head { row-gap: calc(4px * var(--dens)); }
    .head-center { flex: 1 1 auto; }
    .head-right { flex-basis: 100%; margin-left: 0; gap: calc(2px * var(--dens)); }
    .head-right .btn { padding-inline: calc(5px * var(--dens)); gap: calc(4px * var(--dens)); font-size: 0.72rem; }
  }
</style>
