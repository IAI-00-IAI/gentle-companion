<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { page } from '$app/state';
  import { beforeNavigate } from '$app/navigation';
  import ArtifactPreview from '#lib/ArtifactPreview.svelte';
  import BridgePreview from '#lib/BridgePreview.svelte';
  import { previewLinks } from '#lib/artifact-links.ts';
  import { isBridgeTarget, type PreviewTarget } from '#lib/artifact-preview.ts';
  import AskSheet from '#lib/AskSheet.svelte';
  import TerminalPopup from '#lib/TerminalPopup.svelte';
  import { matchingSlashCommands } from '#lib/slash-commands.ts';
  import AutomatedSessionBadge from '#lib/AutomatedSessionBadge.svelte';
  import Icon from '#lib/Icon.svelte';
  import ArchiveSession from '#lib/ArchiveSession.svelte';
  import { companion } from '#lib/companion.svelte.ts';
  import { backfill } from '#lib/backfill.ts';
  import { pageKeyDecision } from '#lib/feed-keys.ts';
  import { elapsedTime, formatBytes, prettyPath, relativeTime, sessionTitle, statusLabel } from '#lib/format.ts';
  import { contextUsage, estimatedCost } from '#lib/usage.ts';
  import { t , langStore} from '#lib/i18n.svelte.ts';;
  import { prettify, renderMarkdown } from '#lib/markdown.ts';
  import { errorMessage, toasts } from '#lib/toast.svelte.ts';
  import type { ActivityEntry } from '#lib/activity.ts';
  import { isShellTool, shellLabel } from '#lib/shell-activity.ts';
  import type { TempFile } from '#lib/types.ts';
  import { attachmentPrompt, canPreviewAttachment, validateAttachment } from '#lib/attachments.ts';
  import { filterChangedFiles, splitChangedFiles, diffLineClass as lineClass } from '#lib/diff.ts';
  import {
    HEADLESS_LOSS_KEYS, dialogTimeoutNotice, headlessResume, reactivateAnswerState, reactivateBody,
    reactivateErrorState, reactivateHintKey, reactivateOffered, reactivatePath, reactivateSettled,
    type ReactivateAnswer, type ReactivateState
  } from '#lib/reactivate.ts';
  import { terminateAnswerState, terminateErrorState, terminatePath, type TerminateAnswer, type TerminateState } from '#lib/terminate.ts';
  import { handoffAnswerState, handoffErrorState, handoffPath, type HandoffAnswer, type HandoffState } from '#lib/handoff.ts';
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
  import {
    sessionAclBody, sessionAclErrorState, sessionAclRevokedMessage, sessionAclSummary, sessionAclView,
    sessionDevicesPath, type SessionAclErrorState, type SessionAclMode, type SessionAclView, type SessionDevicesAnswer
  } from '#lib/session-acl.ts';
  import { CAPABILITY_REASON_KEY, sessionCapabilityReason } from '#lib/session-capability.ts';
  import {
    PERMISSION_LABELS, PERMISSION_MODES, THINKING_LEVELS, defaultOpenProviders, filterModelGroups,
    groupModelsByProvider, modelIdentifier, modelSelectCommand, newRequestId, permissionDisplay,
    permissionModeCommand, receiptOutcome, thinkingLevelCommand, type PermissionMode, type ThinkingLevel
  } from '#lib/model-controls.ts';

  /** A tool entry's body is its arguments, then "\n→ " and the result once it finishes. */
  function toolParts(entry: ActivityEntry) {
    const split = entry.body.indexOf('\n→ ');
    if (split >= 0) return { args: entry.body.slice(0, split), result: entry.body.slice(split + 3) };
    return entry.toolCallId ? { args: entry.body, result: '' } : { args: '', result: entry.body };
  }

  type ToolSummary =
    | { kind: 'command'; command: string }
    | { kind: 'file'; path: string; range: string; oldText: string; newText: string }
    | { kind: 'search'; pattern: string; path: string }
    | { kind: 'questions'; questions: string[] }
    | { kind: 'values'; values: { key: string; value: string }[] };

  function inputFor(entry: ActivityEntry, args: string): Record<string, unknown> {
    if (entry.input) return entry.input;
    try {
      const parsed: unknown = JSON.parse(args);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    } catch {
      return {};
    }
  }

  function textValue(value: unknown): string {
    if (typeof value === 'string') return value;
    if (value == null) return '';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  }

  function fallbackCommand(args: string): string {
    const match = args.match(/["']?command["']?\s*:\s*"((?:\\.|[^"\\])*)/);
    if (match) {
      try {
        return JSON.parse(`"${match[1]}"`);
      } catch {
        return match[1];
      }
    }
    return args.replace(/[{}"]/g, '').replace(/\s+/g, ' ').trim();
  }

  function toolSummary(entry: ActivityEntry, args: string): ToolSummary {
    const input = inputFor(entry, args);
    const tool = entry.title.toLowerCase();
    const first = (...keys: string[]) => keys.map((key) => input[key]).find((value) => value != null);
    if (isShellTool(tool)) {
      return { kind: 'command', command: textValue(first('command', 'cmd') ?? fallbackCommand(args)).trim() };
    }
    if (/^(read|write|edit)$/.test(tool)) {
      const lineRange = first('line_range', 'lineRange', 'lines');
      const offset = first('offset');
      const limit = first('limit', 'length', 'num_lines', 'numLines');
      const rangeParts = lineRange != null ? [`lines ${textValue(lineRange)}`] : offset != null ? [`offset ${textValue(offset)}`] : [];
      if (limit != null) rangeParts.push(`limit ${textValue(limit)}`);
      const range = rangeParts.join(' · ');
      return {
        kind: 'file',
        path: textValue(first('path', 'file_path', 'filePath') ?? 'unknown path'),
        range,
        oldText: textValue(first('oldText', 'old_text', 'old_string', 'old')),
        newText: textValue(first('newText', 'new_text', 'new_string', 'new'))
      };
    }
    if (/^(grep|find|ls|glob)$/.test(tool)) {
      return {
        kind: 'search',
        pattern: textValue(first('pattern', 'query', 'name') ?? ''),
        path: textValue(first('path', 'file_path', 'directory', 'cwd') ?? '')
      };
    }
    if (/^(companion_ask_user|jar_ask)$/.test(tool)) {
      const raw = first('questions', 'question', 'prompt');
      const label = (item: unknown) =>
        item && typeof item === 'object' && 'question' in item ? textValue(item.question) : textValue(item);
      const questions = Array.isArray(raw) ? raw.map(label) : raw == null ? [] : [label(raw)];
      return { kind: 'questions', questions };
    }
    const values = Object.entries(input).slice(0, 8).map(([key, value]) => ({
      key,
      value: textValue(value).replace(/\s+/g, ' ').slice(0, 120)
    }));
    if (!values.length && args.trim()) {
      return { kind: 'values', values: [{ key: 'arguments', value: args.replace(/[{}"]/g, '').replace(/\s+/g, ' ').slice(0, 160) }] };
    }
    return { kind: 'values', values };
  }

  const lineCount = (text: string) => text.split('\n').length;

  /** "Thought for 12s" once reasoning ends; the next feed entry marks when it stopped. */
  function thoughtLabel(entry: ActivityEntry, next?: ActivityEntry) {
    const duration = next ? next.at - entry.at : 0;
    const ms = Math.max(0, duration);
    if (ms < 2000) return t('session.detail.thought');
    if (ms < 60000) return t('session.detail.thought.seconds', { n: Math.round(ms / 1000) });
    return t('session.detail.thought.minutes', { m: Math.floor(ms / 60000), s: Math.floor((ms % 60000) / 1000) });
  }

  /** Latest readable line of a streaming thought, stripped of markdown syntax. */
  function lastThoughtLine(text: string) {
    const line = text.split('\n').map(part => part.trim()).filter(Boolean).at(-1) ?? '';
    return line.replace(/^[#>*\-\d.)\s]+/, '').replace(/[*_`]+/g, '').slice(-160);
  }

  type Tab = 'activity' | 'files' | 'changes';

  const id = $derived(page.params.id ?? '');
  const session = $derived(companion.session(id));
  const ended = $derived(session?.status === 'ended');
  /** Why this console may not open/resume/terminate sessions right now, or null when it may. */
  const capabilityReason = $derived(sessionCapabilityReason({ sessionsCreate: companion.sessionsCreate, allowHeadlessSessions: companion.allowHeadlessSessions, remote: companion.remote }));
  const backgroundShells = $derived(session?.backgroundWork?.shells ?? []);
  const backgroundAgents = $derived(session?.backgroundWork?.agents ?? []);
  const backgroundItems = $derived([
    ...backgroundShells.map(item => ({ ...item, kind: 'Shell' as const, icon: 'activity' as const })),
    ...backgroundAgents.map(item => ({ ...item, kind: 'Subagent' as const, icon: 'brain' as const }))
  ]);
  const isBackgroundActive = (item: { state?: string }) => item.state === undefined || ['running', 'working', 'queued'].includes(item.state);
  const activeBackgroundItems = $derived(backgroundItems.filter(isBackgroundActive));
  const finishedBackgroundItems = $derived(backgroundItems.filter(item => !isBackgroundActive(item)));
  const tasks = $derived(session?.tasks ?? []);
  const taskParents = $derived(new Set(tasks.flatMap(task => task.parentId ? [task.parentId] : [])));
  const taskLeaves = $derived(tasks.filter(task => !taskParents.has(task.id)));
  const completedTasks = $derived(taskLeaves.filter(task => task.status === 'completed').length);
  const taskLabels = $derived({ pending: t('session.detail.task.pending'), in_progress: t('session.detail.task.inprogress'), completed: t('session.detail.task.completed') } as const);
  const readOnly = $derived(Boolean(session?.readOnly || session?.automationId));
  const feed = $derived(companion.activity[id] ?? []);
  /** Uploads use HTTP, not the live socket; only a deliberate disconnect/revocation blocks them. */
  const uploadBlocked = $derived(companion.connection === 'disconnected' || companion.connection === 'revoked');
  const asks = $derived(companion.asks[id] ?? []);
  const files = $derived(companion.files[id] ?? []);
  let preview = $state<PreviewTarget | null>(null);
  const showPreview = (target: PreviewTarget) => { preview = target; };
  const previewError = (message: string) => toasts.show(message, 'error', 7000);
  async function previewFileList() {
    const sessionId = id;
    await companion.refreshFiles(sessionId);
    return companion.files[sessionId] ?? [];
  }
  beforeNavigate(() => { preview = null; });
  let fileFilter = $state('');
  const filteredFiles = $derived(files.filter(file => file.name.toLocaleLowerCase().includes(fileFilter.trim().toLocaleLowerCase())));
  const diff = $derived(companion.diffs[id]);

  /**
   * Model, thinking effort and permission mode: the three things this console can change on a live
   * session. Each one sends a command with its own correlation id and waits for `command.result`;
   * the value that took effect is never guessed here — it comes back in the session snapshot.
   */
  const models = $derived(session?.availableModels ?? []);
  const modelGroups = $derived(groupModelsByProvider(models));
  /**
   * The snapshot's model as a picker value, or `''` when the list cannot name it. The command takes
   * `provider/id`; when the provider is unknown an unambiguous id is the daemon's own fallback.
   */
  const sessionModelValue = $derived.by(() => {
    const current = session?.mainModel;
    if (!current) return '';
    const provider = session?.mainModelProvider;
    if (provider && models.some(model => model.provider === provider && model.id === current)) return provider + '/' + current;
    if (models.some(model => model.id === current)) return modelIdentifier(models.filter(model => model.id === current)[0]);
    return '';
  });
  const sessionEffortValue = $derived(session?.effort ?? '');
  /** What the pickers show. Mirrors the snapshot, and reverts to it when the session refuses. */
  let pickedModel = $state('');
  let pickedEffort = $state('');
  /** The one command in flight, by correlation id: the bridge refuses a change while it is working. */
  let pendingCommand = $state('');
  let commandError = $state('');
  let permissionMenu = $state<HTMLDetailsElement | null>(null);
  let modelMenu = $state<HTMLDetailsElement | null>(null);
  let modelSearch = $state<HTMLInputElement | null>(null);
  /** What the model picker's search box holds. Cleared every time the picker opens. */
  let modelQuery = $state('');
  /** The providers whose group is expanded. The one in use starts open; the rest stay shut. */
  let openProviders = $state<string[]>([]);
  const defaultOpen = $derived(
    defaultOpenProviders(modelGroups, { provider: session?.mainModelProvider, id: session?.mainModel })
  );
  const visibleGroups = $derived(filterModelGroups(modelGroups, modelQuery));
  /** What the chip says: the choice while one is pending, the snapshot's name otherwise. */
  const pickedModelName = $derived(
    models.find((model) => modelIdentifier(model) === pickedModel)?.name ?? session?.mainModel ?? ''
  );

  /**
   * Opening the picker resets it: no leftover query, and only the provider in use expanded — the
   * list can hold 500 models, so every group open would bury the model the session is running.
   */
  function openModelMenu(open: boolean) {
    if (!open) return;
    modelQuery = '';
    openProviders = [...defaultOpen];
    void tick().then(() => modelSearch?.focus());
  }

  /** A group the user opened or closed by hand. While searching the groups follow the matches. */
  function toggleProvider(provider: string, open: boolean) {
    if (modelQuery.trim()) return;
    openProviders = open
      ? [...openProviders.filter((name) => name !== provider), provider]
      : openProviders.filter((name) => name !== provider);
  }

  const controlsBlocked = $derived(Boolean(pendingCommand) || readOnly || ended || companion.connection !== 'online');
  $effect(() => { pickedModel = sessionModelValue; });
  $effect(() => { pickedEffort = sessionEffortValue; });

  /**
   * Send one control command. `requestId` is minted per send and travels in the envelope, where the
   * daemon hands it to the bridge; a shorter or repeated id would get no receipt at all.
   */
  function sendControlCommand(command: Record<string, unknown>): boolean {
    commandError = '';
    if (pendingCommand) return false;
    const requestId = newRequestId();
    if (!companion.send(id, command, requestId)) {
      commandError = t('session.detail.controls.offline');
      return false;
    }
    pendingCommand = requestId;
    return true;
  }

  function chooseModel(value: string) {
    pickedModel = value;
    const model = models.find(candidate => modelIdentifier(candidate) === value);
    if (!model) return;
    modelMenu?.removeAttribute('open');
    sendControlCommand(modelSelectCommand(model));
  }

  function chooseEffort(level: string) {
    pickedEffort = level;
    sendControlCommand(thinkingLevelCommand(level as ThinkingLevel));
  }

  function choosePermission(mode: PermissionMode) {
    permissionMenu?.removeAttribute('open');
    sendControlCommand(permissionModeCommand(mode));
  }

  /**
   * The receipt for the command in flight: accepted closes the menu and leaves no error (the
   * snapshot refresh states the new value); rejected keeps the control open and shows the daemon's
   * message verbatim, because that text names the actual reason.
   */
  $effect(() => {
    const requestId = pendingCommand;
    if (!requestId) return;
    const receipt = companion.receipts[requestId];
    if (!receipt) return;
    companion.clearReceipt(requestId);
    const outcome = receiptOutcome(receipt);
    pendingCommand = '';
    if (outcome.done) {
      permissionMenu?.removeAttribute('open');
      return;
    }
    commandError = outcome.error || t('session.detail.controls.rejected');
    pickedModel = sessionModelValue;
    pickedEffort = sessionEffortValue;
  });

  let tab = $state<Tab>('activity');
  let prompt = $state('');
  let slashIndex = $state(0);
  let slashDismissed = $state(false);
  const slashMatches = $derived.by(() => !readOnly && !ended && mode === 'auto' && !slashDismissed ? matchingSlashCommands(prompt, session?.commands ?? []) : []);
  const activeSlashIndex = $derived(Math.min(slashIndex, Math.max(0, slashMatches.length - 1)));
  function chooseSlash(name: string) {
    prompt = '/' + name + ' ';
    slashDismissed = false;
    void tick().then(() => { promptEl?.focus(); autosize(); });
  }
  let steer = $state(false);
  /** Message held while the agent is busy. One slot: see the commit message for why. */
  let queued = $state<{ text: string } | null>(null);
  const agentBusy = $derived(session?.status === 'active' && !steer);

  /**
   * Whether this console may stop the turn that is running.
   *
   * The command is `abort` and it already exists end to end: the daemon forwards browser commands
   * as an opaque pipe (`forward_browser_command`) and the bridge answers `abort` with the session's
   * own abort (`src/bridge.ts`). What was missing was the control, not the contract.
   *
   * Gated on `active` because that is the only state where stopping means something: on an idle
   * session the same frame asks to abort a turn that does not exist, and the button becomes a
   * decoration that sometimes fires. Gated on `readOnly` because `companion.send` refuses every
   * command but the ask answers for a spectator, so offering it would promise what the transport
   * drops.
   */
  const canStop = $derived(session?.status === 'active' && !readOnly);

  /**
   * Bringing this session back.
   *
   * The daemon decides what is possible and answers an `outcome` per attempt (see
   * `server/src/main.rs` `reactivate_session`), so this holds one answer and draws it — it never
   * predicts the result from the status. Offered locally always and on a device too: the daemon
   * answers 403 `headless_disabled` when the switch is off, and that sentence is the explanation.
   */
  let reactivateState = $state<ReactivateState | null>(null);
  let reactivating = $state(false);
  /**
   * The dialog timeout the headless warning names. `/api/settings` is admin-only, so a device gets
   * `null` and the notice names the setting instead of a number it cannot read.
   */
  let dialogTimeoutSeconds = $state<number | null>(null);
  /** A plain flag, not state: an `$effect` that retried on a null would refetch forever. */
  let dialogTimeoutAsked = false;
  $effect(() => {
    if (dialogTimeoutAsked || !companion.isAdmin) return;
    dialogTimeoutAsked = true;
    void companion
      .getSettings()
      .then((response) => { dialogTimeoutSeconds = Number(response.settings?.dialogTimeoutSeconds ?? 600); })
      .catch(() => { /* Unknown stays unknown: the notice says so. */ });
  });

  async function runReactivate(terminate = false) {
    if (reactivating) return;
    reactivating = true;
    try {
      const answer = await companion.request<ReactivateAnswer>(reactivatePath(id), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(reactivateBody(terminate))
      });
      reactivateState = reactivateAnswerState(answer);
    } catch (error) {
      // A refusal is an answer too: 403/404/409/502 all carry an outcome this panel draws,
      // including the daemon's own sentence.
      reactivateState = reactivateErrorState(error);
    } finally {
      reactivating = false;
    }
  }
  /**
   * Stopping a session the daemon manages itself (`POST /api/sessions/{id}/terminate`). The
   * control exists only when the snapshot says `managed: true`; the confirmation names the
   * session and the daemon's own sentence is drawn verbatim on refusal.
   */
  let terminateConfirm = $state(false);
  let terminateState = $state<TerminateState | null>(null);
  let terminating = $state(false);

  async function runTerminate() {
    if (terminating) return;
    terminating = true;
    try {
      const answer = await companion.request<TerminateAnswer>(terminatePath(id), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({})
      });
      terminateConfirm = false;
      terminateState = terminateAnswerState(answer);
    } catch (error) {
      terminateConfirm = false;
      terminateState = terminateErrorState(error);
    } finally {
      terminating = false;
    }
  }
  /**
   * Handing a daemon-managed session back to the local TUI (`POST /api/sessions/{id}/handoff`).
   * Local console only — a device is answered 403 — and only for a session the snapshot says the
   * daemon manages. It stops the headless process, so it asks first; on success the command to
   * paste and the directory are drawn with a copy button.
   */
  let handoffConfirm = $state(false);
  let handoffState = $state<HandoffState | null>(null);
  let handingOff = $state(false);
  let handoffCopied = $state(false);

  async function runHandoff() {
    if (handingOff) return;
    handingOff = true;
    try {
      const answer = await companion.request<HandoffAnswer>(handoffPath(id), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({})
      });
      handoffConfirm = false;
      handoffCopied = false;
      handoffState = handoffAnswerState(answer);
    } catch (error) {
      handoffConfirm = false;
      handoffState = handoffErrorState(error);
    } finally {
      handingOff = false;
    }
  }

  async function copyHandoffCommand() {
    const command = handoffState?.command ?? '';
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      handoffCopied = true;
    } catch {
      handoffCopied = false;
    }
  }
  let mode = $state<'auto' | 'plan'>('auto');

  /**
   * Who may reach this session from a device.
   *
   * Both ACL routes live on the daemon's local surface (`local_router` in `server/src/main.rs`), so
   * a paired device would only be answered 404. The control is therefore hidden there, on the same
   * gate the other local-console controls use — `isAdmin` is `!remote`.
   */
  const aclAvailable = $derived(companion.isAdmin);
  let aclDialog = $state<HTMLDialogElement | null>(null);
  let aclLoading = $state(false);
  let aclSaving = $state(false);
  /** The last answer, normalised. Null until the dialog has read the grant. */
  let aclView = $state<SessionAclView | null>(null);
  let aclError = $state<SessionAclErrorState | null>(null);
  /** The draft the form edits; it is reseeded from every answer, so a save round-trips exactly. */
  let aclMode = $state<SessionAclMode>('all');
  let aclSelected = $state<string[]>([]);
  let aclSaved = $state(false);
  /** The line under the form describes the draft, so an unsaved edit is never called saved. */
  const aclSummary = $derived(sessionAclSummary({ mode: aclMode, deviceIds: aclSelected, devices: aclView?.devices ?? [] }));
  const aclConsoleOnly = $derived(aclMode === 'selected' && aclSelected.length === 0);
  const aclRevoked = $derived(aclView ? sessionAclRevokedMessage(aclView) : null);

  function applyAcl(view: SessionAclView) {
    aclView = view;
    aclMode = view.mode;
    aclSelected = [...view.deviceIds];
  }

  function resetAcl() {
    aclView = null;
    aclError = null;
    aclSaved = false;
    aclSelected = [];
    aclMode = 'all';
  }

  function openAcl() {
    menuEl?.removeAttribute('open');
    resetAcl();
    aclDialog?.showModal();
    void loadAcl();
  }

  async function loadAcl() {
    aclLoading = true;
    aclError = null;
    try {
      applyAcl(sessionAclView(await companion.request<SessionDevicesAnswer>(sessionDevicesPath(id))));
    } catch (error) {
      aclError = sessionAclErrorState(error);
    } finally {
      aclLoading = false;
    }
  }

  async function saveAcl() {
    if (aclSaving) return;
    aclSaving = true;
    aclError = null;
    try {
      const answer = await companion.request<SessionDevicesAnswer>(sessionDevicesPath(id), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(sessionAclBody(aclMode, aclSelected))
      });
      // The answer carries the stored grant and any device that lost access, so the dialog is
      // redrawn from it instead of from what the form happened to send.
      applyAcl(sessionAclView(answer));
      aclSaved = true;
    } catch (error) {
      aclError = sessionAclErrorState(error);
    } finally {
      aclSaving = false;
    }
  }

  function chooseAclMode(next: SessionAclMode) {
    aclMode = next;
    aclSaved = false;
  }

  function toggleAclDevice(deviceId: string, allowed: boolean) {
    aclSelected = allowed
      ? [...aclSelected.filter((existing) => existing !== deviceId), deviceId]
      : aclSelected.filter((existing) => existing !== deviceId);
    aclSaved = false;
  }
  let menuEl = $state<HTMLDetailsElement | null>(null);
  let staged = $state(false);
  let infoOpen = $state(false);
  let askOpen = $state(false);
  let backgroundDialog = $state<HTMLDialogElement | null>(null);
  let backgroundOpen = $state(false);
  let backgroundNow = $state(Date.now());
  let backgroundTab = $state<'active' | 'finished'>('active');
  const shownBackgroundItems = $derived(backgroundTab === 'active' ? activeBackgroundItems : finishedBackgroundItems);
  let selectedBackgroundKey = $state<{ kind: 'Shell' | 'Subagent'; id: string } | null>(null);
  const selectedBackgroundItem = $derived(backgroundItems.find(item => item.kind === selectedBackgroundKey?.kind && item.id === selectedBackgroundKey?.id));
  $effect(() => {
    if (companion.connection !== 'online') return;
    backgroundNow = Date.now();
    if (!backgroundOpen) return;
    const timer = setInterval(() => { backgroundNow = Date.now(); }, 1000);
    return () => clearInterval(timer);
  });
  let taskDialog = $state<HTMLDialogElement | null>(null);
  function openBackground() {
    menuEl?.removeAttribute('open');
    backgroundOpen = true;
    backgroundDialog?.showModal();
  }
  function openTasks() {
    menuEl?.removeAttribute('open');
    taskDialog?.showModal();
  }
  function focusSessionMenu() { menuEl?.querySelector<HTMLElement>('summary')?.focus(); }
  const backgroundStatus = (item: { id: string; state?: string }, fallback: string) => item.state ?? fallback;
  const backgroundKindLabel = (kind: 'Shell' | 'Subagent') => (kind === 'Shell' ? t('session.detail.bg.kind.shell') : t('session.detail.bg.kind.subagent'));
  type DraftAttachment = { key: number; sessionId: string; file: File; preview: string; previewUnavailable?: boolean; status: 'uploading' | 'ready' | 'error'; error: string; uploaded?: TempFile };
  let attachmentKey = 0;
  let draftGeneration = 0;
  let disposed = false;
  let attachments = $state<DraftAttachment[]>([]);
  const uploading = $derived(attachments.filter((attachment) => attachment.status === 'uploading').length);
  const invalidAttachments = $derived(attachments.some((attachment) => attachment.status === 'error'));
  let diffFilter = $state('');
  let selectedDiffPath = $state('');
  const changedFiles = $derived(splitChangedFiles(diff?.text ?? '', diff?.files));
  const shownChangedFiles = $derived(filterChangedFiles(changedFiles, diffFilter));
  const selectedDiffFile = $derived(shownChangedFiles.find(file => file.path === selectedDiffPath) ?? shownChangedFiles[0]);
  const selectedDiffIndex = $derived(shownChangedFiles.findIndex(file => file === selectedDiffFile));

  function releasePreviews(items = attachments) {
    for (const item of items) if (item.preview) URL.revokeObjectURL(item.preview);
  }
  onDestroy(() => { disposed = true; releasePreviews(); });

  function updateAttachment(key: number, patch: Partial<DraftAttachment>) {
    attachments = attachments.map((item) => item.key === key ? { ...item, ...patch } : item);
  }

  function markPreviewUnavailable(key: number) {
    const item = attachments.find((attachment) => attachment.key === key);
    if (!item?.preview) return;
    URL.revokeObjectURL(item.preview);
    updateAttachment(key, { preview: '', previewUnavailable: true });
  }

  function detachAttachment(key: number) {
    const item = attachments.find((attachment) => attachment.key === key);
    if (!item || item.status === 'uploading') return;
    releasePreviews([item]);
    attachments = attachments.filter((attachment) => attachment.key !== key);
  }
  let dragging = $state(false);
  let follow = $state(true);
  let unseen = $state(0);
  let feedEl = $state<HTMLDivElement | null>(null);
  let fileInput = $state<HTMLInputElement | null>(null);
  let promptEl = $state<HTMLTextAreaElement | null>(null);

  // Voice input: the mic button is painted only while the daemon reports the model installed;
  // the transcript lands in the draft at the caret and is never sent on its own.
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
    const element = promptEl;
    const next = insertTranscript(prompt, text, element?.selectionStart ?? null, element?.selectionEnd ?? null);
    prompt = next.text;
    void tick().then(() => {
      if (!promptEl) return;
      promptEl.focus();
      promptEl.setSelectionRange(next.caret, next.caret);
      autosize();
    });
  }

  onDestroy(() => {
    stopVoiceTicker();
    voiceCapture?.cancel();
    voiceCapture = null;
  });

  // Polled while the view is open: a model installed later in another terminal makes the
  // button appear on the next refresh; until then the button is not painted at all.
  $effect(() => {
    void refreshVoiceStatus();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refreshVoiceStatus(); }, 30_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void refreshVoiceStatus(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  });

  // Escape cancels a take wherever the focus is (the mic button holds it while recording).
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

  // Reset per-session UI state when navigating between sessions.
  let lastId = '';
  $effect(() => {
    if (id === lastId) return;
    lastId = id;
    tab = 'activity';
    prompt = '';
    mode = 'auto';
    steer = false;
    releasePreviews();
    attachments = [];
    draftGeneration += 1;
    diffFilter = '';
    staged = false;
    pendingCommand = '';
    commandError = '';
    permissionMenu?.removeAttribute('open');
    modelMenu?.removeAttribute('open');
    modelQuery = '';
    backgroundDialog?.close();
    taskDialog?.close();
    aclDialog?.close();
    resetAcl();
    infoOpen = false;
    follow = true;
    unseen = 0;
    if (session && !ended && !readOnly) void companion.refreshFiles(id).catch(() => {});
    void companion.loadActivity(id).catch(() => {});
  });

  // A real end/unshare invalidates uploads; an ordinary outage preserves drafts.
  $effect(() => {
    if (!ended && (session || companion.connection !== 'online')) return;
    if (!attachments.length) return;
    releasePreviews();
    attachments = [];
    draftGeneration += 1;
    toasts.show(t('session.detail.attachments.cleared'), 'info');
  });

  // Follow the newest activity unless the reader scrolled up.
  let lastLength = 0;
  $effect(() => {
    const length = feed.length + (feed.at(-1)?.body.length ?? 0);
    if (length === lastLength) return;
    lastLength = length;
    if (follow) void tick().then(pin);
    else unseen += 1;
    // Marks depend on layout, so they are measured after the new nodes exist.
    void tick().then(measureUserMarks);
  });

  // Layout changes (an ask card appearing, the composer growing, rotation) shrink the
  // feed; keep it pinned to the newest entry while following.
  $effect(() => {
    const element = feedEl;
    const hasEntries = feed.length > 0; // re-observe once the list replaces the empty state
    if (!element || !hasEntries) return;
    const observer = new ResizeObserver(() => {
      if (follow) pin();
    });
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  });

  // Scroll events arrive a frame late. One caused by our own pinning can land after the
  // layout changed again, so it must not be mistaken for the reader scrolling up.
  let pinnedTop = -1;

  function pin() {
    if (!feedEl) return;
    feedEl.scrollTop = feedEl.scrollHeight;
    pinnedTop = feedEl.scrollTop;
  }

  // Reference marks for the reader's own messages, drawn on the scrollbar rail.
  // Positions come from the real layout (offsetTop / scrollHeight), not from the
  // index, so a long message occupies a proportional band - the mark shows where
  // in the transcript it is, not just how many messages precede it.
  type UserMark = { id: number; top: number; height: number; label: string };
  let userMarks = $state<UserMark[]>([]);

  function measureUserMarks() {
    const container = feedEl;
    if (!container) return;
    const total = container.scrollHeight;
    if (!total) {
      userMarks = [];
      return;
    }
    const base = container.getBoundingClientRect().top - container.scrollTop;
    const marks: UserMark[] = [];
    for (const li of container.querySelectorAll<HTMLElement>('li.line.user[data-feed-id]')) {
      const rect = li.getBoundingClientRect();
      const top = rect.top - base;
      // A minimum band so a one-line message is still visible on a long session.
      const height = Math.max(rect.height, total * 0.004);
      marks.push({
        id: Number(li.dataset.feedId),
        top: Math.min(100, (top / total) * 100),
        height: Math.min(100, (height / total) * 100),
        label: li.querySelector('.speaker')?.textContent?.trim().slice(0, 60) ?? ''
      });
    }
    userMarks = marks;
  }

  function scrollToEntry(entryId: number) {
    const container = feedEl;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(`li.line[data-feed-id="${entryId}"]`);
    if (!target) return;
    // Scrolling up off the bottom must release the follow lock, or the next
    // incoming message pins the view back to the end.
    follow = false;
    target.scrollIntoView({ block: 'center' });
  }

  // First render of a session: the feed element exists but no length change has
  // fired yet, so measure once it is mounted.
  $effect(() => {
    if (!feedEl) return;
    void tick().then(measureUserMarks);
  });

  // Loading older activity, and the height to restore after prepending.
  let loadingOlder = $state(false);
  let olderError = $state(false);

  /**
   * What cancels a walking chain: **the reader has gone back down to the newest entry, or the
   * feed is gone** - never "the scroll position moved".
   *
   * `follow` is that latch already: it is set by a real gesture toward the bottom (and by Jump to
   * latest) and cleared by scrolling up. A positional test such as `scrollTop < 160` would be
   * wrong, because prepending pushes the reading position down by the height of the new block;
   * after the first page the reader is no longer near the top in raw pixels, and the chain would
   * cancel itself on the measurement of its own work.
   */
  function olderChainCancelled(container: HTMLDivElement | null): boolean {
    return follow || feedEl !== container;
  }

  /**
   * Page Up / Page Down, for the reader whose focus is in the composer.
   *
   * The feed is focusable (`tabindex="0"`, WCAG 2.1.1) and the browser scrolls it when it holds
   * the focus, but the composer takes the focus on open, so those keys moved the textarea and the
   * feed stood still while the wheel worked. `feed-keys.ts` decides; this only supplies the state.
   */
  function onFeedKey(event: KeyboardEvent) {
    const element = feedEl;
    if (!element) return;
    const active = document.activeElement;
    const decision = pageKeyDecision({
      pressed: event.key,
      focusInFeed: active === element,
      focusInComposer: active === promptEl,
      // The honest test for "the composer needs this key itself": it can scroll on its own.
      composerScrollable: promptEl !== null && promptEl.scrollHeight > promptEl.clientHeight + 1,
      dialogOpen: element.closest('dialog[open]') !== null || document.querySelector('dialog[open]') !== null,
      scrollTop: element.scrollTop,
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight
    });
    if (!decision.handled) return;
    event.preventDefault();
    element.scrollTop = decision.top;
  }

  function onFeedScroll() {
    if (!feedEl) return;
    if (feedEl.scrollTop === pinnedTop) return;
    pinnedTop = -1;
    follow = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 48;
    if (follow) unseen = 0;
    // Near the top: ask for older pages. The chain decides how many one gesture may
    // fetch, and the guard inside the store means a flick cannot drain the log;
    // `loadingOlder` keeps the indicator honest without blocking a second request the
    // store would reject anyway.
    if (feedEl.scrollTop < 160) void loadOlder();
  }

  async function loadOlder() {
    if (loadingOlder || !companion.hasOlderActivity(id)) return;
    loadingOlder = true;
    olderError = false;
    // A prepend pushes everything down by the height of what was added. Measure
    // before and after, then restore the reader's position - otherwise the text
    // they were reading jumps out from under them. There is no anchor element to
    // scrollIntoView: the feed re-renders as one list.
    //
    // Measured around the whole chain, not per page: one gesture restores the
    // position once, so the reader is not thrown around between pages.
    const container = feedEl;
    const before = container ? container.scrollHeight : 0;
    try {
      // One gesture, up to three pages: the chain stops when the daemon says there
      // is nothing older, when a page produced nothing, or when the reader left.
      const fetched = await backfill({
        hasMore: () => companion.hasOlderActivity(id),
        loadOne: () => companion.loadOlderActivity(id),
        cancelled: () => olderChainCancelled(container),
        // One page per gesture. The window is 300 entries, so three pages would bring 150 and
        // discard 150 at the other end: the scroll would move by tens of thousands of pixels in
        // one step. One page of 50 slides; three jump. Raise it only with a measurement.
        maxPages: 1
      });
      // An empty chain that was not cancelled is a fetch that produced nothing while
      // the daemon still said more existed: worth showing, and not retried.
      if (fetched === 0 && !olderChainCancelled(container) && companion.hasOlderActivity(id)) olderError = true;
      await tick();
      if (!container) return;
      const after = container.scrollHeight;
      if (after > before) container.scrollTop += after - before;
    } catch {
      olderError = true;
    } finally {
      loadingOlder = false;
    }
  }

  function jumpToLatest() {
    follow = true;
    unseen = 0;
    pin();
  }

  function selectTab(next: Tab) {
    if (readOnly && next !== 'activity') return;
    if (menuEl) menuEl.open = false;
    tab = next;
    if (next === 'files') void companion.refreshFiles(id).catch(() => {});
    if (next === 'changes') loadDiff();
  }

  function menuKey(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    if (modelMenu?.open) {
      event.preventDefault();
      modelMenu.open = false;
      modelMenu.querySelector<HTMLElement>('summary')?.focus();
      return;
    }
    if (permissionMenu?.open) {
      event.preventDefault();
      permissionMenu.open = false;
      permissionMenu.querySelector<HTMLElement>('summary')?.focus();
      return;
    }
    if (!menuEl?.open) return;
    event.preventDefault();
    menuEl.open = false;
    menuEl.querySelector('summary')?.focus();
  }

  function closeMenuOutside(event: PointerEvent) {
    const target = event.target as Node | null;
    if (menuEl?.open && !menuEl.contains(target)) menuEl.open = false;
    if (permissionMenu?.open && !permissionMenu.contains(target)) permissionMenu.open = false;
    if (modelMenu?.open && !modelMenu.contains(target)) modelMenu.open = false;
  }

  // Reflow an existing draft on rotation or when returning from an accessory panel.
  $effect(() => {
    const element = promptEl;
    if (!element) return;
    let width = -1;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      autosize();
    });
    observer.observe(element);
    autosize();
    return () => observer.disconnect();
  });

  function submit() {
    const uploaded = attachments.flatMap((attachment) => attachment.status === 'ready' && attachment.uploaded ? [attachment.uploaded] : []);
    const text = attachmentPrompt(prompt, uploaded);
    if (readOnly || ended || uploading || invalidAttachments || (mode === 'auto' && !text)) return;
    // Holding the message instead of dropping it is the whole point: typing while
    // the agent answers used to either interrupt it or lose the text.
    if (agentBusy && queued) {
      toasts.show(t('session.detail.queue.full'), 'error');
      return;
    }
    if (agentBusy) {
      queued = { text };
      prompt = '';
      releasePreviews();
      attachments = [];
      void tick().then(autosize);
      return;
    }
    const sent = mode === 'plan'
      ? companion.send(id, { type: 'plan', text })
      : companion.prompt(id, text, steer && session?.status === 'active');
    if (!sent) {
      toasts.show(t('session.detail.notconnected'), 'error');
      return;
    }
    if (mode === 'plan') toasts.show(t('session.detail.planning'), 'success');
    prompt = '';
    releasePreviews();
    attachments = [];
    steer = false;
    follow = true;
    tab = 'activity';
    void tick().then(autosize);
  }

  // When the turn ends, the held message goes out on its own. If it stayed held
  // the user would have to remember it exists, which is how a queue becomes a
  // silent trash can.
  let wasBusy = false;
  $effect(() => {
    const busy = session?.status === 'active';
    if (wasBusy && !busy && queued) {
      const text = queued.text;
      queued = null;
      if (!companion.prompt(id, text, false)) {
        queued = { text };
        toasts.show(t('session.detail.notconnected'), 'error');
      }
    }
    wasBusy = busy;
  });

  /**
   * Alt+ArrowUp: take the queued message back into the composer.
   *
   * It was Alt+ArrowLeft, which is "back" in Firefox and several Linux window
   * managers — Ricardo reported the arrows not working, and that is why: the
   * browser consumed the gesture before it reached us. ArrowLeft also collides
   * with moving the caret inside the textarea. ArrowUp does neither.
   */
  function recallQueued(event: KeyboardEvent) {
    if (!queued) return false;
    if (!event.altKey || event.key !== 'ArrowUp') return false;
    event.preventDefault();
    prompt = queued.text;
    queued = null;
    void tick().then(() => { promptEl?.focus(); autosize(); });
    return true;
  }

  function onComposerKey(event: KeyboardEvent) {
    if (recallQueued(event)) return;
    if (slashMatches.length && !event.isComposing) {
      if (event.key === 'Escape') { event.preventDefault(); slashDismissed = true; return; }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        slashIndex = (activeSlashIndex + (event.key === 'ArrowDown' ? 1 : -1) + slashMatches.length) % slashMatches.length;
        document.getElementById('slash-option-' + slashIndex)?.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault(); chooseSlash(slashMatches[activeSlashIndex].name); return;
      }
    }
    // Esc stops the turn, but only after the slash picker above has had its chance: closing a
    // suggestion list must never abort the agent's work.
    //
    // This is a shortcut, NOT a second net. It sends the same frame as the Stop control, over the
    // same socket, so when the daemon is unreachable the two die together. The stop that survives a
    // dead bridge is the terminal's own Esc, which never passes through here -- it lives in the TUI,
    // outside this console. Said plainly because it was briefly believed otherwise: a note that
    // claims independence this code does not have is worse than no note.
    if (event.key === 'Escape' && !event.isComposing && canStop) {
      event.preventDefault();
      stopTurn();
      return;
    }
    // Desktop: Enter sends, Shift+Enter adds a line. Touch keyboards keep Enter as newline.
    const touch = matchMedia('(pointer: coarse)').matches;
    if (event.key === 'Enter' && !event.isComposing && ((!touch && !event.shiftKey) || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  }

  /**
   * Stop the running turn, as Esc does in the terminal.
   *
   * The bridge calls the session's own abort, so this is the same stop the TUI performs and not a
   * kill of the process: Pi finishes the turn it is in and reports it. Nothing is sent while the
   * socket is down, and the control is disabled in that state instead of failing quietly.
   */
  function stopTurn() {
    if (!canStop) return;
    companion.send(id, { type: 'abort' });
  }

  function autosize() {
    if (!promptEl) return;
    promptEl.style.height = 'auto';
    promptEl.style.height = Math.min(promptEl.scrollHeight, Math.max(80, Math.min(180, innerHeight * 0.24))) + 'px';
  }

  function loadDiff(nextStaged = staged, worktree = diff?.worktree) {
    if (readOnly || ended) return;
    staged = nextStaged;
    diffFilter = '';
    if (!companion.requestDiff(id, nextStaged, worktree)) toasts.show(t('session.detail.notconnected.toast'), 'error');
  }

  async function uploadFiles(list: FileList | File[] | null | undefined) {
    if (!list || readOnly || ended) return;
    const targetSession = id;
    const generation = draftGeneration;
    const picker = fileInput;
    const items: DraftAttachment[] = Array.from(list).map((file) => ({ key: ++attachmentKey, sessionId: targetSession, file, preview: '', status: 'uploading', error: '' }));
    attachments = [...attachments, ...items];
    let policyError = '';
    try { await companion.refreshUploadPolicy(); }
    catch (error) { policyError = errorMessage(error); }
    for (const item of items) {
      if (disposed || id !== targetSession || generation !== draftGeneration) continue;
      // Uploads are plain HTTP and do not need the live socket. On phones the file picker
      // backgrounds the page, so the socket is often still reconnecting when the picker
      // returns; only a deliberate disconnect or revoked access blocks attaching.
      const error = policyError || validateAttachment(item.file, companion.uploadPolicy) || (uploadBlocked ? 'Reconnect to your workspace before attaching files.' : '');
      if (error) { updateAttachment(item.key, { status: 'error', error }); continue; }
      try {
        if (canPreviewAttachment(item.file)) updateAttachment(item.key, { preview: URL.createObjectURL(item.file) });
        if (canPreviewAttachment(item.file) && typeof createImageBitmap === 'function') {
          try { const bitmap = await createImageBitmap(item.file); bitmap.close(); }
          catch { throw new Error('This image could not be read. Choose a valid image file and try again.'); }
        }
        if (disposed || id !== targetSession || generation !== draftGeneration) continue;
        const uploaded = await companion.upload(targetSession, item.file);
        if (!disposed && id === targetSession && generation === draftGeneration) updateAttachment(item.key, { status: 'ready', uploaded });
      } catch (error) {
        if (!disposed && id === targetSession && generation === draftGeneration) updateAttachment(item.key, { status: 'error', error: errorMessage(error) });
      }
    }
    if (picker && id === targetSession && generation === draftGeneration) picker.value = '';
  }

  let downloading = $state<string[]>([]);
  async function download(file: import('#lib/types.ts').TempFile) {
    downloading = [...downloading, file.id];
    try { await companion.downloadFile(id, file); }
    catch (error) { toasts.show(errorMessage(error), 'error'); }
    finally { downloading = downloading.filter(fileId => fileId !== file.id); }
  }

  async function remove(fileId: string, name: string) {
    const targetSession = id;
    try {
      await companion.removeFile(targetSession, fileId);
      if (id !== targetSession || disposed) return;
      for (const item of attachments.filter((attachment) => attachment.uploaded?.id === fileId)) detachAttachment(item.key);
      toasts.show(t('session.detail.removed', { name }));
    } catch (error) {
      if (id === targetSession && !disposed) toasts.show(errorMessage(error), 'error');
    }
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    dragging = false;
    void uploadFiles(event.dataTransfer?.files);
  }

  // Shell-style line prefixes for the activity transcript.
  const glyph: Record<ActivityEntry['kind'], string> = {
    assistant: '│',
    thinking: '∴',
    tool: '$',
    lifecycle: '·',
    error: '!',
    user: '❯'
  };

  const diffStats = $derived({ add: changedFiles.reduce((total, file) => total + file.additions, 0), del: changedFiles.reduce((total, file) => total + file.deletions, 0), files: changedFiles.length });
$effect(() => { $langStore; });
</script>

<svelte:window onkeydown={(event) => { onFeedKey(event); if (!recallQueued(event)) menuKey(event); }} onpointerdown={closeMenuOutside} />
<svelte:head><title>{session ? sessionTitle(session) : t('session.detail.title')} · Gentle Companion</title></svelte:head>

{#if !session}
  <div class="page">
    <div class="card empty">
      <span class="empty-icon"><Icon name="sessions" /></span>
      {#if companion.connection !== 'online'}
        <h2>{t('session.detail.waiting')}</h2>
        <p>{t('session.detail.waiting.body')}</p>
      {:else}
        <h2>{t('session.detail.notfound')}</h2>
        <p>{t('session.detail.notfound.body', { remote: companion.remote ? ' or your computer stopped sharing it' : '' })}</p>
      {/if}
      <a class="btn btn-sm" href="/sessions"><Icon name="back" size={16} />{t('session.detail.all')}</a>
    </div>
  </div>
{:else}
  <div class="detail" class:reviewing={tab === 'changes'}>
    <header class="head">
      <a class="btn btn-ghost btn-icon" href="/sessions" aria-label={t('session.detail.all')}><Icon name="back" /></a>
      <h1 class="title">
        <button aria-expanded={infoOpen} aria-controls="session-info" aria-label={t('session.detail.info') + ': ' + sessionTitle(session) + '. ' + t('session.detail.status') + ': ' + statusLabel(session.status)} title={t('session.detail.info')} onclick={() => (infoOpen = !infoOpen)}>
          <span class="dot {session.status} session-dot" aria-hidden="true"></span>
          <span>{sessionTitle(session)}</span>
          <Icon name="chevron" size={16} class="caret" />
        </button>
      </h1>
      {#if asks.length}
        <button class="badge count ask-count" onclick={() => (askOpen = true)} aria-label={asks.length + ' ' + (asks.length === 1 ? t('session.detail.question') : t('session.detail.questions')) + ' waiting, open'}>
          {asks.length}
        </button>
      {/if}
      <details class="session-menu" bind:this={menuEl}>
        <summary class="btn btn-ghost btn-icon" aria-label={t('session.detail.options.aria')} title={t('session.detail.options.aria')}><Icon name="more" /></summary>
        <div class="menu-actions">
          {#if !readOnly}
            <button type="button" class="btn btn-ghost" onclick={() => selectTab('files')}><Icon name="folder" size={16} />{t('session.detail.files')}{#if files.length}<span class="badge count quiet">{files.length}</span>{/if}</button>
            <button type="button" class="btn btn-ghost" onclick={() => selectTab('changes')}><Icon name="diff" size={16} />{t('session.detail.changes')}{#if diffStats.files}<span class="badge count quiet">{diffStats.files}</span>{/if}</button>
          {/if}
          <button type="button" class="btn btn-ghost" onclick={openBackground} aria-haspopup="dialog"><Icon name="activity" size={16} />{t('session.detail.background')}<span class="badge count quiet">{activeBackgroundItems.length}</span></button>
          <button type="button" class="btn btn-ghost" onclick={openTasks} aria-haspopup="dialog"><Icon name="plan" size={16} />{t('session.detail.tasks')}<span class="badge count quiet">{completedTasks}/{taskLeaves.length}</span></button>
          {#if aclAvailable}
            <!-- Who may reach this session from a device. Local console only: the ACL routes live on
                 the daemon's local surface, and a device asking for them is answered 404. -->
            <button type="button" class="btn btn-ghost" onclick={openAcl} aria-haspopup="dialog"><Icon name="devices" size={16} />{t('session.acl.title')}</button>
          {/if}
          <ArchiveSession {session} redirect />
          {#if !ended}<p>{t('session.detail.archive.note')}</p>{/if}
          {#if session.managed === true}
            <!-- A session the daemon spawned itself (a headless resume). The snapshot flag is the
                 only evidence allowed here: nothing is inferred from a status, a pid or a name.
                 Stopping it is POST /api/sessions/{id}/terminate; it kills a process, so it asks
                 first and the daemon's sentence is drawn verbatim on refusal. -->
            {#if terminateConfirm}
              <p class="reactivate-confirm" role="alert">
                {t('session.terminate.confirm', { session: sessionTitle(session) })}
              </p>
              <div class="reactivate-buttons">
                <button type="button" class="btn btn-primary" disabled={terminating || capabilityReason !== null} onclick={() => void runTerminate()}>
                  <Icon name="stop" size={16} /><span>{t('session.reactivate.managed.end')}</span>
                </button>
                <button type="button" class="btn" disabled={terminating} onclick={() => (terminateConfirm = false)}>
                  <Icon name="close" size={16} /><span>{t('session.reactivate.terminate.cancel')}</span>
                </button>
              </div>
            {:else}
              <button
                type="button"
                class="btn btn-ghost"
                disabled={terminating || capabilityReason !== null}
                aria-label={t('session.reactivate.managed.end.aria', { session: sessionTitle(session) })}
                onclick={() => { terminateState = null; terminateConfirm = true; }}>
                <Icon name="stop" size={16} />{t('session.reactivate.managed.end')}
              </button>
            {/if}
            {#if capabilityReason}
              <p class="reactivate-message notice" role="status">{t(CAPABILITY_REASON_KEY[capabilityReason])}</p>
            {/if}
            {#if terminateState && (terminateState.phase === 'notice' || terminateState.phase === 'error')}
              <p class="reactivate-message {terminateState.phase}" role={terminateState.phase === 'error' ? 'alert' : 'status'}>
                <span>{t(terminateState.messageKey)}</span>
                {#if terminateState.detail}<span class="reactivate-detail">{terminateState.detail}</span>{/if}
              </p>
            {/if}
          {/if}
          {#if aclAvailable && session.managed === true}
            <!-- Hand a daemon-managed session back to the local TUI: POST /api/sessions/{id}/handoff.
                 Local console only (a device is answered 403), and only for a session the snapshot
                 says the daemon manages. It stops the headless process, so it asks first. -->
            {#if handoffConfirm}
              <p class="reactivate-confirm" role="alert">
                {t('session.handoff.confirm', { session: sessionTitle(session) })}
              </p>
              <div class="reactivate-buttons">
                <button type="button" class="btn btn-primary" disabled={handingOff || capabilityReason !== null} onclick={() => void runHandoff()}>
                  <Icon name="monitor" size={16} /><span>{t('session.handoff.confirm.action')}</span>
                </button>
                <button type="button" class="btn" disabled={handingOff} onclick={() => (handoffConfirm = false)}>
                  <Icon name="close" size={16} /><span>{t('session.handoff.confirm.cancel')}</span>
                </button>
              </div>
            {:else}
              <button
                type="button"
                class="btn btn-ghost"
                disabled={handingOff || capabilityReason !== null}
                aria-label={t('session.handoff.aria', { session: sessionTitle(session) })}
                onclick={() => { handoffState = null; handoffCopied = false; handoffConfirm = true; }}>
                <Icon name="monitor" size={16} />{t('session.handoff.action')}
              </button>
            {/if}
          {/if}
          {#if handoffState}
            <!-- The result lives outside the managed gate on purpose: an accepted handoff clears
                 `managed` in the snapshot, and the command to paste has to stay on screen after.
                 The `handed_off` state is only reachable with a command (`handoff.ts`). -->
            <div class="reactivate-message {handoffState.phase === 'error' ? 'error' : handoffState.phase === 'handed' ? 'handed' : 'notice'}" role={handoffState.phase === 'error' ? 'alert' : 'status'}>
              <span>{t(handoffState.messageKey)}</span>
              {#if handoffState.phase === 'handed'}
                {#if handoffState.cwd}
                  <span class="handoff-label">{t('session.handoff.handed.cwd')}</span>
                  <code class="handoff-value">{handoffState.cwd}</code>
                {/if}
                <span class="handoff-label">{t('session.handoff.handed.command')}</span>
                <div class="handoff-row">
                  <code class="handoff-value">{handoffState.command}</code>
                  <button type="button" class="btn" onclick={() => void copyHandoffCommand()}>
                    <Icon name="copy" size={16} /><span>{handoffCopied ? t('session.handoff.copied') : t('session.handoff.copy')}</span>
                  </button>
                </div>
                <span class="handoff-note">{t('session.handoff.handed.instructions')}</span>
              {:else if handoffState.detail}
                <span class="reactivate-detail">{handoffState.detail}</span>
              {/if}
            </div>
          {/if}
        </div>
      </details>
    </header>

    <div class="info chips" id="session-info" hidden={!infoOpen}>
      <span class="chip"><span class="dot {session.status}" aria-hidden="true"></span><span>{t('session.detail.status')} {statusLabel(session.status)}</span></span>
      <span class="chip mono" title={session.cwd}><Icon name="folder" size={13} /><span>{prettyPath(session.cwd)}</span></span>
      {#if modelGroups.length}
        <details class="chip-menu model-menu" bind:this={modelMenu} ontoggle={(event) => openModelMenu(event.currentTarget.open)}>
          <summary class="chip" title={t('session.detail.model.aria')} aria-label={pickedModelName ? t('session.detail.model.current', { model: pickedModelName }) : t('session.detail.model.pick')}>
            <Icon name="sparkle" size={13} />
            <span>{pickedModelName || t('session.detail.model.pick')}</span>
          </summary>
          <div class="chip-menu-body model-menu-body" role="group" aria-label={t('session.detail.model.list')}>
            <input class="model-search" type="search" bind:this={modelSearch} bind:value={modelQuery} placeholder={t('session.detail.model.search')} aria-label={t('session.detail.model.search')} />
            {#each visibleGroups as group (group.provider)}
              <details
                class="model-group"
                open={modelQuery.trim() ? true : openProviders.includes(group.provider)}
                ontoggle={(event) => toggleProvider(group.provider, event.currentTarget.open)}
              >
                <summary aria-label={t('session.detail.model.provider', { provider: group.provider, count: group.models.length })}>
                  <span class="model-provider">{group.provider}</span>
                  <span class="model-count">{group.models.length}</span>
                </summary>
                <div class="model-group-body" role="group" aria-label={group.provider}>
                  {#each group.models as model (modelIdentifier(model))}
                    <button
                      type="button"
                      aria-pressed={modelIdentifier(model) === pickedModel}
                      aria-label={t('session.detail.model.select', { model: model.name, provider: group.provider })}
                      disabled={controlsBlocked}
                      onclick={() => chooseModel(modelIdentifier(model))}
                    >
                      <span>{model.name}</span>
                      <span class="model-id">{model.id}</span>
                      {#if modelIdentifier(model) === pickedModel}<Icon name="check" size={14} />{/if}
                    </button>
                  {/each}
                </div>
              </details>
            {:else}
              <p class="model-none" role="status">{t('session.detail.model.none')}</p>
            {/each}
          </div>
        </details>
      {:else if session.mainModel}
        <span class="chip"><Icon name="sparkle" size={13} /><span>{session.mainModel}</span></span>
      {/if}
      {#if session.effort}
        <span class="chip" title={t('session.detail.effort.aria')}>
          <Icon name="brain" size={13} />
          <select class="chip-select" aria-label={t('session.detail.effort.aria')} bind:value={pickedEffort} disabled={controlsBlocked} onchange={(event) => chooseEffort(event.currentTarget.value)}>
            {#each THINKING_LEVELS as level (level)}<option value={level}>{t('session.detail.effort.' + level)}</option>{/each}
          </select>
        </span>
      {/if}
      {#if session.permissionMode}
        {@const permission = permissionDisplay(session.permissionMode)}
        {#if permission}
          <details class="chip-menu" bind:this={permissionMenu}>
            <summary class="chip" class:on={permission.accent} title={t('session.detail.permission.aria', { mode: t(permission.labelKey) })}>
              <Icon name={permission.icon} size={13} /><span>{t(permission.labelKey)}</span>
            </summary>
            <div class="chip-menu-body" role="group" aria-label={t('session.detail.permission')}>
              {#each PERMISSION_MODES as mode (mode)}
                <button type="button" aria-pressed={mode === session.permissionMode} aria-label={t('session.detail.permission.set', { mode: t(PERMISSION_LABELS[mode]) })} disabled={controlsBlocked} onclick={() => choosePermission(mode)}>
                  <span>{t(PERMISSION_LABELS[mode])}</span>
                  {#if mode === session.permissionMode}<Icon name="check" size={14} />{/if}
                </button>
              {/each}
            </div>
          </details>
        {/if}
      {/if}
      <span class="chip" title={session.telemetry?.context?.source ? `Reported by ${session.telemetry.context.source}${ended ? ' · last session snapshot' : ''}` : 'Context usage is unavailable until Pi or an extension reports it.'}>
        <Icon name="activity" size={13} /><span>{t('session.detail.context')}{ended ? t('session.detail.lastreport') : ''}: {contextUsage(session.telemetry?.context)}</span>
      </span>
      <span class="chip">
        <span>{t('session.detail.cost')}: {estimatedCost(session.telemetry?.cost)}</span>
      </span>
      {#if companion.isAdmin}
        <span class="chip" class:on={session.remoteEnabled}>
          <Icon name="link" size={13} /><span>{session.remoteEnabled ? t('session.detail.shared') : t('session.detail.notshared')}</span>
        </span>
      {/if}
      <span class="chip"><span>{t('session.detail.started')} {relativeTime(session.connectedAt)}</span></span>
      {#if commandError}<p class="control-error" role="alert">{commandError}</p>{/if}
    </div>

    <dialog class="background-popup" bind:this={backgroundDialog} aria-labelledby="background-title" onclose={() => { backgroundOpen = false; selectedBackgroundKey = null; focusSessionMenu(); }}>
      <header><div><h2 id="background-title">{t('session.detail.background')}</h2><p>{companion.connection === 'online' ? t('session.detail.bg.online') : t('session.detail.bg.offline')}</p></div><button type="button" class="btn btn-ghost btn-icon" aria-label={t('session.detail.bg.close')} onclick={() => backgroundDialog?.close()}><Icon name="close" /></button></header>
      <nav class="background-tabs" aria-label={t('session.detail.bg.tabs')}>
        <button type="button" class:active={backgroundTab === 'active'} aria-pressed={backgroundTab === 'active'} onclick={() => backgroundTab = 'active'}>{t('session.detail.bg.tab.active')} <span>{activeBackgroundItems.length}</span></button>
        <button type="button" class:active={backgroundTab === 'finished'} aria-pressed={backgroundTab === 'finished'} onclick={() => backgroundTab = 'finished'}>{t('session.detail.bg.tab.finished')} <span>{finishedBackgroundItems.length}</span></button>
      </nav>
      {#if shownBackgroundItems.length}<ul>{#each shownBackgroundItems as item (item.kind + item.id)}<li><button type="button" class="background-item" onclick={() => selectedBackgroundKey = { kind: item.kind, id: item.id }} aria-label={t('session.detail.bg.view', { kind: backgroundKindLabel(item.kind), name: item.name })}><Icon name={item.icon} size={16} /><div><strong>{item.name}</strong><code>{item.id}</code>{#if isBackgroundActive(item)}<small class="background-elapsed" title={t('session.detail.bg.elapsed')}><Icon name="clock" size={12} />{elapsedTime(item.startedAt, backgroundNow)}{#if item.startedAt !== undefined}<span>{t('session.detail.elapsed')}</span>{/if}</small>{/if}</div><span class="background-state">{backgroundStatus(item, item.kind === 'Shell' ? 'running' : 'working')}</span></button></li>{/each}</ul>
      {:else}<p class="subtle">{backgroundTab === 'active' ? t('session.detail.bg.none.active') : t('session.detail.bg.none.finished')}</p>{/if}
      {#if selectedBackgroundItem}
        <section class="background-detail" aria-label={t('session.detail.bg.details')}>
          <header><div><h3>{t('session.detail.bg.detail.title', { kind: backgroundKindLabel(selectedBackgroundItem.kind) })}</h3><p>{t('session.detail.bg.detail.readonly')}</p></div><button type="button" class="btn btn-ghost btn-icon" aria-label={t('session.detail.bg.detail.close')} onclick={() => selectedBackgroundKey = null}><Icon name="close" /></button></header>
          <dl><dt>{t('session.detail.bg.detail.name')}</dt><dd>{selectedBackgroundItem.name}</dd><dt>{t('session.detail.bg.detail.id')}</dt><dd><code>{selectedBackgroundItem.id}</code></dd><dt>{t('session.detail.bg.detail.state')}</dt><dd>{backgroundStatus(selectedBackgroundItem, selectedBackgroundItem.kind === 'Shell' ? 'running' : 'working')}</dd><dt>{t('session.detail.bg.detail.started')}</dt><dd>{selectedBackgroundItem.startedAt ? new Date(selectedBackgroundItem.startedAt).toLocaleString() : t('session.detail.bg.detail.unknown')}</dd></dl>
        </section>
      {/if}
    </dialog>

    <dialog class="background-popup task-popup" bind:this={taskDialog} aria-labelledby="tasks-title" onclose={focusSessionMenu}>
      <header><div><h2 id="tasks-title">{t('session.detail.tasks.title')}</h2><p>{completedTasks}{t('session.detail.tasks.complete', { total: taskLeaves.length })}{#if companion.connection !== 'online'}{t('session.detail.tasks.lastreported')}{/if}</p></div><button type="button" class="btn btn-ghost btn-icon" aria-label={t('session.detail.tasks.close')} onclick={() => taskDialog?.close()}><Icon name="close" /></button></header>
      {#if tasks.length}
        <ol class="task-list" aria-label={t('session.detail.tasks.list')}>
          {#each tasks as task (task.id)}
            <li class:subtask={Boolean(task.parentId)} data-status={task.status}>
              <Icon name={task.status === 'completed' ? 'check' : task.status === 'in_progress' ? 'activity' : 'clock'} size={16} />
              <div><strong>{task.title}</strong>{#if task.status === 'in_progress' && task.activeForm}<small>{task.activeForm}</small>{/if}{#if task.details}<p>{task.details}</p>{/if}<span class="task-status">{taskLabels[task.status]}</span></div>
            </li>
          {/each}
        </ol>
      {:else}<p class="task-empty">No tracked tasks in this session. Pi Jar tasks appear automatically; other extensions can publish compatible task snapshots.</p>{/if}
    </dialog>

    <!-- Devices with access. Reads `GET /api/sessions/{id}/devices` every time it opens, so the
         form always starts from what the daemon stored, and saves one `PUT` whose answer it is
         redrawn from — including `revokedDeviceIds`, the devices this save took away. -->
    {#if aclAvailable}
      <dialog class="background-popup acl-popup" bind:this={aclDialog} aria-labelledby="acl-title" onclose={() => { resetAcl(); focusSessionMenu(); }}>
        <header>
          <div><h2 id="acl-title">{t('session.acl.title')}</h2><p>{t('session.acl.subtitle')}</p></div>
          <button type="button" class="btn btn-ghost btn-icon" aria-label={t('session.acl.close')} onclick={() => aclDialog?.close()}><Icon name="close" /></button>
        </header>
        {#if aclError}
          <!-- The daemon's own sentence, verbatim: it is the diagnosis (a 404 session, a 400 body). -->
          <p class="reactivate-message error" role="alert">
            <span>{t(aclError.messageKey)}</span>
            <span class="reactivate-detail">{aclError.detail}</span>
          </p>
        {/if}
        {#if aclLoading}
          <p class="acl-loading" role="status">{t('session.acl.loading')}</p>
        {:else if !aclView}
          <button type="button" class="btn" onclick={() => void loadAcl()}>{t('session.acl.retry')}</button>
        {:else}
          <fieldset class="acl-modes">
            <legend>{t('session.acl.mode.legend')}</legend>
            <label>
              <input type="radio" name="acl-mode" value="all" checked={aclMode === 'all'} onchange={() => chooseAclMode('all')} />
              <span><strong>{t('session.acl.mode.all')}</strong><small>{t('session.acl.mode.all.hint')}</small></span>
            </label>
            <label>
              <input type="radio" name="acl-mode" value="selected" checked={aclMode === 'selected'} onchange={() => chooseAclMode('selected')} />
              <span><strong>{t('session.acl.mode.selected')}</strong><small>{t('session.acl.mode.selected.hint')}</small></span>
            </label>
          </fieldset>
          {#if aclView.devices.length}
            <fieldset class="acl-devices" disabled={aclMode !== 'selected'}>
              <legend>{t('session.acl.devices.legend')}</legend>
              {#each aclView.devices as device (device.id)}
                <label>
                  <input type="checkbox" checked={aclSelected.includes(device.id)} aria-label={t('session.acl.device.allow', { name: device.name })} onchange={(event) => toggleAclDevice(device.id, event.currentTarget.checked)} />
                  <span>{device.name}</span>
                </label>
              {/each}
            </fieldset>
          {:else}
            <p class="acl-none">{t('session.acl.none')}</p>
          {/if}
          <!-- The line under the form describes the draft, and in the empty `selected` case it is
               the one that says plainly that only this console is left. -->
          <p class="acl-summary" class:console={aclConsoleOnly}>{t(aclSummary.key, aclSummary.params)}</p>
          {#if aclSaved || aclRevoked}
            <div class="reactivate-message notice" role="status">
              {#if aclSaved}<span>{t('session.acl.saved')}</span>{/if}
              {#if aclRevoked}<span>{t(aclRevoked.key, aclRevoked.params)}</span>{/if}
            </div>
          {/if}
          <div class="acl-actions">
            <button type="button" class="btn" onclick={() => aclDialog?.close()}>{t('session.acl.cancel')}</button>
            <button type="button" class="btn btn-primary" disabled={aclSaving || aclLoading} onclick={() => void saveAcl()}>{aclSaving ? t('session.acl.saving') : t('session.acl.save')}</button>
          </div>
        {/if}
      </dialog>
    {/if}

    {#if readOnly}<div class="composer-notice" role="status"><AutomatedSessionBadge /><p>{t('session.detail.automation.note')}</p>{#if session.automationId}<a href={'/automations/' + encodeURIComponent(session.automationId)}>{t('session.detail.automation.open')}</a>{/if}</div>{/if}

    <!-- Bringing this session back. Offered for the statuses the daemon can act on; what it can
         actually do — revive a dormant channel, or spawn a headless process, or refuse — is the
         answer below, never a prediction. -->
    {#if reactivateOffered(session.status)}
      <section class="reactivate-panel" aria-label={t('session.reactivate.title')}>
        <div class="reactivate-copy">
          <h2>{t('session.reactivate.title')}</h2>
          <p class="reactivate-hint">
            {t(reactivateHintKey(session.status))}
          </p>
          {#if headlessResume(session.status, reactivateState)}
            <!-- What a resume costs, before it happens: a spawned headless process has no TUI. -->
            {@const timeout = dialogTimeoutNotice(dialogTimeoutSeconds)}
            <div class="headless-notice" role="note">
              <strong>{t('session.reactivate.headless.title')}</strong>
              <ul>
                {#each HEADLESS_LOSS_KEYS as key (key)}<li>{t(key)}</li>{/each}
                <li>{t(timeout.key, timeout.params)}</li>
              </ul>
            </div>
          {/if}
        </div>
        <div class="reactivate-actions">
          {#if reactivateState && reactivateState.phase === 'confirm-terminate'}
            <!-- The one step that stops a running process, so it names the pid and the session. -->
            <p class="reactivate-confirm" role="alert">
              {t('session.reactivate.terminate.confirm', { pid: reactivateState.pid ?? '?', session: sessionTitle(session) })}
            </p>
            <div class="reactivate-buttons">
              <button type="button" class="btn btn-primary" disabled={reactivating} onclick={() => void runReactivate(true)}>
                <Icon name="stop" size={16} /><span>{t('session.reactivate.terminate.action')}</span>
              </button>
              <button type="button" class="btn" disabled={reactivating} onclick={() => (reactivateState = null)}>
                <Icon name="close" size={16} /><span>{t('session.reactivate.terminate.cancel')}</span>
              </button>
            </div>
          {:else}
            <div class="reactivate-buttons">
              <button
                type="button"
                class="btn btn-primary"
                disabled={reactivating || capabilityReason !== null}
                aria-busy={reactivating}
                aria-label={reactivating ? t('session.reactivate.waiting.sr') : t('session.reactivate.action')}
                onclick={() => void runReactivate(false)}>
                <Icon name="refresh" size={16} /><span>{t('session.reactivate.action')}</span>
              </button>
            </div>
          {/if}
          {#if capabilityReason}
            <p class="reactivate-message notice" role="status">{t(CAPABILITY_REASON_KEY[capabilityReason])}</p>
          {/if}
          {#if reactivateState && !reactivateSettled(reactivateState, session.status)}
            {#if reactivateState.phase === 'waiting'}
              <p class="reactivate-waiting" role="status" aria-live="polite">
                <Icon name="activity" size={16} />
                <span>{t(reactivateState.messageKey)}</span>
                {#if reactivateState.pid}<span class="mono">{t('session.reactivate.pid', { pid: reactivateState.pid })}</span>{/if}
              </p>
            {:else if reactivateState.phase === 'notice' || reactivateState.phase === 'error'}
              <p class="reactivate-message {reactivateState.phase}" role={reactivateState.phase === 'error' ? 'alert' : 'status'}>
                <span>{t(reactivateState.messageKey)}</span>
                <!-- The daemon's own sentence, verbatim: it names the field, the pid or the
                     process that refused, and rewording it would invent a different diagnosis. -->
                {#if reactivateState.detail}<span class="reactivate-detail">{reactivateState.detail}</span>{/if}
              </p>
            {/if}
          {/if}
        </div>
      </section>
    {/if}
    <section class="panel">
      {#if tab !== 'activity'}
        <header class="accessory-head">
          <button type="button" class="btn btn-ghost btn-sm" onclick={() => selectTab('activity')}><Icon name="back" size={16} />{t('session.detail.activity')}</button>
          <h2>{t(tab === 'files' ? 'session.detail.files' : 'session.detail.changes')}</h2>
          <button type="button" class="btn btn-ghost btn-icon" aria-label={t('session.detail.close')} onclick={() => selectTab('activity')}><Icon name="close" size={16} /></button>
        </header>
      {/if}
      <input bind:this={fileInput} id="file-input" hidden type="file" multiple accept={companion.uploadPolicy.allowedUploadTypes.join(',') || undefined} disabled={ended || uploadBlocked} onchange={(e) => uploadFiles((e.currentTarget as HTMLInputElement).files)} />
      <div class="body" id="panel" role="region" aria-label={tab === 'activity' ? t('session.detail.activity.aria') : tab === 'files' ? t('session.detail.files.aria') : t('session.detail.changes.aria')}>
        {#if tab === 'activity'}
          <div class="term">
            <!-- Scrollable region must be keyboard-focusable (WCAG 2.1.1). -->
            <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
            <div class="feed scroll" bind:this={feedEl} use:previewLinks={{ sessionId: id, files, loadFiles: previewFileList, onpreview: showPreview, onerror: previewError }} onscroll={onFeedScroll} tabindex="0" aria-label={t('session.detail.activity.aria')}>
              <p class="line banner" aria-label={t('session.detail.sessiondir')}><span class="glyph">~</span><span title={session.cwd}>{prettyPath(session.cwd)}</span></p>
              {#if loadingOlder}
                <p class="line dim older-note" role="status"><span class="glyph">…</span><span>{t('session.detail.activity.loadingolder')}</span></p>
              {:else if olderError}
                <p class="line dim older-note" role="status"><span class="glyph">!</span><span>{t('session.detail.activity.olderfailed')}</span></p>
              {:else if !companion.hasOlderActivity(id) && feed.length > 0}
                <p class="line dim older-note" role="status"><span class="glyph">·</span><span>{t('session.detail.activity.oldest')}</span></p>
              {/if}
              {#if feed.length === 0}
                <p class="line dim"><span class="glyph">#</span><span>{t('session.detail.activity.empty')}</span></p>
              {:else}
                <ol aria-live="polite" aria-relevant="additions">
                  {#each feed as entry, index (entry.id)}
                    {@const liveThought = entry.kind === 'thinking' && index === feed.length - 1 && session.status === 'active'}
                    <li class="line {entry.kind} {entry.status ?? ''}" class:live-thought={liveThought} id={'feed-' + entry.id} data-feed-id={entry.id}>
                      <span class="glyph" aria-hidden="true">{glyph[entry.kind]}</span>
                      <div class="line-main">
                        {#if entry.kind === 'tool'}
                          {@const parts = toolParts(entry)}
                          {@const summary = toolSummary(entry, parts.args)}
                          <div class="cmd">
                            {#if summary.kind === 'command'}
                              <b class="shell-label" title={summary.command}>{shellLabel(inputFor(entry, parts.args), entry.status)}</b>
                            {:else}
                              <b>{entry.title}</b>
                            {/if}
                            {#if entry.status === 'running'}<span class="state run">{t('session.detail.feed.running')}</span>
                            {:else if entry.status === 'ok'}<span class="state ok">{t('session.detail.feed.ok')}</span>
                            {:else if entry.status === 'error'}<span class="state err">{t('session.detail.feed.failed')}</span>{/if}
                          </div>
                          {#if summary.kind === 'command' && parts.result}
                            {@const lines = lineCount(parts.result)}
                            <details class="out" open={entry.status === 'error'}>
                              <summary>{t('session.detail.feed.fulloutput', { lines, line: lines === 1 ? t('session.detail.feed.line') : t('session.detail.feed.lines') })}</summary>
                              <pre class:error-output={entry.status === 'error'}>{parts.result}</pre>
                            </details>
                          {:else if summary.kind === 'file'}
                            <div class="tool-summary">
                              <code class="path-chip">{summary.path}</code>
                              {#if summary.range}<span class="range">{summary.range}</span>{/if}
                            </div>
                            {#if entry.title.toLowerCase() === 'edit' && (summary.oldText || summary.newText)}
                              <details class="edit-snippet">
                                <summary>{t('session.detail.feed.editsnippet')}</summary>
                                <div class="edit-pair">
                                  {#if summary.oldText}<pre class="old-snippet">{summary.oldText}</pre>{/if}
                                  {#if summary.newText}<pre class="new-snippet">{summary.newText}</pre>{/if}
                                </div>
                              </details>
                            {/if}
                          {:else if summary.kind === 'search'}
                            <div class="tool-summary">
                              {#if summary.pattern}<code class="pattern">{summary.pattern}</code>{/if}
                              {#if summary.path}<code class="path-chip">{summary.path}</code>{/if}
                            </div>
                          {:else if summary.kind === 'questions'}
                            {#if summary.questions.length}
                              <ul class="question-list">{#each summary.questions as question}<li>{question}</li>{/each}</ul>
                            {/if}
                          {:else if summary.kind === 'values' && summary.values.length}
                            <dl class="tool-values">
                              {#each summary.values as value}
                                <div><dt>{value.key}</dt><dd>{value.value}</dd></div>
                              {/each}
                            </dl>
                          {/if}
                          {#if parts.result && summary.kind !== 'command'}
                            {@const lines = lineCount(parts.result)}
                            <details class="out" open={entry.status === 'error' || lines <= 6}>
                              <summary>{t('session.detail.feed.output', { lines, line: lines === 1 ? t('session.detail.feed.line') : t('session.detail.feed.lines') })}</summary>
                              <pre class:error-output={entry.status === 'error'}>{parts.result}</pre>
                            </details>
                          {/if}
                        {:else if entry.kind === 'lifecycle'}
                          <span>{entry.title}{entry.body ? ' · ' + entry.body : ''}</span>
                        {:else if entry.kind === 'error'}
                          <pre><b>{entry.title}:</b> {entry.body}</pre>
                        {:else if entry.kind === 'thinking'}
                          <details class="thought" class:live={liveThought}>
                            <summary>
                              {#if liveThought}
                                <span class="thought-label shimmer">{t('session.detail.feed.thinking')}</span><span class="thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span>
                              {:else}
                                <span class="thought-label">{thoughtLabel(entry, feed[index + 1])}</span>
                              {/if}
                            </summary>
                            <div class="md thought-body" use:prettify={{ text: entry.body, final: !liveThought }}>{@html renderMarkdown(entry.body)}</div>
                          </details>
                          {#if liveThought && lastThoughtLine(entry.body)}
                            <p class="thought-peek" aria-hidden="true">{lastThoughtLine(entry.body)}</p>
                          {/if}
                        {:else if entry.kind === 'assistant'}
                          {@const final = entry !== feed.at(-1) || session.status !== 'active'}
                          <div class="md" use:prettify={{ text: entry.body, final }}>{@html renderMarkdown(entry.body)}</div>
                        {:else if entry.kind === 'user'}
                          <div class="speaker">You <span>{entry.title === 'You' ? 'Message' : entry.title.replace('You · ', '')}</span></div>
                          <pre class="user-message">{entry.body}</pre>
                        {:else}
                          <pre>{entry.body}</pre>
                        {/if}
                      </div>
                      <time datetime={new Date(entry.at).toISOString()}>{new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                    </li>
                  {/each}
                </ol>
              {/if}
              {#if session.status === 'active'}
                <p class="line working" role="status"><span class="glyph" aria-hidden="true">›</span><span>{t('session.detail.working')}<span class="cursor" aria-hidden="true"></span></span></p>
              {/if}
            </div>
            {#if unseen > 0 && !follow}
              <button class="btn btn-sm jump" onclick={jumpToLatest}>{t('session.detail.jump')}<Icon name="chevron" size={14} /></button>
            {/if}
            {#if userMarks.length > 0}
              <!-- Reference marks for the reader's own messages, overlaid on the
                   scrollbar rail. Not a second scrollbar: the native one stays. -->
              <div class="feed-marks" aria-hidden="true">
                {#each userMarks as mark (mark.id)}
                  <button
                    type="button"
                    class="feed-mark"
                    style="top: {mark.top}%; height: {mark.height}%"
                    tabindex="-1"
                    onclick={() => scrollToEntry(mark.id)}
                    title={mark.label}></button>
                {/each}
              </div>
            {/if}
          </div>
        {:else if tab === 'files'}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard users must be able to scroll this region) -->
          <div class="pane scroll" tabindex="0" role="region" aria-label={t('session.detail.filespane.aria')}>
            <div
              class="tile sunken dropzone"
              class:dragging
              data-dropzone
              role="group"
              aria-label={t('session.detail.upload.aria')}
              ondragenter={(e) => { e.preventDefault(); dragging = !ended; }}
              ondragover={(e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = ended ? 'none' : 'copy'; }}
              ondragleave={(e) => { if (!(e.currentTarget as Element).contains(e.relatedTarget as Node)) dragging = false; }}
              ondrop={onDrop}>
              <span class="empty-icon"><Icon name="upload" /></span>
              <strong>{uploading ? t('session.detail.uploading') : t('session.detail.share')}</strong>
              <p class="muted">{t('session.detail.share.note')}</p>
              <button type="button" class="btn-bento primary pick" class:disabled={ended} disabled={ended || uploading > 0 || uploadBlocked} onclick={() => fileInput?.click()}><Icon name="plus" size={18} />{t('session.detail.choose')}</button>
            </div>
            {#if invalidAttachments}
              <ul class="upload-errors" aria-label={t('session.detail.attachments.aria')}>{#each attachments.filter((attachment) => attachment.status === 'error') as attachment (attachment.key)}<li role="alert"><strong>{attachment.file.name}</strong>: {attachment.error}<button type="button" class="btn btn-sm" onclick={() => detachAttachment(attachment.key)}>{t('session.detail.dismiss')}</button></li>{/each}</ul>
            {/if}

            {#if files.length}
              <div class="file-filter"><label for="shared-file-filter">{t('session.detail.filter')}</label><input id="shared-file-filter" class="input" type="search" placeholder={t('session.detail.search')} bind:value={fileFilter} /><span class="muted">{t('session.detail.of', { count: filteredFiles.length })}</span></div>
              {#if !filteredFiles.length}<p class="muted" role="status">{t('session.detail.nomatch', { filter: fileFilter })}</p>{/if}
              <ul class="bento file-list">
                {#each filteredFiles as file (file.id)}
                  <li class="tile file">
                    <Icon name="file" />
                    <div class="file-main">
                      <strong title={file.name}>{file.name}</strong>
                      <span class="chips"><span class="chip" aria-label={t('session.detail.source.aria')}>{t(file.source === 'agent' ? 'session.detail.source.agent' : file.source === 'user' ? 'session.detail.source.user' : 'session.detail.source.unknown')}</span><span class="chip">{formatBytes(file.size)}</span><span class="chip">{relativeTime(file.createdAt)}</span></span>
                    </div>
                    <button class="btn" aria-label={t('session.detail.preview.aria', { name: file.name })} onclick={() => showPreview({ kind: 'file', sessionId: id, file })}><Icon name="file" size={16} />Preview</button>
                    <button class="btn" aria-label={t('session.detail.download.aria', { name: file.name })} disabled={downloading.includes(file.id)} onclick={() => download(file)}><Icon name="download" size={16} />{downloading.includes(file.id) ? 'Downloading…' : 'Download'}</button>
                    <button class="btn btn-ghost btn-icon" aria-label={t('session.detail.remove.aria', { name: file.name })} onclick={() => remove(file.id, file.name)}><Icon name="trash" size={16} /></button>
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
        {:else if tab === 'changes'}
          <div class="changes">
            <div class="changes-bar">
              <div class="segmented" role="group" aria-label={t('session.detail.changes.which')}>
                <button aria-pressed={!staged} disabled={ended} onclick={() => loadDiff(false)}>{t('session.detail.changes.draft')}</button>
                <button aria-pressed={staged} disabled={ended} onclick={() => loadDiff(true)}>{t('session.detail.changes.ready')}</button>
              </div>
              <details class="review-options">
                <summary class="btn btn-ghost" aria-label={t('session.detail.reviewoptions.aria')}><Icon name="settings" size={16} /><span>Options</span>{#if diffFilter}<span class="filter-active" aria-label={t('session.detail.filteractive.aria')}></span>{/if}</summary>
                <div class="review-options-body">
                  <p class="scope-note">{diff?.scope === 'session' ? 'Files with recorded edits in this session. Patches show their current Git changes.' : 'This Pi extension returns repository-wide changes. Reload the extension to enable session-only files.'}</p>
                  <div class="worktree-bar">
                    <label for="changes-worktree" aria-label={t('session.detail.worktree')}>{t('session.detail.worktree')}</label>
                    <select id="changes-worktree" class="input" value={diff?.worktree ?? ''} disabled={ended || !diff?.worktrees?.length} onchange={event => loadDiff(staged, event.currentTarget.value)}>
                      {#if !diff?.worktrees?.length}<option value="">{t('session.detail.sessiondir.option')}</option>{/if}
                      {#each diff?.worktrees ?? [] as tree (tree.path)}<option value={tree.path} disabled={Boolean(tree.error)}>{tree.branch} · {prettyPath(tree.path)}</option>{/each}
                    </select>
                  </div>
                  <label class="diff-filter" aria-label={t('session.detail.changefilter')}><Icon name="search" size={16} /><input class="input" type="search" placeholder={t('session.detail.changefilter.placeholder')} bind:value={diffFilter} /></label>
                  {#if diffFilter}<button class="btn btn-sm" aria-label={t('session.detail.clearfilter')} onclick={() => (diffFilter = '')}>{t('session.detail.clearfilter')}</button>{/if}
                  <p class="diff-count" aria-live="polite">{t('session.detail.diff.count', { changed: changedFiles.length, add: diffStats.add, del: diffStats.del })}</p>
                  {#if diff?.warnings?.length}<p class="diff-warning" role="status">{diff.warnings.join(' ')}</p>{/if}
                </div>
              </details>
              <button class="btn btn-ghost btn-icon refresh" aria-label={t('session.detail.refresh.aria')} onclick={() => loadDiff()} disabled={ended}><Icon name="refresh" size={16} /></button>
            </div>
            {#if shownChangedFiles.length}
              <nav class="diff-navigation" aria-label={t('session.detail.changed.aria')}>
                <label for="changes-file" class="sr-only">{t('session.detail.selectfile.aria')}</label>

                <select id="changes-file" class="input" value={selectedDiffFile?.path ?? ''} onchange={event => (selectedDiffPath = event.currentTarget.value)}>
                  {#each shownChangedFiles as file (file.id)}<option value={file.path}>{file.path}{file.isNew ? ' · New' : ''}{file.binary ? ' · Binary' : ''}</option>{/each}
                </select>
                <span class="diff-count">{selectedDiffIndex + 1} / {shownChangedFiles.length}</span>
                <button class="btn btn-icon" aria-label={t('session.detail.changed.prev')} disabled={selectedDiffIndex <= 0} onclick={() => (selectedDiffPath = shownChangedFiles[selectedDiffIndex - 1].path)}>↑</button>
                <button class="btn btn-icon" aria-label={t('session.detail.changed.next')} disabled={selectedDiffIndex >= shownChangedFiles.length - 1} onclick={() => (selectedDiffPath = shownChangedFiles[selectedDiffIndex + 1].path)}>↓</button>
              </nav>
            {/if}
            {#key `${diff?.worktree}:${staged}:${selectedDiffFile?.id}`}
            <!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard users must be able to scroll this region) -->
            <div class="diff scroll" tabindex="0" role="region" aria-label={t('session.detail.changenav')}>
              {#if !diff || diff.loading}
                <p class="subtle none">{t(ended ? 'session.detail.ended.changes' : companion.connection !== 'online' ? 'session.detail.reconnect.changes' : 'session.detail.loading.changes')}</p>
              {:else if diff.error}<p class="subtle none">Changes unavailable. {diff.error}</p>
              {:else if !changedFiles.length}<p class="subtle none">No {diff.staged ? 'staged' : 'unstaged'} changes{diff.scope === 'session' ? ' in files with recorded session edits' : ''}.</p>
              {:else if !shownChangedFiles.length}<div class="none"><p>{t('session.detail.nochanged', { filter: diffFilter })}</p><button type="button" class="btn btn-sm" aria-label={t('session.detail.clearfilter')} onclick={() => (diffFilter = '')}>{t('session.detail.clearfilter')}</button></div>
              {:else}
                {#each selectedDiffFile ? [selectedDiffFile] : [] as file (file.id)}
                  <details class="diff-file" open>
                    <summary class="diff-file-head">
                      <Icon name="chevron" size={16} class="diff-caret" />
                      <div class="diff-label"><strong><Icon name="file" size={16} /><code>{file.path}</code></strong>{#if file.oldPath && file.newPath && file.oldPath !== file.newPath}<span class="diff-rename">{t('session.detail.renamed')} <code>{file.oldPath}</code></span>{/if}</div>
                      <span class="file-change-counts">{#if file.isNew}<span class="chip new-file">{t('session.detail.new')}</span>{/if}{#if file.binary}<span class="chip">{t('session.detail.binary')}</span>{:else if file.previewUnavailable}<span class="chip">{t('session.detail.nopreview')}</span>{:else}<span class="chip plus">+{file.additions}</span><span class="chip minus">−{file.deletions}</span>{/if}</span>
                    </summary>
                    <!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard users must be able to scroll long patch lines) -->
                    <div class="diff-code scroll-x" tabindex="0" role="region" aria-label={t('session.detail.patch.aria', { path: file.path })}>
                      <pre>{#each file.lines as line, index (index)}<span class={lineClass(line)}>{line || ' '}</span>{/each}</pre>
                    </div>
                  </details>
                {/each}
              {/if}
            </div>
            {/key}
          </div>
        {/if}
      </div>

      {#if !ended && asks.length && !askOpen}
        <button type="button" class="ask-pill" onclick={() => (askOpen = true)}>
          <Icon name="question" size={16} />
          <span>Pi is waiting for your answer</span>
          <span class="badge count">{asks.length}</span>
        </button>
      {/if}

      {#if tab === 'activity'}
        <form class="composer" onsubmit={(event) => { event.preventDefault(); submit(); }}>
          {#if readOnly}
            <p class="ended"><span class="glyph">~</span>Automation controls are on the automation detail page.</p>
          {:else if ended}
            <p class="ended"><span class="glyph">!</span>Session ended. History is read-only.</p>
          {:else}
            {#if attachments.length}
              <ul class="selected-attachments" aria-label={t('session.detail.attachments.message.aria')}>
                {#each attachments as attachment (attachment.key)}
                  <li class="attachment-card" class:invalid={attachment.status === 'error'}>
                    {#if attachment.preview && attachment.status !== 'error'}<img class="attachment-preview" src={attachment.preview} alt="" onerror={() => markPreviewUnavailable(attachment.key)} />{:else}<span class="attachment-icon"><Icon name={attachment.status === 'error' ? 'alert' : 'file'} size={20} /></span>{/if}
                    <div class="attachment-copy"><strong title={attachment.file.name}>{attachment.file.name}</strong><span>{formatBytes(attachment.file.size)} · {attachment.status === 'uploading' ? 'Uploading…' : attachment.status === 'ready' ? 'Ready' : 'Not attached'}</span>{#if attachment.error}<p class="attachment-error" role="alert">{attachment.error}</p>{/if}{#if attachment.previewUnavailable && attachment.status === 'ready'}<p class="attachment-preview-note">Preview unavailable. File is still attached.</p>{/if}</div>
                    <button type="button" class="btn btn-ghost btn-icon attachment-remove" aria-label={t('session.detail.removeattach.aria', { name: attachment.file.name })} title={t('session.detail.removeattach.title')} disabled={attachment.status === 'uploading'} onclick={() => detachAttachment(attachment.key)}><Icon name="close" size={14} /></button>
                  </li>
                {/each}
              </ul>
            {/if}
            <div class="prompt-row">
              {#if slashMatches.length}<div class="slash-picker" id="slash-suggestions" role="listbox" aria-label={t('session.detail.slash.aria')}>{#each slashMatches as command, index (command.name)}<div id={'slash-option-' + index} role="option" aria-selected={index === activeSlashIndex}><button type="button" tabindex="-1" onpointerdown={event => event.preventDefault()} onclick={() => chooseSlash(command.name)}><span class="slash-command"><Icon name={command.source === 'skill' ? 'brain' : command.source === 'prompt' ? 'file' : 'lightning'} size={16} /><strong>/{command.name}</strong><span class="slash-kind">{command.source === 'prompt' ? 'Template' : command.source === 'skill' ? 'Skill' : 'Command'}</span></span>{#if command.description}<small>{command.description}</small>{/if}</button></div>{/each}</div>{/if}
              <label class="sr-only" for="prompt" aria-label={t('session.detail.message.aria')}>{t(mode === 'plan' ? 'session.detail.plan.request.aria' : 'session.detail.message.aria')}</label>
              <textarea
                id="prompt"
                rows="1"
                bind:this={promptEl}
                bind:value={prompt}
                oninput={() => { slashIndex = 0; slashDismissed = false; autosize(); }}
                aria-controls={slashMatches.length ? 'slash-suggestions' : undefined}
                aria-activedescendant={slashMatches.length ? 'slash-option-' + activeSlashIndex : undefined}
                onkeydown={onComposerKey}
                title={t('session.detail.composer.title')}
                placeholder={t(mode === 'plan' ? 'session.detail.plan.placeholder' : steer && session.status === 'active' ? 'session.detail.steer.placeholder' : 'session.detail.composer.placeholder')}></textarea>
            </div>
            {#if queued}
              <div class="composer-notice queued-note" role="status">
                <p>{t('session.detail.queue.held', { text: queued.text.length > 60 ? queued.text.slice(0, 60) + '…' : queued.text })}</p>
                <button type="button" class="btn btn-ghost btn-sm" onclick={() => { prompt = queued!.text; queued = null; void tick().then(() => { promptEl?.focus(); autosize(); }); }}>{t('session.detail.queue.edit')}</button>
                <button type="button" class="btn btn-ghost btn-sm" onclick={() => (queued = null)}>{t('session.detail.queue.drop')}</button>
              </div>
            {/if}
            <div class="composer-bar">
              <div class="mode-switch segmented" role="group" aria-label={t('session.detail.mode.aria')}>
                <button type="button" aria-pressed={mode === 'auto'} title="Send a normal prompt; does not change Pi permissions" onclick={() => (mode = 'auto')}>Auto</button>
                <button type="button" aria-pressed={mode === 'plan'} title={t('session.detail.plan.title')} onclick={() => (mode = 'plan')}><Icon name="plan" size={14} />Plan</button>
              </div>
              {#if session.status === 'active' && mode === 'auto'}
                <label class="toggle" title="Send into the turn Pi is working on instead of queueing a new prompt">
                  <input type="checkbox" bind:checked={steer} />
                  <span class="track" aria-hidden="true"></span>
                  {t('session.detail.steer')}
                </label>
              {/if}
              {#if canStop}
                <!-- Beside the trio, because that is where the reader already looks to know what the
                     next action means. Shown only while a turn runs, so it never becomes furniture
                     and never offers a stop with nothing to stop. -->
                <button
                  type="button"
                  class="btn btn-ghost btn-sm stop-turn"
                  disabled={companion.connection !== 'online'}
                  title={t('session.detail.stop.hint')}
                  aria-label={t('session.detail.stop.hint')}
                  onclick={stopTurn}
                ><Icon name="close" size={14} />{t('session.detail.stop')}</button>
              {/if}
              <div class="composer-actions">{#if voiceReady}<button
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
              </button>{/if}<button type="button" class="btn btn-ghost btn-icon attach" aria-label={t(uploading ? 'session.detail.uploading.aria' : 'session.detail.attach.aria')} title={t('session.detail.attach.aria')} disabled={uploading > 0 || uploadBlocked} onclick={() => fileInput?.click()}><Icon name="attach" size={20} /></button><button class="btn btn-primary send" aria-label={t(mode === 'plan' ? 'session.detail.send.plan' : steer && session.status === 'active' ? 'session.detail.steer.button' : 'session.detail.send.message')} disabled={companion.connection !== 'online' || uploading > 0 || invalidAttachments || (mode === 'auto' && !prompt.trim() && !attachments.some((attachment) => attachment.status === 'ready'))}>
              <Icon name="send" size={18} /><span>{t(mode === 'plan' ? !prompt.trim() && !attachments.length ? 'session.detail.plan.placeholder' : 'session.detail.send.plan' : steer && session.status === 'active' ? 'session.detail.steer.button' : 'session.detail.send.message')}</span>
            </button></div>
            </div>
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
            {#if uploading || invalidAttachments}<p class="composer-notice" role="status">{uploading ? 'Wait for attachments to finish uploading before sending.' : 'Fix or remove invalid attachments before sending.'}</p>{/if}
          {/if}
        </form>
      {/if}
    </section>
  </div>

  {#if isBridgeTarget(preview)}
    <BridgePreview target={preview} onfile={(file) => showPreview({ kind: 'file', sessionId: id, file })} onclose={() => preview = null} />
  {:else if preview}
    <ArtifactPreview target={preview} onclose={() => preview = null} />
  {/if}
  {#if !ended}
    <AskSheet sessionId={id} {asks} bind:open={askOpen} />
    <TerminalPopup sessionId={id} popups={session?.popups ?? []} />
  {/if}
{/if}

<style>
  .background-popup { width: min(520px, calc(100vw - 32px)); max-height: min(640px, calc(100dvh - 40px)); margin: auto; padding: calc(20px * var(--dens)); border: 1px solid var(--border); border-radius: 24px; color: var(--text); background: var(--surface); box-shadow: var(--clay-raised); overflow: auto; }
  .background-popup::backdrop { background: rgb(0 0 0 / 35%); }
  .background-popup header { display: flex; gap: calc(12px * var(--dens)); align-items: flex-start; justify-content: space-between; }
  .background-popup h2 { margin: 0; font-size: 1.1rem; }
  .background-popup header p { margin: calc(6px * var(--dens)) 0 0; color: var(--text-2); font-size: 0.8rem; }
  .background-popup header button { flex: none; min-width: 44px; min-height: 44px; }
  .background-popup h3 { margin: calc(20px * var(--dens)) 0 calc(8px * var(--dens)); font-size: 0.8rem; color: var(--text-2); }
  .background-popup ul { margin: 0; padding: 0; list-style: none; display: grid; gap: calc(10px * var(--dens)); }
  .background-popup li { padding: 0; border: 1px solid var(--border); border-radius: 16px; background: var(--surface-2); box-shadow: var(--clay-soft); }
  .background-item { width: 100%; display: flex; align-items: center; gap: calc(10px * var(--dens)); padding: calc(12px * var(--dens)); border: 0; border-radius: inherit; color: inherit; text-align: left; background: transparent; cursor: pointer; }
  .background-item:hover { background: var(--surface-3); }
  .background-item > div { flex: 1; min-width: 0; display: grid; gap: calc(4px * var(--dens)); }
  .background-tabs { display: flex; gap: calc(8px * var(--dens)); margin: calc(18px * var(--dens)) 0 calc(12px * var(--dens)); }
  .background-tabs button { min-height: calc(40px * var(--dens)); padding: 0 calc(14px * var(--dens)); border: 1px solid var(--border); border-radius: 999px; color: var(--text-2); background: var(--surface-2); cursor: pointer; }
  .background-tabs button.active { border-color: var(--accent-line); color: var(--accent-text); background: var(--accent-soft); }
  .background-tabs span { margin-left: calc(5px * var(--dens)); font-variant-numeric: tabular-nums; }
  .background-detail { margin-top: calc(16px * var(--dens)); padding: calc(14px * var(--dens)); border: 1px solid var(--border); border-radius: 16px; background: var(--surface-2); }
  .background-detail header { align-items: center; }
  .background-detail h3 { margin: 0; }
  .background-detail dl { display: grid; grid-template-columns: minmax(70px, auto) 1fr; gap: calc(8px * var(--dens)) calc(12px * var(--dens)); margin: calc(16px * var(--dens)) 0 0; font-size: .8rem; }
  .background-detail dt { color: var(--text-2); }
  .background-detail dd { min-width: 0; margin: 0; overflow-wrap: anywhere; }
  .background-popup strong, .background-popup code { overflow-wrap: anywhere; }
  .background-popup strong { font-size: 0.85rem; }
  .background-popup code { color: var(--text-3); font-size: 0.7rem; }
  .background-state { flex: none; font-size: 0.7rem; color: var(--accent-text); }
  .background-elapsed { display: flex; align-items: center; gap: calc(5px * var(--dens)); color: var(--text-2); font-size: .75rem; font-variant-numeric: tabular-nums; }
  .task-popup[open] { display: flex; flex-direction: column; gap: calc(18px * var(--dens)); overflow: hidden; }
  .task-popup header { flex: none; }
  .task-list { display: grid; gap: calc(10px * var(--dens)); min-height: 0; overflow: auto; margin: 0; padding: 0; list-style: none; }
  .task-list li { align-items: flex-start; }
  .task-list li.subtask { margin-left: calc(20px * var(--dens)); }
  .task-list small, .task-list p, .task-empty { margin: 0; color: var(--text-2); font-size: .8rem; line-height: 1.5; overflow-wrap: anywhere; }
  .task-empty { margin-top: calc(20px * var(--dens)); }
  .task-status { justify-self: start; padding: calc(3px * var(--dens)) calc(8px * var(--dens)); border-radius: 8px; background: var(--surface-3); color: var(--text-2); font-size: .7rem; }
  .task-list [data-status='in_progress'] { border-color: var(--accent-line); }
  .task-list [data-status='in_progress'] .task-status { background: var(--accent-soft); color: var(--accent-text); }
  .task-list [data-status='completed'] .task-status { color: var(--ok); }
  /* Who may reach this session from a device. A form, so it scrolls inside the popup and the two
     decisions stay together: the mode at the top, the checklist under it. */
  .acl-popup[open] { display: flex; flex-direction: column; gap: calc(16px * var(--dens)); }
  .acl-popup header { flex: none; }
  .acl-loading, .acl-none { margin: 0; color: var(--text-2); font-size: .84rem; }
  .acl-modes, .acl-devices { display: grid; gap: calc(8px * var(--dens)); margin: 0; padding: 0; border: 0; }
  .acl-modes legend, .acl-devices legend { padding: 0 0 calc(6px * var(--dens)); color: var(--text-2); font-size: .78rem; }
  .acl-modes label, .acl-devices label { display: flex; align-items: flex-start; gap: calc(10px * var(--dens)); min-height: 44px; padding: calc(10px * var(--dens)); border: 1px solid var(--border); border-radius: 14px; background: var(--surface-2); cursor: pointer; }
  .acl-modes input, .acl-devices input { flex: none; margin-top: 2px; accent-color: var(--accent); }
  .acl-modes span { display: grid; gap: calc(2px * var(--dens)); min-width: 0; }
  .acl-modes strong { font-size: .88rem; }
  .acl-modes small { color: var(--text-2); font-size: .76rem; line-height: 1.4; }
  .acl-devices { max-height: 34vh; overflow: auto; }
  .acl-devices:disabled { opacity: .55; cursor: not-allowed; }
  .acl-summary { margin: 0; color: var(--text-2); font-size: .8rem; }
  /* The empty allowlist takes every device away, so it is drawn as a notice, not as a footnote. */
  .acl-summary.console { padding: calc(10px * var(--dens)) calc(12px * var(--dens)); border: 1px solid var(--accent-line); border-radius: 12px; color: var(--accent-text); background: var(--accent-soft); font-size: .82rem; }
  .acl-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: calc(8px * var(--dens)); }
  .shell-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 0 1 auto !important; min-width: 0; }
  /* Fills the content area; only regions inside the panel scroll. */
  .detail {
    height: 100%;
    width: min(1180px, 100%);
    margin: 0 auto;
    padding: calc(16px * var(--dens)) calc(28px * var(--dens)) calc(20px * var(--dens));
    display: flex;
    flex-direction: column;
    gap: calc(12px * var(--dens));
    min-height: 0;
    min-width: 0;
    overflow: hidden;
  }

  .head {
    flex: none;
    display: flex;
    align-items: center;
    gap: calc(8px * var(--dens));
    min-width: 0;
  }

  .head > .btn-icon { width: 48px; min-width: 48px; min-height: 48px; border: 1px solid var(--border); border-radius: 16px; background: var(--surface-2); box-shadow: var(--clay-soft); }

  .title {
    flex: 1;
    min-width: 0;
    font-size: 1.15rem;
  }

  .title button {
    display: flex;
    align-items: center;
    gap: calc(6px * var(--dens));
    max-width: 100%;
    min-height: 48px;
    padding: 0 calc(8px * var(--dens));
    border: 0;
    border-radius: 12px;
    background: none;
    font: inherit;
    letter-spacing: inherit;
    text-align: left;
  }

  .title button:hover { background: var(--surface-2); box-shadow: var(--clay-soft); }
  .title .session-dot { flex: none; width: 10px; height: 10px; box-shadow: 0 0 0 4px var(--surface-2), var(--clay-soft); }
  .info { border: 1px solid var(--border); border-radius: 16px; background: var(--surface); box-shadow: var(--clay-pressed); }
  .info:not([hidden]) { padding: calc(10px * var(--dens)); }
  /* A picker that is still a chip: the native control keeps keyboard and screen-reader behaviour,
     and the chip keeps the panel's density. */
  .chip-select { min-width: 0; max-width: 22ch; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; font-weight: inherit; cursor: pointer; }
  .chip-select:disabled { color: var(--text-3); cursor: not-allowed; }
  .chip-menu { position: relative; }
  .chip-menu > summary { list-style: none; cursor: pointer; }
  .chip-menu > summary::-webkit-details-marker { display: none; }
  .chip-menu[open] > summary { border-color: var(--accent-line); }
  .chip-menu-body { position: absolute; z-index: 30; top: calc(100% + 6px); left: 0; width: min(230px, calc(100vw - 28px)); display: grid; gap: calc(4px * var(--dens)); padding: calc(6px * var(--dens)); border: 1px solid var(--border-strong); border-radius: 14px; background: var(--surface); box-shadow: var(--clay-raised); }
  .chip-menu-body button { display: flex; align-items: center; gap: calc(8px * var(--dens)); min-height: calc(40px * var(--dens)); padding: 0 calc(10px * var(--dens)); border: 1px solid transparent; border-radius: 10px; color: var(--text); background: transparent; font: inherit; font-size: 0.85rem; cursor: pointer; }
  .chip-menu-body button span { flex: 1; text-align: left; }
  .chip-menu-body button:hover { background: var(--surface-2); }
  .chip-menu-body button[aria-pressed='true'] { border-color: var(--accent-line); background: var(--accent-soft); color: var(--accent-text); }
  .chip-menu-body button:disabled { color: var(--text-3); cursor: not-allowed; }
  /* The model list is long, so its popover is taller and scrolls instead of running off-screen. */
  .model-menu-body { width: min(340px, calc(100vw - 28px)); max-height: min(60vh, 460px); overflow-y: auto; }
  .model-search { width: 100%; min-height: calc(34px * var(--dens)); padding: 0 calc(8px * var(--dens)); border: 1px solid var(--border); border-radius: 10px; background: var(--surface-2); color: var(--text); font: inherit; font-size: 0.82rem; }
  .model-search:focus-visible { border-color: var(--accent-line); }
  .model-group > summary { display: flex; align-items: center; gap: calc(8px * var(--dens)); min-height: calc(34px * var(--dens)); padding: 0 calc(8px * var(--dens)); border-radius: 8px; color: var(--text-2); font-size: 0.78rem; list-style: none; cursor: pointer; }
  .model-group > summary::-webkit-details-marker { display: none; }
  .model-group > summary:hover { background: var(--surface-2); }
  .model-group-body { display: grid; gap: calc(2px * var(--dens)); padding-left: calc(6px * var(--dens)); }
  .model-provider { flex: 1; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .model-count { color: var(--text-3); font-variant-numeric: tabular-nums; }
  .model-menu-body button .model-id { flex: none; color: var(--text-3); font-size: 0.72rem; }
  .model-none { margin: calc(6px * var(--dens)); color: var(--text-3); font-size: 0.8rem; }
  .control-error { flex-basis: 100%; margin: calc(2px * var(--dens)); color: var(--danger); font-size: 0.78rem; overflow-wrap: anywhere; }

  .title span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .title :global(.caret) {
    flex: none;
    color: var(--text-3);
    transition: rotate 150ms var(--ease);
  }

  .title button[aria-expanded='true'] :global(.caret) {
    rotate: 90deg;
  }

  .ask-count {
    cursor: pointer;
    min-height: 44px;
    min-width: 44px;
  }

  .info {
    flex: none;
    padding: 0 calc(4px * var(--dens));
  }

  .info[hidden] {
    display: none;
  }

  .panel {
    flex: 1 1 0;
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: calc(10px * var(--dens));
  }

  .session-menu { position: relative; flex: none; }
  .session-menu summary { display: grid; place-items: center; list-style: none; cursor: pointer; width: 48px; min-width: 48px; min-height: 48px; padding: 0; border: 1px solid var(--border); border-radius: 16px; background: var(--surface-2); box-shadow: var(--clay-soft); }
  .session-menu summary:hover { background: var(--surface-3); }
  .session-menu[open] > summary, .session-menu summary:active { box-shadow: var(--clay-pressed); }
  .session-menu summary::-webkit-details-marker { display: none; }
  .session-menu > summary::before { display: none; }
  .menu-actions {
    position: absolute;
    z-index: 30;
    top: calc(100% + 6px);
    right: 0;
    width: min(260px, calc(100vw - 28px));
    display: grid;
    gap: calc(8px * var(--dens));
    padding: calc(6px * var(--dens));
    border: 1px solid var(--border-strong);
    border-radius: 16px;
    background: var(--surface);
    box-shadow: var(--clay-raised);
  }
  .menu-actions > button { justify-content: flex-start; min-height: 44px; }
  .menu-actions p { margin: calc(2px * var(--dens)) calc(10px * var(--dens)) calc(6px * var(--dens)); color: var(--text-3); font-size: 0.75rem; }
  .accessory-head { display: flex; align-items: center; gap: calc(10px * var(--dens)); min-height: 44px; }
  .accessory-head h2 { flex: 1; margin: 0; font-size: 0.95rem; }
  .accessory-head > button { border: 1px solid var(--border); border-radius: 14px; background: var(--surface-2); box-shadow: var(--clay-soft); }

  .body {
    position: relative;
    flex: 1 1 0;
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--border);
    border-radius: var(--clay-radius);
    background: var(--surface);
    box-shadow: var(--clay-raised);
    overflow: hidden;
  }

  /* ---------- Terminal transcript ---------- */

  /* The shell follows the app theme. */
  .term,
  .composer {
    --term-bg: var(--code-bg);
    --term-line: var(--border);
    --term-text: var(--text);
    --term-dim: var(--text-3);
    --term-accent: var(--accent-text);
    --term-ok: var(--ok);
    --term-err: var(--danger);
  }

  .term {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    background: var(--term-bg);
    color: var(--term-text);
  }

  .feed {
    flex: 1;
    min-height: 0;
    padding: calc(14px * var(--dens)) calc(16px * var(--dens)) calc(18px * var(--dens));
    font-family: var(--mono);
    font-size: 0.84rem;
    line-height: 1.6;
  }

  .feed ol {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: calc(6px * var(--dens));
  }

  .line {
    display: grid;
    grid-template-columns: 1.4ch minmax(0, 1fr) auto;
    column-gap: 1ch;
    margin: 0;
  }

  .glyph {
    color: var(--term-dim);
    user-select: none;
  }

  .line-main {
    min-width: 0;
  }

  .line pre {
    margin: 0;
    font: inherit;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .line time {
    color: var(--term-dim);
    font-size: 0.72rem;
    font-variant-numeric: tabular-nums;
  }

  .banner,
  .dim,
  .lifecycle {
    color: var(--term-dim);
  }

  /* Reference marks for the reader's own messages, drawn over the scrollbar rail.
     Positioned against .term (which owns the relative box), NOT inside the
     scroller - inside, they would scroll away with the content. */
  .term {
    position: relative;
  }

  .feed-marks {
    position: absolute;
    top: 0;
    bottom: 0;
    right: 1px;
    width: 6px;
    pointer-events: none;
    z-index: 2;
  }

  .feed-mark {
    position: absolute;
    left: 0;
    width: 100%;
    padding: 0;
    border: 0;
    border-radius: 2px;
    background: var(--accent);
    opacity: 0.55;
    pointer-events: auto;
    cursor: pointer;
    transition: opacity 120ms var(--ease);
  }

  .feed-mark:hover,
  .feed-mark:focus-visible {
    opacity: 1;
    outline: none;
    box-shadow: 0 0 0 1px var(--surface);
  }

  /* Below 900px the rail is narrow and a 6px hit target would eat the scroll
     gesture, so the marks stay but stop taking clicks. */
  @media (max-width: 900px) {
    .feed-mark {
      pointer-events: none;
      opacity: 0.7;
    }
  }

  /* The older-activity note sits at the top of the feed. It must not look like
     content: it is a boundary, so it is dim, small and non-interactive. */
  .older-note {
    font-size: 0.78rem;
    opacity: 0.75;
    justify-content: center;
  }

  .banner {
    margin-bottom: calc(8px * var(--dens));
  }

  .banner .glyph {
    color: var(--term-accent);
  }

  .line.user {
    margin: 14px 0 14px clamp(0px, 4vw, 36px);
    padding: calc(14px * var(--dens)) calc(16px * var(--dens));
    border: 1px solid color-mix(in srgb, var(--term-accent) 40%, transparent);
    border-left: 4px solid var(--term-accent);
    border-radius: 14px;
    background: color-mix(in srgb, var(--term-accent) 9%, var(--term-bg));
    box-shadow: 0 2px 8px rgb(0 0 0 / 5%);
  }
  .user .glyph { color: var(--term-accent); font-weight: 700; }
  .speaker { display: flex; align-items: baseline; gap: calc(10px * var(--dens)); margin-bottom: calc(6px * var(--dens)); color: var(--term-accent); font-family: var(--sans, sans-serif); font-size: .8rem; font-weight: 700; }
  .speaker span { color: var(--term-dim); font-size: .7rem; font-weight: 400; }
  .user .user-message { color: var(--term-text); font-family: var(--sans, sans-serif); font-size: .9rem; font-weight: 400; line-height: 1.65; }
  @media(max-width: 550px) { .line.user { margin-left: calc(8px * var(--dens)); padding: calc(12px * var(--dens)) calc(10px * var(--dens)); } }

  .thinking .glyph {
    color: var(--term-dim);
  }

  .live-thought .glyph {
    color: var(--term-accent);
    animation: thought-pulse 1.6s ease-in-out infinite;
  }

  .thought-label {
    font-family: var(--sans, sans-serif);
    font-size: .8rem;
    font-weight: 600;
    letter-spacing: .01em;
  }

  /* A light sweep across the label signals live reasoning without flashing. */
  .shimmer {
    background: linear-gradient(90deg, var(--term-dim) 0%, var(--term-dim) 35%, var(--term-text) 50%, var(--term-dim) 65%, var(--term-dim) 100%);
    background-size: 250% 100%;
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
    animation: shimmer 2.2s linear infinite;
  }

  .thinking-dots {
    display: inline-flex;
    gap: calc(3px * var(--dens));
    margin-left: calc(6px * var(--dens));
    vertical-align: middle;
  }

  .thinking-dots i {
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: var(--term-accent);
    animation: dot-bounce 1.2s ease-in-out infinite;
  }

  .thinking-dots i:nth-child(2) { animation-delay: .15s; }
  .thinking-dots i:nth-child(3) { animation-delay: .3s; }

  .thought-body {
    margin-top: calc(6px * var(--dens));
    padding-left: 1.5ch;
    border-left: 2px solid var(--term-line);
    color: var(--term-dim);
    font-size: .85rem;
  }

  .thought-peek {
    margin: calc(4px * var(--dens)) 0 0;
    padding-left: 1.5ch;
    overflow: hidden;
    color: var(--term-dim);
    font-family: var(--sans, sans-serif);
    font-size: .8rem;
    font-style: italic;
    white-space: nowrap;
    text-overflow: ellipsis;
    animation: peek-in .35s ease-out;
    mask-image: linear-gradient(90deg, #000 85%, transparent);
  }

  details.thought[open] + .thought-peek { display: none; }

  @keyframes shimmer {
    from { background-position: 100% 0; }
    to { background-position: -150% 0; }
  }

  @keyframes dot-bounce {
    0%, 80%, 100% { opacity: .25; transform: translateY(0); }
    40% { opacity: 1; transform: translateY(-3px); }
  }

  @keyframes thought-pulse {
    50% { opacity: .35; }
  }

  @keyframes peek-in {
    from { opacity: 0; transform: translateY(2px); }
  }

  @media (prefers-reduced-motion: reduce) {
    .shimmer { animation: none; color: var(--term-text); background: none; }
    .thinking-dots i,
    .live-thought .glyph,
    .thought-peek { animation: none; }
  }

  .error,
  .error .glyph {
    color: var(--term-err);
  }

  .tool .glyph {
    color: var(--term-ok);
  }

  .cmd {
    display: flex;
    align-items: baseline;
    gap: 1ch;
    min-width: 0;
  }

  .cmd b {
    flex: none;
    color: var(--term-text);
  }


  .state {
    flex: none;
    font-size: 0.75rem;
  }

  .state.run {
    color: var(--term-accent);
  }

  .state.ok {
    color: var(--term-ok);
  }

  .state.err {
    color: var(--term-err);
  }
  .tool-summary {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: calc(6px * var(--dens));
    margin: calc(4px * var(--dens)) 0;
  }

  .path-chip,
  .pattern {
    max-width: 100%;
    padding: calc(3px * var(--dens)) calc(8px * var(--dens));
    border: 1px solid var(--term-line);
    border-radius: 8px;
    background: var(--term-bg);
    color: var(--term-text);
    font: 0.78rem/1.5 var(--mono);
    overflow-wrap: anywhere;
  }

  .pattern {
    color: var(--term-accent);
  }

  .range {
    color: var(--term-dim);
    font-size: 0.75rem;
  }

  .question-list {
    margin: calc(4px * var(--dens)) 0;
    padding-left: 2ch;
  }

  .tool-values {
    display: grid;
    gap: calc(3px * var(--dens));
    margin: calc(4px * var(--dens)) 0;
    font-size: 0.78rem;
  }

  .tool-values > div {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 1ch;
  }

  .tool-values dt {
    color: var(--term-dim);
  }

  .tool-values dd {
    min-width: 0;
    margin: 0;
    overflow-wrap: anywhere;
  }

  .edit-snippet {
    margin: calc(4px * var(--dens)) 0;
  }

  .edit-pair {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: calc(6px * var(--dens));
    margin: calc(4px * var(--dens)) 0 calc(4px * var(--dens)) 1.5ch;
  }

  .edit-pair pre {
    min-width: 0;
    padding: calc(6px * var(--dens)) calc(8px * var(--dens));
    border-radius: 8px;
    font-size: 0.76rem;
  }

  .old-snippet {
    background: var(--diff-del);
  }

  .new-snippet {
    background: var(--diff-add);
  }

  .error-output {
    color: var(--term-err) !important;
    border-left-color: var(--term-err) !important;
  }


  /* Collapsible tool output and thinking. */
  details.out,
  details.thought {
    margin-top: calc(2px * var(--dens));
  }

  details summary {
    width: 100%;
    min-height: 44px;
    display: flex;
    align-items: center;
    padding: calc(10px * var(--dens)) calc(12px * var(--dens));
    border-radius: 6px;
    color: var(--term-dim);
    font-size: 0.75rem;
    cursor: pointer;
    list-style: none;
  }

  details summary::-webkit-details-marker {
    display: none;
  }

  details summary::before {
    content: '▸ ';
  }

  details[open] > summary::before {
    content: '▾ ';
  }

  details summary:hover {
    color: var(--term-text);
    background: var(--surface-2);
  }

  .out > pre,
  .out > div {
    max-height: 260px;
    overflow: auto;
    margin-top: calc(4px * var(--dens));
    padding-left: 1.5ch;
    border-left: 2px solid var(--term-line);
    color: var(--term-dim);
    scrollbar-width: thin;
  }

  .out > pre,
  .out :global(pre) {
    margin: 0;
    font: inherit;
    white-space: pre;
    overflow-wrap: normal;
  }


  /* ---------- Rendered Markdown (Pi's replies) ---------- */

  .md {
    font-family: var(--font);
    font-size: 0.92rem;
    line-height: 1.6;
    overflow-wrap: anywhere;
  }

  .md :global(> :first-child) {
    margin-top: 0;
  }

  .md :global(> :last-child) {
    margin-bottom: 0;
  }

  .md :global(p),
  .md :global(ul),
  .md :global(ol),
  .md :global(blockquote),
  .md :global(table),
  .md :global(pre),
  .md :global(figure) {
    margin: 0 0 calc(10px * var(--dens));
  }

  .md :global(h1),
  .md :global(h2),
  .md :global(h3),
  .md :global(h4) {
    margin: calc(14px * var(--dens)) 0 calc(6px * var(--dens));
    font-size: 1rem;
    line-height: 1.3;
  }

  .md :global(h1) {
    font-size: 1.15rem;
  }

  .md :global(ul),
  .md :global(ol) {
    padding-left: calc(22px * var(--dens));
  }

  .md :global(a) {
    color: var(--accent-text);
  }

  .md :global(code) {
    padding: calc(1px * var(--dens)) calc(5px * var(--dens));
    border-radius: 6px;
    background: var(--surface-2);
    font-size: 0.85em;
  }

  /* Inline code naming a file or localhost server opens the bridge prompt. */
  .md :global(code.bridge-ref) {
    cursor: pointer;
    text-decoration: underline dotted;
    text-underline-offset: 3px;
    color: var(--accent-text);
  }

  .md :global(code.bridge-ref:hover),
  .md :global(code.bridge-ref:focus-visible) {
    background: var(--accent-soft, var(--surface-2));
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .md :global(pre),
  .out :global(pre) {
    overflow: auto;
    padding: calc(10px * var(--dens)) calc(12px * var(--dens));
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
    font-size: 0.8rem;
  }

  .md :global(pre code) {
    padding: 0;
    background: none;
  }

  .md :global(blockquote) {
    padding-left: calc(12px * var(--dens));
    border-left: 3px solid var(--accent-line);
    color: var(--text-2);
  }

  .md :global(table) {
    display: block;
    overflow-x: auto;
    border-collapse: collapse;
    font-size: 0.85rem;
  }

  .md :global(th),
  .md :global(td) {
    padding: calc(6px * var(--dens)) calc(10px * var(--dens));
    border: 1px solid var(--border);
  }

  .md :global(.mermaid-diagram) {
    overflow-x: auto;
    padding: calc(12px * var(--dens));
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
    text-align: center;
  }

  .md :global(.mermaid-diagram svg) {
    max-width: 100%;
    height: auto;
  }

  /* highlight.js tokens mapped to theme colors (works in both themes). */
  .term :global(.hljs-keyword),
  .term :global(.hljs-selector-tag),
  .term :global(.hljs-built_in),
  .term :global(.hljs-literal) {
    color: var(--accent-text);
  }

  .term :global(.hljs-string),
  .term :global(.hljs-attr),
  .term :global(.hljs-template-tag) {
    color: var(--ok);
  }

  .term :global(.hljs-number),
  .term :global(.hljs-symbol),
  .term :global(.hljs-variable) {
    color: var(--danger);
  }

  .term :global(.hljs-comment),
  .term :global(.hljs-quote) {
    color: var(--text-3);
    font-style: italic;
  }

  .term :global(.hljs-title),
  .term :global(.hljs-function),
  .term :global(.hljs-type),
  .term :global(.hljs-property) {
    color: var(--text);
    font-weight: 600;
  }

  .tag {
    display: inline-block;
    margin-bottom: calc(2px * var(--dens));
    padding: 0 calc(6px * var(--dens));
    border: 1px solid var(--term-line);
    border-radius: 6px;
    color: var(--term-dim);
    font-size: 0.72rem;
  }

  .working {
    margin-top: calc(6px * var(--dens));
    color: var(--term-accent);
  }

  .cursor {
    display: inline-block;
    width: 0.6em;
    height: 1.1em;
    margin-left: calc(4px * var(--dens));
    vertical-align: text-bottom;
    background: var(--term-accent);
    animation: blink 1s steps(1) infinite;
  }

  @keyframes blink {
    50% {
      opacity: 0;
    }
  }

  .jump {
    position: absolute;
    left: 50%;
    bottom: 12px;
    translate: -50% 0;
    box-shadow: var(--shadow);
  }

  /* ---------- Files / plan ---------- */

  .pane {
    flex: 1;
    min-height: 0;
    display: grid;
    align-content: start;
    gap: calc(14px * var(--dens));
    padding: calc(16px * var(--dens));
  }

  .dropzone {
    justify-items: start;
    border-style: dashed;
    border-width: 1.5px;
    transition: border-color 150ms var(--ease), background-color 150ms var(--ease);
  }

  .dropzone.dragging {
    border-color: var(--accent);
    background: var(--accent-soft);
  }

  .dropzone p {
    font-size: 0.85rem;
  }

  .pick {
    width: 100%;
    cursor: pointer;
  }

  .pick.disabled {
    opacity: 0.45;
    pointer-events: none;
  }

  .empty-icon {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent-text);
  }

  .file-filter { display: grid; gap: calc(8px * var(--dens)); margin-bottom: calc(16px * var(--dens)); }
  .file-filter label, .file-filter span { font-size: 12px; }
  .file-filter input { min-height: 44px; }
  @media (max-width: 600px) {
    .file { flex-wrap: wrap; }
    .file .file-main { flex: 1 1 calc(100% - 40px); }
    .file .chips { flex-wrap: wrap; }
    .file > .btn { min-height: 44px; }
  }

  .file-list {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .file {
    display: flex;
    align-items: center;
    gap: calc(12px * var(--dens));
    padding: calc(12px * var(--dens)) calc(8px * var(--dens)) calc(12px * var(--dens)) calc(14px * var(--dens));
    color: var(--text-3);
  }

  .file-main {
    display: grid;
    gap: calc(6px * var(--dens));
    min-width: 0;
    flex: 1;
  }

  .file-main strong {
    color: var(--text);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .none {
    padding: calc(16px * var(--dens)) calc(20px * var(--dens));
    font-size: 0.9rem;
  }

  /* ---------- Changes ---------- */

  .changes {
    flex: 1 1 0;
    min-height: 0;
    min-width: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .changes-bar {
    flex: none;
    display: flex;
    align-items: center;
    gap: calc(6px * var(--dens));
    padding: calc(6px * var(--dens)) calc(10px * var(--dens));
    border-bottom: 1px solid var(--border);
  }
  .changes-bar .segmented { min-width: 0; }
  .changes-bar .segmented button { padding-inline: 10px; min-height: 44px; }
  .review-options { position: static; }
  .review-options > summary { list-style: none; min-height: 44px; padding-inline: 10px; }
  .review-options > summary::-webkit-details-marker { display: none; }
  .review-options > summary::before { display: none; }
  .review-options[open] > summary { background: var(--accent-soft); }
  .review-options-body { position: absolute; top: 62px; right: 8px; left: 8px; z-index: 5; display: grid; gap: calc(12px * var(--dens)); max-height: min(420px, 55dvh); overflow: auto; padding: calc(16px * var(--dens)); border: 1px solid var(--border-strong); border-radius: 16px; background: var(--surface); box-shadow: var(--clay-raised); }
  .scope-note, .diff-warning { margin: 0; color: var(--text-2); font-size: .75rem; line-height: 1.5; }
  .diff-warning { color: var(--warning, var(--text-2)); }
  .filter-active { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }

  .refresh {
    margin-left: auto;
  }

  .plus { color: var(--ok); }
  .minus { color: var(--danger); }

  .diff {
    flex: 1 1 0;
    min-height: 0;
    min-width: 0;
    background: var(--code-bg);
  }

  .worktree-bar { display: grid; gap: calc(6px * var(--dens)); min-width: 0; }
  .worktree-bar label { color: var(--text-2); font-size: 0.75rem; }
  .worktree-bar select { width: 100%; min-width: 0; min-height: 44px; }
  .new-file { color: var(--accent-text); }
  .diff-filter { display: flex; align-items: center; gap: calc(8px * var(--dens)); flex: 1; min-width: 0; }
  .diff-filter input { width: 100%; min-width: 0; min-height: 44px; }
  .diff-count { flex: none; color: var(--text-3); font-size: 0.75rem; }
  .diff-navigation { display: flex; align-items: center; gap: calc(6px * var(--dens)); padding: calc(8px * var(--dens)) calc(12px * var(--dens)); border-bottom: 1px solid var(--border); }
  .diff-navigation select { flex: 1; width: 0; min-width: 0; min-height: 44px; }
  .diff-navigation button { flex: none; min-width: 44px; min-height: 44px; }
  .diff-file { margin: calc(12px * var(--dens)); min-width: 0; overflow: hidden; border: 1px solid var(--border-strong); border-top: 3px solid var(--accent-line); border-radius: 16px; background: var(--surface); box-shadow: var(--clay-soft); }
  .diff-file + .diff-file { margin-top: calc(20px * var(--dens)); }
  .diff-file-head { display: flex; align-items: center; gap: calc(12px * var(--dens)); min-height: 48px; padding: calc(12px * var(--dens)); border-bottom: 2px solid var(--border-strong); background: var(--surface-2); box-shadow: var(--clay-pressed); cursor: pointer; list-style: none; }
  .diff-file-head::-webkit-details-marker { display: none; }
  .diff-file-head:hover { background: var(--surface-3); }
  .diff-file[open] :global(.diff-caret) { rotate: 90deg; }
  .diff-label { flex: 1; min-width: 0; }
  .diff-label strong { display: flex; align-items: center; gap: calc(8px * var(--dens)); font-size: 0.85rem; }
  .diff-label strong :global(svg) { flex: none; color: var(--accent-text); }
  .diff-file-head code { overflow-wrap: anywhere; white-space: normal; }
  .diff-rename { display: block; margin-top: calc(4px * var(--dens)); color: var(--text-3); font-size: 0.75rem; }
  .file-change-counts { display: flex; gap: calc(6px * var(--dens)); flex: none; }
  .diff-code { min-width: 0; }
  .diff pre { margin: 0; padding: calc(10px * var(--dens)) 0; width: max-content; min-width: 100%; font-size: 0.8rem; line-height: 1.55; }

  .diff pre > span {
    display: block;
    padding: 0 calc(20px * var(--dens));
    white-space: pre;
  }

  .diff .add {
    background: var(--diff-add);
    color: var(--ok);
  }

  .diff .del {
    background: var(--diff-del);
    color: var(--danger);
  }

  .diff .hunk {
    color: var(--accent-text);
  }

  .diff .file-header {
    color: var(--text);
    font-weight: 700;
  }

  .composer {
    flex: none;
    min-width: 0;
    display: grid;
    gap: calc(6px * var(--dens));
    padding: calc(8px * var(--dens));
    border: 1px solid var(--term-line);
    border-radius: 18px;
    /* The PANEL stays --surface. Ricardo corrected the target: "No decía todo
       el panel, el panel está bien, ¿no es posible que solo sea el cuadro donde
       se introduce el texto?" - the tint belongs to the field below, not here. */
    background: var(--surface);
    box-shadow: var(--clay-soft);
  }
  .composer:focus-within {
    border-color: var(--accent-line);
    box-shadow: var(--clay-soft), 0 0 0 2px var(--accent-soft);
  }
  .ask-pill {
    display: flex;
    align-items: center;
    gap: calc(10px * var(--dens));
    min-height: 44px;
    padding: 0 calc(14px * var(--dens));
    border: 1px solid var(--accent-line);
    border-radius: 14px;
    background: var(--accent-soft);
    color: var(--accent-text);
    font-weight: 600;
    text-align: left;
  }
  .ask-pill span:first-of-type { flex: 1; }
  .prompt-row { display: flex; min-width: 0; position: relative; }
  .slash-picker { position: absolute; bottom: calc(100% + 12px); left: 0; right: 0; max-height: min(330px, 40dvh); overflow: auto; background: var(--surface); border: 1px solid var(--border-strong); border-radius: 18px; box-shadow: var(--clay-raised); z-index: 10; padding: calc(7px * var(--dens)); }
  .slash-picker button { display: grid; gap: calc(5px * var(--dens)); width: 100%; padding: calc(12px * var(--dens)); min-height: 44px; text-align: left; background: transparent; border: 0; border-radius: 12px; color: var(--text); }
  .slash-picker [aria-selected='true'] button, .slash-picker button:hover { background: var(--accent-soft); }
  .slash-command { display: flex; align-items: center; gap: calc(8px * var(--dens)); font-size: .8rem; } .slash-command :global(svg) { color: var(--accent-text); }
  .slash-kind { margin-left: auto; font-size: .64rem; color: var(--text-2); background: var(--surface-2); padding: calc(3px * var(--dens)) calc(7px * var(--dens)); border-radius: 7px; }
  .slash-picker small { color: var(--text-2); font-size: .73rem; line-height: 1.5; overflow-wrap: anywhere; }
  .prompt-row textarea {
    flex: 1;
    min-width: 0;
    min-height: 42px;
    max-height: min(180px, 24dvh);
    padding: calc(10px * var(--dens));
    /* Ricardo: the field, not the panel. It used to be `transparent`, so the
       field and the panel were one shape and there was no box to see - the
       reason "no se distingue el cuadro de entrada".

       The tinted surface now does the work in the light theme. In dark it could
       not: measured dE against the panel is 11.7 for pure black, and going
       darker is impossible, so no background change can separate them further -
       contrast ratio (1.19:1) cannot express the difference and neither can a
       darker fill.

       So the dark field gets a border instead. #7d5874 measures 3.52:1 against
       the #000000 field and 2.95:1 against the #20161e panel, which is the
       WCAG 1.4.11 threshold for a non-text component boundary. The light theme
       keeps borderless because its tint already separates (dE 15.2). */
    background: var(--field-bg);
    border: 1px solid transparent;
    border-radius: 12px;
    color: var(--term-text);
    caret-color: var(--term-accent);
    font: 1rem/1.4 var(--font);
    resize: none;
    overflow-y: auto;
    outline: none;
  }

  :global([data-theme='dark']) .prompt-row textarea {
    /* Was a fixed #7d5874: a purple-pink that read as rose in every dark theme, whatever its
       accent. Derived from the theme's own strong border lifted toward its text so it still
       clears the 3:1 component boundary on the dark field and the panel, in every catalogue and
       custom palette. */
    border-color: color-mix(in srgb, var(--border-strong) 60%, var(--text));
  }
  .prompt-row textarea::placeholder { color: var(--term-dim); }
  .composer-bar { display: flex; align-items: center; gap: calc(8px * var(--dens)); min-width: 0; }
  .mic.recording { color: var(--danger); }
  .mic-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--danger); flex: none; }
  .voice-status { display: flex; align-items: center; gap: calc(6px * var(--dens)); flex-wrap: wrap; }
  .voice-status .mic-dot { animation: mic-pulse 1s ease-in-out infinite; }
  .voice-error { color: var(--danger); }
  .voice-error-detail { color: var(--text-2); }
  @keyframes mic-pulse { 50% { opacity: 0.35; } }
  .mode-switch { padding: calc(2px * var(--dens)); border-radius: 12px; }
  .mode-switch button { display: flex; align-items: center; gap: calc(4px * var(--dens)); min-width: 44px; min-height: 44px; padding: 0 calc(10px * var(--dens)); font-size: 0.8rem; }
  .composer-actions { display: flex; align-items: center; gap: calc(8px * var(--dens)); margin-left: auto; }
  .attach { flex: none; width: 48px; min-width: 48px; min-height: 48px; padding: 0; border: 1px solid var(--border); border-radius: 14px; background: var(--surface-2); box-shadow: var(--clay-soft); }
  .send { width: auto; flex: none; min-height: 48px; gap: calc(8px * var(--dens)); padding: 0 calc(16px * var(--dens)); border-radius: 14px; font-weight: 700; }
  .selected-attachments { display: flex; gap: calc(8px * var(--dens)); min-width: 0; max-height: 144px; margin: 0; padding: calc(4px * var(--dens)) calc(2px * var(--dens)); overflow: auto; list-style: none; }
  .attachment-card { display: flex; align-items: flex-start; gap: calc(8px * var(--dens)); flex: 0 0 230px; min-width: 0; padding: calc(8px * var(--dens)); border: 1px solid var(--border); border-radius: 14px; background: var(--surface-2); box-shadow: var(--clay-soft); }
  .attachment-card.invalid { border-color: var(--danger); background: var(--danger-soft); }
  .attachment-preview, .attachment-icon { flex: none; width: 42px; height: 42px; border-radius: 10px; object-fit: cover; background: var(--surface); }
  .attachment-icon { display: grid; place-items: center; color: var(--accent-text); }
  .attachment-copy { flex: 1; min-width: 0; display: grid; gap: calc(3px * var(--dens)); }
  .attachment-copy strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.78rem; }
  .attachment-copy > span { color: var(--text-3); font-size: 0.7rem; }
  .attachment-error { margin: 0; color: var(--danger); font-size: 0.75rem; overflow-wrap: anywhere; }
  .attachment-preview-note { margin: 0; color: var(--text-2); font-size: 0.75rem; }
  .attachment-remove { flex: none; min-width: 44px; min-height: 44px; width: 44px; padding: 0; border-radius: 12px; background: var(--surface); box-shadow: var(--clay-soft); }
  .composer-notice { margin: 0; padding: 0 calc(6px * var(--dens)); color: var(--text-2); font-size: 0.75rem; }

  /* Bringing a session back. A tile above the feed: it is the only control on a session with
     nothing live, and its answer is read before the feed starts. */
  .reactivate-panel { display: grid; gap: calc(14px * var(--dens)); padding: calc(16px * var(--dens)); border: 1px solid var(--border-strong); border-radius: 18px; background: var(--surface); box-shadow: var(--clay-soft); }
  .reactivate-copy { display: grid; gap: calc(8px * var(--dens)); }
  .reactivate-copy h2 { margin: 0; font-size: 0.98rem; }
  .reactivate-hint { margin: 0; color: var(--text-2); font-size: 0.84rem; }
  .headless-notice { display: grid; gap: calc(6px * var(--dens)); padding: calc(10px * var(--dens)) calc(12px * var(--dens)); border: 1px solid var(--border-strong); border-radius: 12px; background: var(--surface-2); font-size: 0.82rem; }
  .headless-notice ul { margin: 0; padding-left: calc(18px * var(--dens)); color: var(--text-2); display: grid; gap: calc(3px * var(--dens)); }
  .reactivate-actions { display: grid; gap: calc(10px * var(--dens)); }
  .reactivate-buttons { display: flex; flex-wrap: wrap; gap: calc(8px * var(--dens)); }
  .reactivate-confirm { margin: 0; color: var(--text); font-size: 0.85rem; }
  .reactivate-waiting { display: flex; align-items: center; gap: calc(8px * var(--dens)); margin: 0; color: var(--text-2); font-size: 0.84rem; }
  .reactivate-message { display: grid; gap: calc(4px * var(--dens)); margin: 0; padding: calc(10px * var(--dens)) calc(12px * var(--dens)); border-radius: 12px; border: 1px solid var(--border); background: var(--surface-2); font-size: 0.84rem; }
  .reactivate-message.error { border-color: var(--danger); color: var(--danger); background: var(--danger-soft); }
  .reactivate-detail { color: var(--text-2); font-size: 0.78rem; overflow-wrap: anywhere; }
  .reactivate-message.error .reactivate-detail { color: var(--danger); }
  .reactivate-message.handed { border-color: var(--accent); }
  .handoff-label { color: var(--text-2); font-size: 0.75rem; }
  .handoff-value { display: block; padding: calc(8px * var(--dens)) calc(10px * var(--dens)); border-radius: 10px; background: var(--code-bg); color: var(--text); font: 0.78rem var(--mono); overflow-wrap: anywhere; white-space: pre-wrap; user-select: all; }
  .handoff-row { display: flex; flex-wrap: wrap; align-items: flex-start; gap: calc(8px * var(--dens)); }
  .handoff-row .handoff-value { flex: 1 1 240px; }
  .handoff-note { color: var(--text-2); font-size: 0.78rem; }
  .upload-errors { margin: 0; padding: calc(10px * var(--dens)); list-style: none; border: 1px solid var(--danger); border-radius: 14px; color: var(--danger); background: var(--danger-soft); font-size: 0.8rem; }
  .upload-errors li { overflow-wrap: anywhere; }
  .upload-errors button { margin-left: calc(8px * var(--dens)); }
  .toggle { display: inline-flex; align-items: center; gap: calc(5px * var(--dens)); min-height: 44px; color: var(--text-2); font-size: 0.8rem; cursor: pointer; white-space: nowrap; }
  .toggle input { position: absolute; opacity: 0; width: 1px; height: 1px; }
  .track { position: relative; width: 30px; height: 18px; border-radius: 999px; background: var(--surface-3); box-shadow: var(--clay-pressed); }
  .track::after { content: ''; position: absolute; top: 3px; left: 3px; width: 12px; height: 12px; border-radius: 50%; background: var(--text-3); }
  .toggle input:checked + .track { background: var(--accent); }
  .toggle input:checked + .track::after { translate: 12px 0; background: var(--accent-ink); }
  .toggle input:focus-visible + .track { outline: 2px solid var(--accent); outline-offset: 2px; }
  .ended { display: flex; gap: 1ch; margin: 0; padding: calc(8px * var(--dens)); color: var(--term-dim); font: 0.85rem var(--mono); }
  .ended .glyph { color: var(--term-err); }
  @media (max-width: 900px) {
    .detail { padding: calc(4px * var(--dens)) calc(8px * var(--dens)) calc(8px * var(--dens)); gap: calc(4px * var(--dens)); }
    .reviewing > .head, .reviewing > .info { display: none; }
    .reviewing .accessory-head { min-height: 44px; }
    .diff-file { margin: calc(6px * var(--dens)); border-radius: 10px; }
    .diff-file-head { padding: calc(8px * var(--dens)); gap: calc(6px * var(--dens)); align-items: flex-start; }
    .diff-file-head code { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .diff-label strong { font-size: .75rem; }
    .file-change-counts { gap: calc(4px * var(--dens)); }
    .file-change-counts .chip { padding: calc(3px * var(--dens)) calc(5px * var(--dens)); font-size: .65rem; box-shadow: none; }
    .diff-navigation { padding: calc(6px * var(--dens)); }
    .changes-bar { padding-inline: 6px; }
    .review-options > summary > span:not(.filter-active) { display: none; }
    .diff pre > span { padding-inline: 12px; }
    .title { font-size: 0.98rem; }
    .title button { padding: 0 calc(2px * var(--dens)); }
    .head { gap: calc(8px * var(--dens)); }
    .panel { gap: calc(6px * var(--dens)); }
    .body { border-radius: 16px; box-shadow: var(--clay-soft); }
    .feed { padding: calc(12px * var(--dens)); font-size: 0.8rem; }
    .line time { display: none; }
    .line { grid-template-columns: 1.4ch minmax(0, 1fr); }
  }
  @media (max-width: 380px) {
    .mode-switch button { padding: 0 calc(7px * var(--dens)); }
    .toggle { gap: calc(4px * var(--dens)); font-size: 0.75rem; }
    .track { width: 24px; height: 16px; }
    .track::after { width: 10px; height: 10px; }
    .toggle input:checked + .track::after { translate: 8px 0; }
  }
</style>
