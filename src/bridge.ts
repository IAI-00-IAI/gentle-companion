import { randomUUID } from "node:crypto";
import { envRenamed } from "./env.ts";
import WebSocket from "ws";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { relayDialogs, ToolDialogRelay, type AskChannel, type AskInput } from "./ask.js";
import { ensureDaemon } from "./daemon.js";
import { TelemetryRelay } from "./telemetry.js";
import { PopupRelay } from "./popup.js";
import { BackgroundWorkTracker } from "./background-work.js";
import { gitChangesError, readGitChanges } from "./git-changes.js";
import { sessionChangedPaths } from "./session-changes.js";
import { normalizeTasks, sessionTasks } from "./session-tasks.js";
import { normalizeFederatedPending } from "./federated-pending.js";
import { discoverPermissionMode, type PermissionModeAdapter } from "./permission-mode.js";
import { heuristicTitle, inferTitle, needsInference, promptKey, savedTitles, TITLE_ENTRY } from "./title.js";
import type { AskAnswers, AskRequest, BridgeMessage, PermissionModeName, ServerMessage, SessionSnapshot, SessionTask, TempFile } from "./protocol.js";

/** Pi's ThinkingLevel (pi-agent-core types.d.ts): the names setThinkingLevel accepts. */
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Gentle Shell's permission modes (gentle-shell lib/permission-mode-policy.ts). */
const PERMISSION_MODES: readonly PermissionModeName[] = ["normal", "auto", "yolo", "super-yolo"];

export class CompanionBridge implements AskChannel {
  private pendingPrompt?: string;
  /** Titles keyed by promptKey(); seeded once from the session file so resume never re-queries. */
  private inferredTitles = new Map<string, string>();
  private titlesRestored = false;
  private inferringTitles = new Set<string>();
  /** Relays question tools that ask through ctx.ui.custom (fed from tool_execution_* events). */
  readonly toolDialogs = new ToolDialogRelay(this);
  readonly popups = new PopupRelay(popups => {
    this.snapshot.popups = popups;
    this.send({ type: "session.update", session: { popups } });
  });
  private ws?: WebSocket;
  private ctx?: ExtensionContext;
  private reconnect?: NodeJS.Timeout;
  private heartbeat?: NodeJS.Timeout;
  private metadataTimer?: NodeJS.Timeout;
  private telemetryRequestedAt = 0;
  private restoreStatus?: () => void;
  private telemetry = new TelemetryRelay();
  private backgroundWork = new BackgroundWorkTracker();
  /** gentle-shell's permission mode adapter, when the host answered the request channel. */
  private permissionModeAdapter?: PermissionModeAdapter;
  private permissionModeStop?: () => void;
  private permissionModeProbe?: Promise<void>;
  private permissionModePublished?: PermissionModeName;
  private taskCache?: { sessionId?: string; leafId: string | null; items: SessionTask[] };
  private closed = false;
  private activated = false;
  private restoreDialogs?: () => void;
  private restoreNotify?: () => void;
  private notifyUi?: ExtensionContext["ui"];
  /** Re-enable sharing from inside the session (used by the daemon's session.reactivate). */
  private reactivateHandler?: (ctx: ExtensionContext) => Promise<void>;
  /** Dialog timeout pushed by the daemon (settings.dialogTimeoutSeconds); 0 disables it. */
  dialogTimeoutSeconds = 600;
  /**
   * A remote extension command whose notices still belong to it. Pi's `pi.sendUserMessage`
   * returns before an async command handler notifies, so the window cannot end at that return:
   * it closes on timeout, on the next remote prompt, or when sharing ends.
   */
  private pendingCommand?: { name: string; timer: NodeJS.Timeout };
  private connecting = false;
  private everConnected = false;
  private downSince = 0;
  private retryDelay = 1000;
  private lastWarning = "";
  private tempFiles: TempFile[] = [];
  private asks = new Map<string, { request: AskRequest; settle: (answers: AskAnswers | null) => void }>();
  private pendingDeletes = new Map<string, { resolve: (result: { ok: boolean; error?: string }) => void; timer: NodeJS.Timeout }>();
  private snapshot: SessionSnapshot = {
    id: "",
    cwd: process.cwd(),
    pid: process.pid,
    shortTitle: process.cwd().split(/[\\/]/).filter(Boolean).pop() ?? "Pi",
    status: "idle",
    remoteEnabled: false,
    connectedAt: new Date().toISOString(),
    asks: []
  };

  private readonly pi: ExtensionAPI;
  readonly sessionId: string;

