import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { formatAnswers, toQuestions } from "./ask.js";
import { CompanionBridge } from "./bridge.js";
import { envRenamed, envSwitch } from "./env.ts";
import { adminHttpUrl, ensureDaemon } from "./daemon.js";
import { ProviderQuotaPoller, providerError } from "./provider-status.ts";
import { DESKTOP_FEED_TOOL, desktopFeedPath, desktopFeedStamp, readDesktopFeed } from "./background-feed.ts";
import { automationTool, executeAutomation, type AutomationParams } from "./automation.ts";

const AskOptionParam = Type.Union([
  Type.String(),
  Type.Object({
    label: Type.String({ description: "Short choice label (1-5 words)" }),
    description: Type.Optional(Type.String({ description: "What choosing this means" }))
  })
]);

const AskQuestionParam = Type.Object({
  question: Type.String({ description: "The full question" }),
  header: Type.Optional(Type.String({ description: "Very short topic label shown as a chip, e.g. \"Database\"" })),
  options: Type.Optional(Type.Array(AskOptionParam, { description: "2-6 choices. Omit for a free-text answer." })),
  multiSelect: Type.Optional(Type.Boolean({ description: "Allow choosing several options" })),
  allowCustom: Type.Optional(Type.Boolean({ description: "Offer an 'Other' free-text answer (default true)" }))
});

const AskParams = Type.Object({
  question: Type.Optional(Type.String({ description: "Single question (shorthand for one entry in questions)" })),
  options: Type.Optional(Type.Array(Type.String(), { description: "Choices for the single question" })),
  questions: Type.Optional(Type.Array(AskQuestionParam, { minItems: 1, maxItems: 4, description: "1-4 related questions answered together" }))
});

const ASK_TIMEOUT_MS = 10 * 60_000;

const DeleteTempFileParams = Type.Object({
  fileId: Type.String({ description: "Opaque Pi Companion temporary file id" })
});

function summarize(value: unknown, max = 400) {
  if (value === undefined || value === null) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > max ? text.slice(0, max) + "…" : text;
}

/**
 * Bounded copy of tool arguments for the transcript: long strings cut, long arrays and deep
 * nesting elided, so a huge `write` payload never floods the companion socket.
 */
function compactInput(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > 2000 ? value.slice(0, 2000) + "…" : value;
  if (value === null || typeof value !== "object") return value;
  if (depth >= 3) return Array.isArray(value) ? "[…]" : "{…}";
  if (Array.isArray(value)) {
    const items = value.slice(0, 20).map(item => compactInput(item, depth + 1));
    return value.length > 20 ? [...items, "… " + (value.length - 20) + " more"] : items;
  }
  const entries = Object.entries(value).slice(0, 30);
  return Object.fromEntries(entries.map(([key, item]) => [key, compactInput(item, depth + 1)]));
}

function toolInput(args: unknown) {
  const input = compactInput(args);
  return input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : undefined;
}

function shellOutput(text: string) {
  const max = 64_000;
  return text.length > max ? text.slice(0, max) + '\n[Output limited to 64,000 characters]' : text;
}