  constructor(pi: ExtensionAPI, sessionId: string = randomUUID()) {
    this.pi = pi;
    this.sessionId = sessionId;
    this.snapshot.id = sessionId;
    const configured = Number(envRenamed("GENTLE_COMPANION_DIALOG_TIMEOUT_SECONDS", "PI_COMPANION_DIALOG_TIMEOUT_SECONDS") ?? "");
    if (Number.isFinite(configured) && configured >= 0) this.dialogTimeoutSeconds = Math.trunc(configured);
  }

  dialogTimeoutMs() {
    return this.dialogTimeoutSeconds > 0 ? this.dialogTimeoutSeconds * 1000 : 0;
  }

  setReactivateHandler(handler: (ctx: ExtensionContext) => Promise<void>) {
    this.reactivateHandler = handler;
  }

  private dialogRelayOptions() {
    return {
      dialogTimeoutMs: () => this.dialogTimeoutMs(),
      mode: () => this.ctx?.mode,
      onNotice: (text: string) => this.emit("command.notice", { text, level: "warning" })
    };
  }

  setContext(ctx: ExtensionContext) {
    this.ctx = ctx;
    this.relayNotices(ctx);
    if (this.activated && this.snapshot.remoteEnabled && ctx.hasUI && !this.restoreDialogs) this.restoreDialogs = relayDialogs(ctx.ui, this, this.toolDialogs, this.popups, this.dialogRelayOptions());
    this.refreshMetadata();
    if (!this.permissionModeAdapter) this.refreshPermissionMode();
  }

  setName(name?: string) {
    this.snapshot.name = name ?? null;
    this.snapshot.shortTitle = this.contextTitle(name, this.snapshot.cwd);
    this.send({ type: "session.update", session: { name: name ?? null, shortTitle: this.snapshot.shortTitle } });
  }

  /** Input arrives before Pi appends the user message to session history. */
  setPrompt(text: string) {
    if (text.trim()) this.pendingPrompt ??= text;
    this.refreshMetadata();
  }

  private contextTitle(name: string | null | undefined, cwd: string) {
    if (name?.trim()) return name.trim();
    const entries = this.ctx?.sessionManager?.getBranch?.() ?? [];
    let prompt = this.pendingPrompt;
    for (const entry of entries) {
      if (entry.type !== "message" || entry.message.role !== "user") continue;
      const content = entry.message.content;
      const text = typeof content === "string" ? content : content
        .filter(part => part.type === "text").map(part => part.text).join(" ");
      if (text.trim()) { prompt = text; break; }
    }
    const key = prompt?.replace(/\s+/g, " ").trim();
    if (key) {
      if (!this.titlesRestored && this.ctx?.sessionManager) {
        this.titlesRestored = true;
        for (const [hash, title] of savedTitles(this.ctx.sessionManager.getEntries?.() ?? [])) this.inferredTitles.set(hash, title);
      }
      const inferred = this.inferredTitles.get(promptKey(key));
      if (inferred) return inferred;
      this.scheduleTitleInference(key);
      const title = heuristicTitle(key);
      if (title) return title;
    }
    return cwd.split(/[\\/]/).filter(Boolean).pop() || "Pi";
  }

  /** Summarise long first prompts with the session's model, only while the session is shared. */
  private scheduleTitleInference(prompt: string) {
    const ctx = this.ctx;
    if (!ctx || !this.isActivated() || !this.snapshot.remoteEnabled) return;
    const key = promptKey(prompt);
    if (this.inferredTitles.has(key) || this.inferringTitles.has(key) || !needsInference(prompt)) return;
    this.inferringTitles.add(key);
    void inferTitle(ctx, prompt).then(title => {
      this.inferringTitles.delete(key);
      if (this.closed) return;
      // Cache failures in memory only, so a broken provider is not retried every refresh
      // but a later process can still try; successes are saved to the session file.
      this.inferredTitles.set(key, title || heuristicTitle(prompt));
      if (title) {
        try { this.pi.appendEntry(TITLE_ENTRY, { key, title }); } catch { /* title still shown this run */ }
      }
      this.refreshMetadata();
    });
  }

  private projectedTasks(ctx: ExtensionContext): SessionTask[] {
    const manager = ctx.sessionManager;
    const leafId = manager?.getLeafId?.();
    const sessionId = manager?.getSessionId?.();
    if (leafId !== undefined && this.taskCache?.leafId === leafId && this.taskCache.sessionId === sessionId) return this.taskCache.items;
    const items = sessionTasks(manager?.getBranch?.() ?? []);
    this.taskCache = leafId === undefined ? undefined : { sessionId, leafId, items };
    return items;
  }

  /** Context getters remain live while idle; send only changed metadata, including explicit clears. */
  refreshMetadata() {
    const ctx = this.ctx;
    if (!ctx || this.closed) return;
    const cwd = ctx.cwd || ctx.sessionManager?.getCwd?.() || process.cwd();
    const name = this.pi.getSessionName() ?? null;
    if ((this.snapshot.mainModel ?? null) !== (ctx.model?.id ?? null)
      || (this.snapshot.mainModelProvider ?? null) !== (ctx.model?.provider ?? null)) this.telemetry.invalidateContext();
    const next = {
      name, cwd,
      shortTitle: this.contextTitle(name, cwd),
      mainModel: ctx.model?.id ?? null,
      mainModelProvider: ctx.model?.provider ?? null,
      availableModels: this.availableModels(ctx),
      effort: ctx.thinkingLevel ?? this.pi.getThinkingLevel?.() ?? null,
      telemetry: this.telemetry.snapshot(ctx),
      tasks: this.projectedTasks(ctx),
      // Expose only executable slash commands, not local source paths or credentials.
      commands: (this.pi.getCommands?.() ?? []).slice(0, 500).map(command => ({
        name: command.name, description: command.description?.slice(0, 500), source: command.source
      }))
    };
    const patch: Partial<SessionSnapshot> = {};
    for (const key of Object.keys(next) as Array<keyof typeof next>) {
      if (JSON.stringify(this.snapshot[key]) !== JSON.stringify(next[key])) Object.assign(patch, { [key]: next[key] });
    }
    Object.assign(this.snapshot, patch);
    if (Object.keys(patch).length) this.send({ type: "session.update", session: patch });
    if (this.activated && this.snapshot.remoteEnabled && Date.now() - this.telemetryRequestedAt >= 30_000) this.requestTelemetry();
  }

  /**
   * **Publish the questions the intercom extension reports as pending**, so the console can show them.
   *
   * Validated, never enriched: what arrives is what is sent. **An unusable report keeps the previous list**
   * rather than clearing it — «I could not read this» and «there is nothing waiting» must not look alike,
   * because the second one turns the badge off while a question is still open.
   */
  ingestFederatedPending(value: unknown) {
    const items = normalizeFederatedPending(value);
    if (!items) {
      // The kept list is not a current answer: say so. A report that keeps being unreadable does not
      // send the same flag twice.
      if (this.snapshot.federatedAsksStale === true) return;
      this.snapshot.federatedAsksStale = true;
      this.send({ type: "session.update", session: { federatedAsksStale: true } });
      return;
    }
    this.snapshot.federatedAsks = items;
    this.snapshot.federatedAsksStale = false;
    this.send({ type: "session.update", session: { federatedAsks: items, federatedAsksStale: false } });
  }

  ingestTasks(value: unknown) {
    const sessionId = value && typeof value === 'object' && 'sessionId' in value ? value.sessionId : undefined;
    if (sessionId !== undefined && sessionId !== this.ctx?.sessionManager?.getSessionId?.()) return;
    const items = normalizeTasks(value);
    if (!items) return;
    try {
      this.pi.appendEntry('companion.tasks', { items });
      this.refreshMetadata();
    } catch (error) {
      console.warn('Pi Companion could not save the task snapshot:', error);
    }
  }

  ingestBackgroundWork(tool: string, details: unknown) {
    this.backgroundWork.ingest(tool, details);
    const backgroundWork = this.backgroundWork.snapshot();
    if (JSON.stringify(this.snapshot.backgroundWork) === JSON.stringify(backgroundWork)) return;
    this.snapshot.backgroundWork = backgroundWork;
    this.send({ type: "session.update", session: { backgroundWork } });
  }

  invalidateContext() {
    this.pendingPrompt = undefined;
    this.telemetry.invalidateContext();
  }

  ingestTelemetry(value: unknown, source: string) {
    if (!this.isActivated() || !this.snapshot.remoteEnabled) return;
    const id = value && typeof value === "object" ? (value as { sessionId?: unknown }).sessionId : undefined;
    if (id !== undefined && id !== this.sessionId && id !== this.ctx?.sessionManager?.getSessionId?.()) return;
    this.telemetry.ingest(value, source);
    this.refreshMetadata();
  }