function resultText(result: unknown) {
  const content = (result as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content;
  if (Array.isArray(content)) {
    return content.filter(part => part?.type === "text" && part.text).map(part => part.text).join("\n");
  }
  return summarize(result);
}

export default function companionExtension(pi: ExtensionAPI) {
  let bridge = new CompanionBridge(pi);
  let sharingGeneration = 0;
  let quotas = new ProviderQuotaPoller(value => bridge.ingestTelemetry(value, 'subscription limits'));
  let daemonCheck: Promise<boolean> | undefined;
  let daemonMonitor: ReturnType<typeof setInterval> | undefined;
  let desktopFeedPoller: ReturnType<typeof setInterval> | undefined;
  const checkDaemon = (ctx: ExtensionContext) => {
    if (envRenamed("GENTLE_COMPANION_AUTOSTART", "PI_COMPANION_AUTOSTART") === "0") return Promise.resolve(false);
    if (!daemonCheck) {
      daemonCheck = ensureDaemon((message, level = "info") => {
        // Background startup should not interrupt the user unless something fails.
        if (level !== "info") ctx.ui.notify(message, level);
      }).finally(() => { daemonCheck = undefined; });
    }
    return daemonCheck;
  };

  // Any extension can publish the neutral contract. No dependency on a particular footer/provider.
  for (const channel of ["companion:telemetry", "usage:update", "session:usage", "provider:usage"]) {
    pi.events?.on(channel, value => bridge.ingestTelemetry(value, channel));
  }

  // Task providers can publish complete, session-local snapshots without a Jar dependency.
  pi.events?.on('companion:tasks', value => bridge.ingestTasks(value));
  // **The intercom's channel for federated questions, on the same bus and in the same form.** The names are
  // literal strings, so `gentle-intercom.pending` and `gentle-intercom:pending` are two different channels and
  // a mismatch fails silently -- the event simply never arrives. The colon is the form this file already uses.
  pi.events?.on('gentle-intercom:pending', value => bridge.ingestFederatedPending(value));
  // **Gentle Shell's desktop snapshot, pushed when its digest changes.** The channel is a literal string
  // on purpose (gentle-shell lib/desktop-feed.ts DESKTOP_FEED_EVENT): a dot one delivers nothing, with no
  // error. The payload carries the same jobs and agents objects as the snapshot file, so the same ingest
  // reads both -- the mtime poller in session_start stays as the startup read.
  pi.events?.on('gentle-ai:desktop-feed', value => bridge.ingestBackgroundWork(DESKTOP_FEED_TOOL, value));

  pi.on("session_start", (_event, ctx) => {
    // Restore only this session's explicit opt-in, never the previous session's.
    sharingGeneration += 1;
    quotas.stop();
    quotas = new ProviderQuotaPoller(value => bridge.ingestTelemetry(value, 'subscription limits'));
    bridge.close();
    bridge = new CompanionBridge(pi, ctx.sessionManager?.getSessionId?.());
    bridge.setReactivateHandler(async (reactivateCtx) => { await setSharing(true, reactivateCtx, true); });
    bridge.setContext(ctx);
    bridge.emit("session.start", { cwd: ctx.cwd });
    const sharing = ctx.sessionManager?.getEntries?.().filter(entry =>
      entry.type === "custom" && entry.customType === "companion:sharing"
    ).at(-1);
    const saved = sharing?.type === "custom" ? sharing.data as { enabled?: boolean; sessionId?: string } | undefined : undefined;
    const autoShare = envSwitch("GENTLE_COMPANION_SHARE", "PI_COMPANION_SHARE");
    if (autoShare || (saved?.enabled === true && saved.sessionId === bridge.sessionId)) {
      void setSharing(true, ctx, false);
    } else {
      void checkDaemon(ctx);
    }
    if (daemonMonitor) clearInterval(daemonMonitor);
    daemonMonitor = setInterval(() => {
      void checkDaemon(ctx);
      if (bridge.isRemoteEnabled()) void quotas.refresh(ctx);
    }, 30_000);
    daemonMonitor.unref();
    // Gentle Shell publishes background work as a desktop snapshot file, never as an event
    // carrying both jobs and agents. Poll its mtime; the writer replaces it atomically and only
    // when the content changed, so an unchanged mtime costs one stat and no read.
    if (desktopFeedPoller) clearInterval(desktopFeedPoller);
    desktopFeedPoller = undefined;
    if (bridge.sessionId) {
      const feedPath = desktopFeedPath(bridge.sessionId);
      let stamp = -1;
      const poll = () => {
        const next = desktopFeedStamp(feedPath);
        if (next === stamp) return;
        stamp = next;
        const snapshot = readDesktopFeed(feedPath);
        if (snapshot) bridge.ingestBackgroundWork(DESKTOP_FEED_TOOL, snapshot);
      };
      desktopFeedPoller = setInterval(poll, 1000);
      desktopFeedPoller.unref();
      poll();
    }
  });
  pi.on("input", (event, ctx) => {
    bridge.setContext(ctx);
    bridge.setPrompt(event.text);
  });
  pi.on("session_info_changed", (event, ctx) => {
    bridge.setContext(ctx);
    bridge.setName(event.name);
  });
  pi.on("model_select", (_event, ctx) => {
    if (bridge.isRemoteEnabled()) void quotas.refresh(ctx);
    bridge.invalidateContext();
    bridge.setContext(ctx);
  });
  pi.on("thinking_level_select", (_event, ctx) => {
    bridge.setContext(ctx);
  });
  pi.on("before_agent_start", (_event, ctx) => {
    bridge.setContext(ctx);
    bridge.updateStatus("active");
  });
  pi.on("agent_start", (_event, ctx) => {
    bridge.setContext(ctx);
    bridge.updateStatus("active");
    bridge.emit("agent.start", {});
  });
  pi.on("agent_end", (event, ctx) => {
    bridge.setContext(ctx);
    bridge.emit("agent.end", { messages: Array.isArray((event as { messages?: unknown[] }).messages) ? (event as { messages: unknown[] }).messages.length : 0 });
  });
  pi.on("agent_settled", (event, ctx) => {
    bridge.setContext(ctx);
    bridge.updateStatus("idle");
    bridge.emit("agent.settled", { aborted: event.aborted });
  });
  pi.on("message_end", (event, ctx) => {
    bridge.setContext(ctx);
    const message = event.message as { customType?: string; details?: unknown };
    if (message.customType === 'pi-jar.shell' || message.customType === 'pi-jar.subagent') {
      bridge.ingestBackgroundWork(message.customType, message.details);
    }
    const failure = providerError(event.message);
    if (failure) bridge.emit('provider.error', failure);
  });
  pi.on("session_compact", (_event, ctx) => {
    bridge.invalidateContext();
    bridge.setContext(ctx);
  });
  pi.on("session_tree", (_event, ctx) => {
    bridge.invalidateContext();
    bridge.setContext(ctx);
  });
  // Forward compact deltas instead of the full partial message on every token.
  pi.on("message_update", event => {
    const update = event.assistantMessageEvent;
    if (update.type === "text_delta") bridge.emit("assistant.delta", { kind: "text", delta: update.delta });
    else if (update.type === "thinking_delta") bridge.emit("assistant.delta", { kind: "thinking", delta: update.delta });
  });
  pi.on("tool_execution_start", (event, ctx) => {
    bridge.setContext(ctx);
    // Publish a relayed question before anything else so the companion shows it immediately.
    bridge.toolDialogs.start(event.toolName, event.toolCallId, event.args);
    bridge.emit("tool.start", { toolCallId: event.toolCallId, toolName: event.toolName, args: summarize(event.args), input: toolInput(event.args) });
  });
  pi.on("tool_execution_update", event => {
    bridge.ingestBackgroundWork(event.toolName, event.partialResult?.details);
  });
  pi.on("tool_execution_end", (event, ctx) => {
    bridge.setContext(ctx);
    bridge.toolDialogs.end(event.toolCallId);
    bridge.ingestBackgroundWork(event.toolName, event.result?.details);
    bridge.emit("tool.end", {
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      isError: event.isError,
      result: /(?:^|[._])(?:bash|shell|run|execute|terminal|jar_shell)$/.test(event.toolName.toLowerCase())
        ? shellOutput(resultText(event.result)) : summarize(resultText(event.result), 1200)
    });
  });
  pi.on("session_shutdown", event => {
    quotas.stop();
    if (daemonMonitor) clearInterval(daemonMonitor);
    daemonMonitor = undefined;
    if (desktopFeedPoller) clearInterval(desktopFeedPoller);
    desktopFeedPoller = undefined;
    sharingGeneration += 1;
    // The explicit terminal signal: a lost WebSocket is not one, and `/reload` is not a
    // real end either -- it tears down this extension instance and the same session starts
    // again right away (sharing is restored from the saved companion:sharing entry). Only
    // quit and session replacement (new/resume/fork) announce the end.
    const reason = (event as { reason?: string } | undefined)?.reason;
    if (reason !== "reload") bridge.emit("session.shutdown", event);
    bridge.close();
  });

  pi.registerTool({
    name: automationTool.name,
    label: "Companion automation",
    description: automationTool.description,
    parameters: Type.Unsafe<AutomationParams>(automationTool.inputSchema),
    executionMode: "sequential",
    async execute(_toolCallId, params, signal) {
      try {
        const result = await executeAutomation(params, signal);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: { result, error: null as string | null } };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: String(error instanceof Error ? error.message : error) }], details: { result: null, error: String(error) } };
      }
    }
  });

  pi.registerTool({
    name: "companion_ask_user",
    label: "Ask via Companion",
    description:
      "Ask the user one to four questions through the Pi Companion web/phone UI. Each question can offer options (single or multi-select) and an optional free-text answer.",
    parameters: AskParams,
    executionMode: "sequential",
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      // Daemon-owned RPC runs relay supported extension UI dialogs, not a second bridge.
      // Normal sessions still require explicit /companion activation.
      if (ctx?.mode === "rpc" && envRenamed("GENTLE_COMPANION_AUTOMATION_RUN_ID", "PI_COMPANION_AUTOMATION_RUN_ID")) {
        const items = params.questions?.length ? params.questions : params.question ? [{ question: params.question, options: params.options }] : [];
        if (!items.length) return { content: [{ type: "text", text: "Provide `question` or `questions`." }], details: { questions: [], answers: null } };
        const questions = toQuestions(items);
        const answers: Record<string, string[]> = {};
        for (const question of questions) {
          if (signal?.aborted) break;
          const choices = question.options.map(option => option.label);
          const title = question.question + (question.options.some(option => option.description) ? "\n" + question.options.map(option => option.label + (option.description ? ": " + option.description : "")).join("\n") : "");
          if (choices.length && !question.multiSelect) {
            const custom = "Other (enter a response)";
            const selected = await ctx.ui.select(title, question.allowCustom ? [...choices, custom] : choices, { signal, timeout: ASK_TIMEOUT_MS });
            if (selected === undefined) break;
            if (question.allowCustom && selected === custom) {
              const value = await ctx.ui.input(question.question, "Your response", { signal, timeout: ASK_TIMEOUT_MS });
              if (value === undefined) break;
              answers[question.id] = [value];
            } else answers[question.id] = [selected];
          } else if (question.multiSelect && choices.length) {
            answers[question.id] = [];
            for (const choice of choices) {
              if (signal?.aborted) break;
              if (await ctx.ui.confirm(question.question, "Select: " + choice, { signal, timeout: ASK_TIMEOUT_MS })) answers[question.id].push(choice);
            }
            if (question.allowCustom) {
              const value = await ctx.ui.input(question.question, "Optional additional response", { signal, timeout: ASK_TIMEOUT_MS });
              if (value?.trim()) answers[question.id].push(value);
            }
          } else {
            const value = await ctx.ui.input(title, question.placeholder, { signal, timeout: ASK_TIMEOUT_MS });
            if (value === undefined) break;
            answers[question.id] = [value];
          }
        }
        const complete = !signal?.aborted && questions.every(question => question.id in answers);
        return { content: [{ type: "text", text: complete ? formatAnswers(questions, answers) : "The user dismissed the question in Pi Companion." }], details: { questions, answers: complete ? answers : null } };
      }
      if (!bridge.isActivated()) {
        return {
          content: [{ type: "text", text: "Pi Companion is not enabled for this session. Run /companion before asking through the dashboard." }],
          details: { questions: [], answers: null }
        };
      }
      const items = params.questions?.length
        ? params.questions
        : params.question
          ? [{ question: params.question, options: params.options }]
          : [];
      if (!items.length) {
        return { content: [{ type: "text", text: "Provide `question` or `questions`." }], details: { questions: [], answers: null } };
      }
      const questions = toQuestions(items);
      const timeout = AbortSignal.timeout(ASK_TIMEOUT_MS);
      const answers = await bridge.ask(
        { source: "companion", questions },
        signal ? AbortSignal.any([signal, timeout]) : timeout
      );
      return {
        content: [{
          type: "text",
          text: answers
            ? formatAnswers(questions, answers)
            : timeout.aborted
              ? "No answer received from Pi Companion within 10 minutes."
              : "The user dismissed the question in Pi Companion."
        }],
        details: { questions, answers }
      };
    }
  });

  pi.registerTool({
    name: "companion_temp_files",
    label: "Companion temp files",
    description: "List user-uploaded temporary files available to this Pi session. Paths are inside the session sandbox.",
    parameters: Type.Object({}),
    async execute() {
      const files = bridge.getTempFiles();
      return {
        content: [{
          type: "text",
          text: files.length
            ? files.map(file => file.id + "  " + file.path + "  (" + file.size + " bytes)").join("\n")
            : "No temporary files are available for this session."
        }],
        details: { files }
      };
    }
  });

  pi.registerTool({
    name: "companion_delete_temp_file",
    label: "Delete companion temp file",
    description: "Delete one user-uploaded temporary file from this session sandbox by opaque file id.",
    parameters: DeleteTempFileParams,
    executionMode: "sequential",
    async execute(_toolCallId, params) {
      const result = await bridge.deleteTempFile(params.fileId);
      return {
        content: [{ type: "text", text: result.ok ? "Temporary file deleted." : "Delete failed: " + (result.error ?? "unknown error") }],
        details: result
      };
    }
  });

  async function setSharing(enabled: boolean, ctx: ExtensionContext, persist = true) {
    const generation = ++sharingGeneration;
    bridge.setContext(ctx);
    if (!enabled) {
      if (persist) pi.appendEntry("companion:sharing", { enabled: false, sessionId: bridge.sessionId });
      bridge.setRemoteEnabled(false);
      ctx.ui.notify("Remote control disabled; Pi continues locally. The daemon remains available.", "info");
      return;
    }
    const currentBridge = bridge;
    const up = await ensureDaemon((message, level = "info") => ctx.ui.notify(message, level));
    if (bridge !== currentBridge || generation !== sharingGeneration) return;
    if (!up) {
      ctx.ui.notify("Pi Companion daemon is not reachable at " + adminHttpUrl(), "warning");
      return;
    }
    if (persist) pi.appendEntry("companion:sharing", { enabled: true, sessionId: bridge.sessionId });
    bridge.activate();
    bridge.setRemoteEnabled(true);
    void quotas.refresh(ctx);
    void bridge.connect();
    ctx.ui.notify("Remote control enabled for this session: " + adminHttpUrl(), "info");
  }

  pi.registerCommand("companion", {
    description:
      "Enable Companion for this session and show the dashboard address (`/companion off` to stop sharing, " +
      "`/companion uninstall [--purge]` to remove the background service and daemon)",
    handler: async (args, ctx) => {
      const mode = args.trim().toLowerCase();
      if (mode === "uninstall" || mode === "uninstall --purge") {
        const { uninstallBackgroundService } = await import("./background-service.ts");
        const result = await uninstallBackgroundService({ purge: mode.endsWith("--purge") });
        const removed = result.removed.length ? result.removed.join(", ") : "nothing it could find";
        const kept = result.kept.length ? " Kept: " + result.kept.join(", ") + "." : "";
        ctx.ui.notify("Companion uninstall removed: " + removed + "." + kept, "info");
        return;
      }
      await setSharing(mode !== "off", ctx);
    }
  });

  pi.registerCommand("remote-control", {
    description: "Toggle remote control for this Pi session",
    handler: async (args, ctx) => {
      const mode = args.trim().toLowerCase();
      if (mode && mode !== "on" && mode !== "off") {
        ctx.ui.notify("Usage: /remote-control [on|off]", "warning");
        return;
      }
      await setSharing(mode === "on" || (mode !== "off" && !bridge.isRemoteEnabled()), ctx);
    }
  });
}