  private requestTelemetry() {
    this.telemetryRequestedAt = Date.now();
    try {
      this.pi.events?.emit("companion:telemetry:request", { sessionId: this.ctx?.sessionManager?.getSessionId?.(), companionSessionId: this.sessionId });
    } catch { /* A failing third-party responder must never interrupt sharing. */ }
  }

  setRemoteEnabled(remoteEnabled: boolean) {
    this.snapshot.remoteEnabled = remoteEnabled;
    this.snapshot.status = remoteEnabled ? (this.ctx?.isIdle() === false ? "active" : "idle") : "sharing_off";
    this.send({ type: "session.update", session: { remoteEnabled, status: this.snapshot.status } });
    if (remoteEnabled) {
      if (this.isActivated()) { this.activate(); void this.connect(); }
      return;
    }
    // End only Companion sharing: Pi itself and its local history keep running.
    this.restoreDialogs?.();
    this.restoreDialogs = undefined;
    this.popups.clear();
    this.restoreStatus?.();
    this.restoreStatus = undefined;
    this.restoreNotify?.();
    this.restoreNotify = undefined;
    this.clearPendingCommand();
    if (this.metadataTimer) clearInterval(this.metadataTimer);
    this.metadataTimer = undefined;
    for (const entry of [...this.asks.values()]) entry.settle(null);
    for (const pending of this.pendingDeletes.values()) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: "Session sharing ended." });
    }
    this.pendingDeletes.clear();
    // Keep the bridge WebSocket open as a dormant control channel: the daemon uses it to
    // send session.reactivate (and only that) while sharing is off. Events stop flowing.
  }

  isRemoteEnabled() {
    return this.snapshot.remoteEnabled;
  }

  getTempFiles() {
    return [...this.tempFiles];
  }

  /** Only an explicit sharing command may activate this session's bridge. */
  activate() {
    this.activated = true;
    this.relayNotices(this.ctx);
    if (this.snapshot.remoteEnabled && this.ctx?.hasUI && !this.restoreDialogs) this.restoreDialogs = relayDialogs(this.ctx.ui, this, this.toolDialogs, this.popups, this.dialogRelayOptions());
    if (!this.snapshot.remoteEnabled) return;
    const ui = this.ctx?.ui;
    if (ui && typeof ui.setStatus === "function" && !this.restoreStatus) {
      const original = ui.setStatus;
      const relay = this.telemetry;
      const wrapped: typeof original = function(key, value) {
        original.call(ui, key, value);
        relay.status(key, value);
      };
      ui.setStatus = wrapped;
      this.restoreStatus = () => { if (ui.setStatus === wrapped) ui.setStatus = original; };
    }
    if (!this.metadataTimer) {
      this.metadataTimer = setInterval(() => this.refreshMetadata(), 1000);
      this.metadataTimer.unref();
    }
    this.refreshMetadata();
  }

  isActivated() {
    return this.activated && !this.closed;
  }

  /** Connect to the shared daemon only after this session opted in. */
  async connect() {
    if (!this.activated || this.closed || this.connecting) return;
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return; // connecting or already live
    this.connecting = true;
    try {
      // After a live connection drops (e.g. a dev daemon restarting), give it a grace
      // period to come back before launching a replacement. A dormant channel never
      // launches a daemon by itself; it only reconnects to the daemon that is there.
      const allowSpawn = this.snapshot.remoteEnabled && (!this.everConnected || (this.downSince > 0 && Date.now() - this.downSince > 20_000));
      if (allowSpawn) await ensureDaemon((message, level = "info") => this.log(message, level));
      if (this.closed) return;
      this.open();
    } catch (error) {
      this.log("Could not reconnect to Pi Companion: " + String(error), "warning");
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private open() {
    const base = envRenamed("GENTLE_COMPANION_URL", "PI_COMPANION_URL") ?? "ws://127.0.0.1:43721";
    const ws = new WebSocket(base.replace(/\/$/, "") + "/ws/bridge/" + this.sessionId, { handshakeTimeout: 15_000 });
    this.ws = ws;
    const alive = () => {
      if (this.ws !== ws || this.closed) return;
      if (this.heartbeat) clearTimeout(this.heartbeat);
      this.heartbeat = setTimeout(() => ws.terminate(), 45_000);
      this.heartbeat.unref();
    };
    ws.on("ping", alive); // ws automatically pongs; the watchdog detects silent loss.
    ws.on("open", () => {
      if (this.ws !== ws || this.closed) return ws.terminate();
      alive();
      this.everConnected = true;
      this.downSince = 0;
      this.retryDelay = 1000;
      this.send({ type: "register", session: this.snapshot, features: ["settings"] });
    });
    ws.on("message", raw => {
      if (this.ws !== ws || this.closed) return;
      alive();
      const failure = (error: unknown) => this.send({ type: "error", message: "Invalid server message: " + String(error) });
      try { void this.handle(JSON.parse(raw.toString()) as ServerMessage).catch(failure); }
      catch (error) { failure(error); }
    });
    ws.on("close", () => {
      if (this.ws !== ws) return;
      if (this.heartbeat) clearTimeout(this.heartbeat);
      if (!this.downSince) this.downSince = Date.now();
      this.scheduleReconnect();
    });
    ws.on("error", () => { /* close follows; reconnect is scheduled there */ });
  }

  private log(message: string, level: "info" | "warning" | "error") {
    if (level !== "info" && message === this.lastWarning) return;
    if (level !== "info") this.lastWarning = message;
    this.ctx?.ui.notify(message, level);
  }

  close() {
    this.closed = true;
    this.permissionModeStop?.();
    this.permissionModeStop = undefined;
    this.permissionModeAdapter?.dispose();
    this.permissionModeAdapter = undefined;
    this.restoreDialogs?.();
    this.restoreDialogs = undefined;
    this.popups.clear();
    this.restoreStatus?.();
    this.restoreStatus = undefined;
    this.restoreNotify?.();
    this.restoreNotify = undefined;
    this.clearPendingCommand();
    if (this.metadataTimer) clearInterval(this.metadataTimer);
    this.metadataTimer = undefined;
    for (const entry of [...this.asks.values()]) entry.settle(null);
    if (this.reconnect) clearTimeout(this.reconnect);
    if (this.heartbeat) clearTimeout(this.heartbeat);
    this.ws?.close();
  }

  emit(event: string, payload: unknown) {
    // A dormant (sharing-off) channel carries no feed traffic; only the explicit shutdown and
    // a reactivation error from the bridge itself are still sent.
    if (!this.snapshot.remoteEnabled && event !== "session.shutdown" && event !== "command.notice") return;
    this.send({ type: "event", event, payload });
  }

  updateStatus(status: "active" | "idle") {
    // Local runs while sharing is off must not turn sharing_off back into an active status.
    if (!this.snapshot.remoteEnabled) return;
    this.snapshot.status = status;
    this.send({ type: "session.update", session: { status } });
  }

  /**
   * Publish a question to the companion UI. Pending questions live in the session snapshot,
   * so browsers that connect later still see them.
   */
  ask(input: AskInput, signal?: AbortSignal) {
    const request: AskRequest = { ...input, requestId: randomUUID(), createdAt: new Date().toISOString() };
    const timeoutMs = this.dialogTimeoutMs();
    let effectiveSignal = signal;
    if (timeoutMs > 0) {
      const timeout = AbortSignal.timeout(timeoutMs);
      effectiveSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    }
    return new Promise<AskAnswers | null>(resolve => {
      if (!this.isActivated() || !this.snapshot.remoteEnabled || effectiveSignal?.aborted) return resolve(null);
      const onAbort = () => settle(null);
      const settle = (answers: AskAnswers | null) => {
        if (!this.asks.delete(request.requestId)) return;
        effectiveSignal?.removeEventListener("abort", onAbort);
        this.publishAsks();
        resolve(answers);
      };
      effectiveSignal?.addEventListener("abort", onAbort, { once: true });
      this.asks.set(request.requestId, { request, settle });
      this.publishAsks();
    });
  }

  private publishAsks() {
    const asks = [...this.asks.values()].map(entry => entry.request);
    this.snapshot.asks = asks;
    this.send({ type: "session.update", session: { asks } });
  }

  async deleteTempFile(fileId: string) {
    if (!this.isActivated()) return { ok: false, error: "Run /remote-control to share this session." };
    const requestId = randomUUID();
    this.send({ type: "file.delete", requestId, fileId });
    return await new Promise<{ ok: boolean; error?: string }>(resolve => {
      const timer = setTimeout(() => {
        this.pendingDeletes.delete(requestId);
        resolve({ ok: false, error: "Timed out waiting for the companion daemon." });
      }, 10_000);
      this.pendingDeletes.set(requestId, { resolve, timer });
    });
  }

  private send(message: BridgeMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  private scheduleReconnect() {
    if (this.reconnect) clearTimeout(this.reconnect);
    if (!this.activated || this.closed) return;
    this.reconnect = setTimeout(() => void this.connect(), this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, 10_000);
  }

  /**
   * Relay notices other extensions emit (their command output) while a remote command runs.
   * Pi hands every extension the same ui object, so patching notify once reaches them all —
   * the same seam relayDialogs uses for dialogs. The terminal notification still happens.
   */
  private relayNotices(ctx: ExtensionContext | undefined) {
    const ui = ctx?.ui;
    if (!ui || typeof ui.notify !== "function" || this.notifyUi === ui) return;
    this.restoreNotify?.();
    const original = ui.notify;
    const bridge = this;
    const wrapped: typeof original = function(message, type) {
      original.call(ui, message, type);
      if (bridge.pendingCommand && bridge.isActivated()) {
        bridge.emit("command.notice", { text: String(message), level: type ?? "info" });
      }
    };
    ui.notify = wrapped;
    this.notifyUi = ui;
    this.restoreNotify = () => {
      if (ui.notify === wrapped) ui.notify = original;
      if (this.notifyUi === ui) this.notifyUi = undefined;
    };
  }

  /** The extension command a slash text names, or null for a prompt/template/skill/plain text. */
  private extensionCommandName(text: string): string | null {
    const trimmed = text.trimStart();
    if (!trimmed.startsWith("/")) return null;
    const name = trimmed.slice(1).split(/\s/, 1)[0];
    if (!name) return null;
    try {
      const listed = this.pi.getCommands?.() ?? [];
      return listed.some(command => command.name === name && command.source === "extension") ? name : null;
    } catch {
      return null;
    }
  }

  private clearPendingCommand() {
    if (!this.pendingCommand) return;
    clearTimeout(this.pendingCommand.timer);
    this.pendingCommand = undefined;
  }

  /** How long notices are attributed to a remote command; Pi gives no completion signal. */
  private armPendingCommand(name: string) {
    this.clearPendingCommand();
    const timer = setTimeout(() => {
      if (this.pendingCommand?.timer === timer) this.pendingCommand = undefined;
    }, 60_000);
    timer.unref?.();
    this.pendingCommand = { name, timer };
  }

  /**
   * Send a remote prompt/steer through Pi. Pi itself dispatches an extension command first
   * (AgentSession.prompt, expandPromptTemplates) and only expands skills/templates or queues
   * text otherwise — the same path the TUI takes when a person types the slash command.
   *
   * `pi.sendUserMessage` returns before an async command handler finishes, so the notice relay
   * is armed for a window rather than just around the call; an async handler (starting the
   * design canvas, then notifying) notifies after the call has returned.
   */
  private async runRemotePrompt(text: string, deliverAs: "followUp" | "steer") {
    const command = this.extensionCommandName(text);
    if (command) this.armPendingCommand(command);
    else this.clearPendingCommand();
    try {
      // Pi also counts startup handlers as busy; explicit delivery avoids a race
      // between a remote submit and a run starting after the dashboard refreshed.
      await this.pi.sendUserMessage(text, { deliverAs, expandPromptTemplates: true });
    } catch (error) {
      this.clearPendingCommand();
      if (!command) throw error;
      this.emit("command.notice", { text: `/${command}: ${error instanceof Error ? error.message : String(error)}`, level: "error" });
    }
  }

  private async reactivateSharing() {
    if (!this.activated || this.closed) return;
    const ctx = this.ctx;
    if (!ctx || !this.reactivateHandler) {
      this.emit("command.notice", { text: "This session cannot re-enable sharing by itself; run /remote-control on in the session.", level: "warning" });
      return;
    }
    try {
      await this.reactivateHandler(ctx);
    } catch (error) {
      this.emit("command.notice", { text: `Could not re-enable sharing: ${error instanceof Error ? error.message : String(error)}`, level: "error" });
    }
  }

  private async handle(message: ServerMessage) {
    if (message.type === "ping") return;
    if (message.type === "settings") {
      const seconds = Number(message.dialogTimeoutSeconds);
      if (Number.isFinite(seconds) && seconds >= 0) this.dialogTimeoutSeconds = Math.trunc(seconds);
      return;
    }
    if (message.type === "temp.files") {
      this.tempFiles = message.files;
      return;
    }
    if (message.type === "file.delete.result") {
      const pending = this.pendingDeletes.get(message.requestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingDeletes.delete(message.requestId);
      pending.resolve({ ok: message.ok, error: message.error });
      return;
    }

    // Only a well-formed command is actionable. An unknown message type (a newer daemon,
    // or a capability this bridge did not announce) must be ignored, never crash the socket.
    if (message.type !== "command" || !message.command || typeof message.command.type !== "string") return;
    const command = message.command;
    // The dormant channel (sharing off) accepts only the reactivation command.
    if (!this.snapshot.remoteEnabled && command.type !== "session.reactivate") return;
    switch (command.type) {
      case "session.reactivate":
        await this.reactivateSharing();
        break;
      case "prompt":
        await this.runRemotePrompt(command.text, "followUp");
        break;
      case "steer":
        await this.runRemotePrompt(command.text, "steer");
        break;
      case "abort":
        this.ctx?.abort();
        break;
      case "plan":
        let planPrompt = "/plan";
        if (command.text?.trim()) planPrompt += " " + command.text.trim();
        await this.pi.sendUserMessage(planPrompt, { deliverAs: "followUp" });
        break;
      case "git_diff":
        await this.sendGitDiff(Boolean(command.staged), command.worktree, command.requestId);
        break;
      case "model_select":
        await this.selectModel(command.modelId, message.requestId);
        break;
      case "thinking_level":
        this.setThinkingLevel(command.level, message.requestId);
        break;
      case "permission_mode":
        await this.setPermissionMode(command.mode, message.requestId);
        break;
      case "popup_input":
        this.popups.input(command.popupId, command.data);
        break;
      case "popup_close":
        this.popups.close(command.popupId);
        break;
      case "ask_answer":
        this.asks.get(command.requestId)?.settle(command.answers ?? {});
        break;
      case "ask_cancel":
        this.asks.get(command.requestId)?.settle(null);
        break;
    }
  }

  /**
   * A per-command answer. A correlating id (the console's requestId) becomes a `command.result` event,
   * which the daemon relays but never records as activity; an uncorrelated rejection becomes a notice.
   */
  private receipt(requestId: string | undefined, status: "accepted" | "rejected", message?: string) {
    if (requestId && /^[a-zA-Z0-9_-]{8,80}$/.test(requestId)) this.emit("command.result", { requestId, status, message });
    else if (status === "rejected" && message) this.emit("command.notice", { text: message });
  }

  private availableModels(ctx: ExtensionContext) {
    try {
      return (ctx.modelRegistry?.getAvailable?.() ?? []).slice(0, 500).map(model => ({
        id: model.id, provider: model.provider, name: model.name
      }));
    } catch {
      return [];
    }
  }

  private async selectModel(modelId: string, requestId?: string) {
    const ctx = this.ctx;
    if (!ctx || typeof modelId !== 'string' || !modelId || modelId.length > 300 || typeof this.pi.setModel !== "function") {
      this.receipt(requestId, "rejected", "Select an available model for this Pi session.");
      return;
    }
    if (!ctx.isIdle() || ctx.hasPendingMessages?.()) {
      this.receipt(requestId, "rejected", "Wait until Pi is idle and has no queued messages to change models.");
      return;
    }
    try {
      const available = ctx.modelRegistry.getAvailable();
      const qualified = available.find(candidate => `${candidate.provider}/${candidate.id}` === modelId);
      const matchingIds = available.filter(candidate => candidate.id === modelId);
      let model = qualified;
      if (!model && matchingIds.length === 1) model = matchingIds[0];
      if (!model) {
        let message = "That model is not available in this Pi session.";
        if (matchingIds.length > 1) message = "That model ID is ambiguous. Select it from the picker or use provider/model.";
        this.receipt(requestId, "rejected", message);
        return;
      }
      const changed = await this.pi.setModel(model);
      if (!changed) {
        this.receipt(requestId, "rejected", "Pi could not select this model. Check provider authentication.");
        return;
      }
      this.refreshMetadata();
      this.receipt(requestId, "accepted", `Model changed to ${model.name}.`);
    } catch {
      this.receipt(requestId, "rejected", "Pi could not select this model. Check provider authentication.");
    }
  }

  /**
   * Thinking effort. The accepted names are Pi's `ThinkingLevel` (pi-agent-core, off..max); anything
   * else is refused here, before Pi clamps or misreads it. The snapshot's `effort` is the answer.
   */
  private setThinkingLevel(level: string, requestId?: string) {
    const ctx = this.ctx;
    if (!ctx || typeof level !== "string" || !THINKING_LEVELS.includes(level) || typeof this.pi.setThinkingLevel !== "function") {
      this.receipt(requestId, "rejected", "Choose one of Pi's thinking levels for this session.");
      return;
    }
    if (!ctx.isIdle() || ctx.hasPendingMessages?.()) {
      this.receipt(requestId, "rejected", "Wait until Pi is idle and has no queued messages to change the thinking level.");
      return;
    }
    try {
      this.pi.setThinkingLevel(level as Parameters<ExtensionAPI["setThinkingLevel"]>[0]);
      this.refreshMetadata();
      this.receipt(requestId, "accepted", `Thinking level set to ${level}.`);
    } catch {
      this.receipt(requestId, "rejected", "Pi could not set the thinking level.");
    }
  }

  /**
   * **Ask gentle-shell for this session's permission mode.** One discovery per bridge (the adapter
   * lives with the policy in the host process); after that the adapter's `observe` pushes changes
   * and we only need to re-read. No adapter, no answer, or `UNAVAILABLE` leaves the snapshot field
   * absent — «unknown», never a fabricated `normal`.
   */
  private refreshPermissionMode() {
    if (this.closed || !this.ctx || this.permissionModeProbe) return;
    if (this.permissionModeAdapter) {
      void this.publishPermissionMode();
      return;
    }
    const ctx = this.ctx;
    this.permissionModeProbe = discoverPermissionMode(this.pi, ctx).then(adapter => {
      this.permissionModeProbe = undefined;
      if (!adapter || this.closed) { adapter?.dispose(); return; }
      this.permissionModeAdapter = adapter;
      this.permissionModeStop = adapter.observe(() => void this.publishPermissionMode());
      void this.publishPermissionMode();
    });
  }

  private async publishPermissionMode() {
    const adapter = this.permissionModeAdapter;
    if (!adapter || this.closed) return;
    let mode: PermissionModeName | undefined;
    try {
      const snapshot = adapter.readSnapshot ? await adapter.readSnapshot() : undefined;
      if (snapshot) {
        mode = snapshot.yolo === "UNAVAILABLE" ? undefined : snapshot.mode;
      } else if (adapter.readMode) {
        mode = await adapter.readMode();
      }
    } catch { return; }
    if (mode !== undefined && !PERMISSION_MODES.includes(mode)) mode = undefined;
    if (this.permissionModePublished === mode) return;
    this.permissionModePublished = mode;
    this.snapshot.permissionMode = mode;
    this.send({ type: "session.update", session: { permissionMode: mode } });
  }

  /**
   * Changing the permission posture is a human act, so the remote door asks for an idle Pi: a turn
   * already running is not the moment for the posture to move under it. The policy's own bounds
   * still decide (an interactive primary session with an identifiable workspace) -- we only carry
   * its `false` back as a rejection.
   */
  private async setPermissionMode(mode: string, requestId?: string) {
    const ctx = this.ctx;
    if (!ctx || typeof mode !== "string" || !(PERMISSION_MODES as readonly string[]).includes(mode)) {
      this.receipt(requestId, "rejected", "Choose one of the session permission modes (normal, auto, yolo, super-yolo).");
      return;
    }
    if (!ctx.isIdle() || ctx.hasPendingMessages?.()) {
      this.receipt(requestId, "rejected", "Wait until Pi is idle and has no queued messages to change the permission mode.");
      return;
    }
    if (!this.permissionModeAdapter) {
      this.refreshPermissionMode();
      await this.permissionModeProbe;
    }
    const adapter = this.permissionModeAdapter;
    if (!adapter || typeof adapter.setMode !== "function") {
      this.receipt(requestId, "rejected", "This Pi host does not let Companion change the session permission mode.");
      return;
    }
    let changed = false;
    try { changed = await adapter.setMode(mode as PermissionModeName); } catch { changed = false; }
    if (!changed) {
      this.receipt(requestId, "rejected", "The permission mode was not changed for this session.");
      return;
    }
    const chosen = mode as PermissionModeName;
    this.snapshot.permissionMode = chosen;
    this.permissionModePublished = chosen;
    this.send({ type: "session.update", session: { permissionMode: chosen } });
    void this.publishPermissionMode();
    this.receipt(requestId, "accepted", `Permission mode set to ${mode}.`);
  }

  private async sendGitDiff(staged: boolean, worktree?: string, requestId?: string) {
    try {
      const cwd = this.ctx?.cwd ?? process.cwd();
      const paths = sessionChangedPaths(this.ctx?.sessionManager?.getEntries?.() ?? [], cwd);
      const changes = await readGitChanges(cwd, staged, worktree, paths);
      this.send({ type: "git.diff", staged, requestId, ...changes });
    } catch (error) {
      // Reported with the diff (shown as a toast), never as a session activity error.
      this.send({ type: "git.diff", staged, requestId, diff: "", error: gitChangesError(error) });
    }
  }
}
