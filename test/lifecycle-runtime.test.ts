import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

// Execute the real extension and bridge with an in-memory transport and daemon spy.
const dataModule = (source: string) => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const state = { probes: 0, sockets: [] as any[], deferProbe: false, resolveProbe: undefined as (() => void) | undefined };
(globalThis as any).__companionLifecycleTest = state;
const daemon = dataModule(`
  export function adminHttpUrl() { return 'http://localhost:43721'; }
  export async function ensureDaemon() {
    const state = globalThis.__companionLifecycleTest;
    state.probes++;
    if (state.deferProbe) return new Promise(resolve => { state.resolveProbe = () => resolve(true); });
    return true;
  }
`);
const socket = dataModule(`
  import { EventEmitter } from 'node:events';
  export default class Socket extends EventEmitter {
    static OPEN = 1;
    readyState = 0;
    frames = [];
    constructor(url) { super(); this.url = url; globalThis.__companionLifecycleTest.sockets.push(this); }
    send(frame) { this.frames.push(JSON.parse(frame)); }
    close() { this.readyState = 3; this.emit('close'); }
  }
`);
const transpile = (path: string) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
}).outputText;
const ask = new URL('../src/ask.ts', import.meta.url).href;
const bridge = dataModule(transpile('../src/bridge.ts')
  .replace('from "ws"', `from ${JSON.stringify(socket)}`)
  .replace('from "./ask.js"', `from ${JSON.stringify(ask)}`)
  .replace('from "./daemon.js"', `from ${JSON.stringify(daemon)}`)
  .replace('from "./telemetry.js"', `from ${JSON.stringify(new URL('../src/telemetry.ts', import.meta.url).href)}`)
  .replace('from "./popup.js"', `from ${JSON.stringify(new URL('../src/popup.ts', import.meta.url).href)}`)
  .replace('from "./background-work.js"', `from ${JSON.stringify(new URL('../src/background-work.ts', import.meta.url).href)}`)
  .replace('from "./git-changes.js"', `from ${JSON.stringify(new URL('../src/git-changes.ts', import.meta.url).href)}`)
  .replace('from "./session-changes.js"', `from ${JSON.stringify(new URL('../src/session-changes.ts', import.meta.url).href)}`)
  .replace('from "./session-tasks.js"', `from ${JSON.stringify(new URL('../src/session-tasks.ts', import.meta.url).href)}`)
  // **Every relative import has to be named here**, because this module is assembled as a `data:` URL and
  // relative specifiers cannot resolve from one. A new import in `bridge.ts` that is not listed breaks
  // whichever test happened to load it first -- silently, as eleven unrelated failures.
  .replace('from "./federated-pending.js"', `from ${JSON.stringify(new URL('../src/federated-pending.ts', import.meta.url).href)}`)
  .replace('from "./permission-mode.js"', `from ${JSON.stringify(new URL('../src/permission-mode.ts', import.meta.url).href)}`)
  .replace('from "./title.js"', `from ${JSON.stringify(new URL('../src/title.ts', import.meta.url).href)}`)
  .replace('from "./env.ts"', `from ${JSON.stringify(new URL('../src/env.ts', import.meta.url).href)}`));
const extension = dataModule(transpile('../src/index.ts')
  .replace('from "typebox"', `from ${JSON.stringify(import.meta.resolve('typebox'))}`)
  .replace('from "./ask.js"', `from ${JSON.stringify(ask)}`)
  .replace('from "./bridge.js"', `from ${JSON.stringify(bridge)}`)
  .replace('from "./daemon.js"', `from ${JSON.stringify(daemon)}`)
  .replace('from "./automation.ts"', `from ${JSON.stringify(new URL('../src/automation.ts', import.meta.url).href)}`)
  .replace('from "./provider-status.ts"', `from ${JSON.stringify(new URL('../src/provider-status.ts', import.meta.url).href)}`)
  .replace('from "./background-feed.ts"', `from ${JSON.stringify(new URL('../src/background-feed.ts', import.meta.url).href)}`)
  .replace('from "./env.ts"', `from ${JSON.stringify(new URL('../src/env.ts', import.meta.url).href)}`));

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test('task projection is cached by session and branch leaf, not replayed on idle refresh', async () => {
  const { CompanionBridge } = await import(bridge);
  const entries: any[] = [];
  let reads = 0, sessionId = 'first';
  let leafId: string | null = null;
  const instance = new CompanionBridge({ getSessionName: () => 'Task cache', getCommands: () => [] } as any);
  instance.setContext({ cwd: '/project', sessionManager: {
    getSessionId: () => sessionId, getLeafId: () => leafId,
    getBranch: () => { reads++; return entries; }
  } } as any);
  try {
    const initialReads = reads;
    instance.refreshMetadata();
    instance.refreshMetadata();
    assert.equal(reads, initialReads, 'unchanged leaf reuses the task projection');
    entries.push({ type: 'custom', customType: 'pi-jar.task', data: { v: 1, op: 'add', id: 'task', title: 'Review' } });
    leafId = 'new-leaf';
    instance.refreshMetadata();
    assert.equal(reads, initialReads + 1);
    assert.equal((instance as any).snapshot.tasks[0].title, 'Review');
    sessionId = 'second';
    entries.length = 0;
    instance.refreshMetadata();
    assert.equal(reads, initialReads + 2, 'same leaf in another session cannot reuse old tasks');
    assert.deepEqual((instance as any).snapshot.tasks, []);
  } finally { instance.close(); }
});

test('custom popup frames and input round-trip through the live bridge transport', async () => {
  const { CompanionBridge } = await import(bridge);
  const previousProbes = state.probes;
  const previousSockets = state.sockets.length;
  let component: any;
  let text = 'initial';
  const ui: any = {
    select: async () => undefined, confirm: async () => false, input: async () => undefined,
    custom: (factory: any) => new Promise(resolve => {
      Promise.resolve(factory({ requestRender() { component?.render(80); } }, {}, {}, resolve)).then(value => {
        component = value;
        component.render(80);
      });
    })
  };
  const instance = new CompanionBridge({ getSessionName: () => undefined, getCommands: () => [] } as any);
  instance.setContext({ cwd: '/project/demo', hasUI: true, isIdle: () => true, ui } as any);
  instance.setRemoteEnabled(true);
  instance.activate();
  await instance.connect();
  const socket = state.sockets.at(-1);
  socket.readyState = 1;
  socket.emit('open');
  try {
    const answer = ui.custom((_tui: any, _theme: any, _keys: any, done: any) => ({
      invalidate() {}, render: () => [text],
      handleInput(data: string) { if (data === '\x1b') done({ kind: 'cancel' }); else text = data; }
    }));
    await nextTurn();
    const frame = socket.frames.findLast((frame: any) => frame.session?.popups?.length)?.session.popups[0];
    assert.deepEqual(frame.lines, ['initial']);
    socket.emit('message', JSON.stringify({ type: 'command', command: { type: 'popup_input', popupId: frame.id, data: 'remote' } }));
    await nextTurn();
    assert.equal(text, 'remote');
    socket.emit('message', JSON.stringify({ type: 'command', command: { type: 'popup_close', popupId: frame.id } }));
    assert.deepEqual(await answer, { kind: 'cancel' });
    assert.deepEqual(socket.frames.at(-1).session.popups, []);
  } finally {
    instance.close();
    state.probes = previousProbes;
    state.sockets.splice(previousSockets);
  }
});

test('daemon-owned RPC automation can ask without activating a companion bridge', async () => {
  const { default: install } = await import(extension);
  const tools: Record<string, any> = {};
  install({ events: { on: () => {} }, on: () => {}, registerCommand: () => {}, registerTool: (tool: any) => { tools[tool.name] = tool; } });
  const original = process.env.GENTLE_COMPANION_AUTOMATION_RUN_ID;
  const sockets = state.sockets.length, probes = state.probes;
  const dialogs: string[] = [];
  const ctx = { mode: 'rpc', ui: {
    select: async (title: string) => { dialogs.push(title); return 'Ship'; },
    confirm: async (_title: string, message: string) => message.includes('One'),
    input: async (title: string) => { dialogs.push(title); return 'Custom'; }
  } };
  try {
    process.env.GENTLE_COMPANION_AUTOMATION_RUN_ID = 'run-123';
    const result = await tools.companion_ask_user.execute('tool', { questions: [
      { question: 'Release?', options: ['Ship', 'Wait'] },
      { question: 'Targets?', options: ['One', 'Two'], multiSelect: true, allowCustom: false },
      { question: 'Notes?' }
    ] }, undefined, undefined, ctx);
    assert.equal(Object.values(result.details.answers).flat().join(','), 'Ship,One,Custom');
    assert.equal(state.sockets.length, sockets);
    assert.equal(state.probes, probes);
    delete process.env.GENTLE_COMPANION_AUTOMATION_RUN_ID;
    const inactive = await tools.companion_ask_user.execute('tool', { question: 'Release?' }, undefined, undefined, ctx);
    assert.match(inactive.content[0].text, /not enabled/);
  } finally {
    if (original === undefined) delete process.env.GENTLE_COMPANION_AUTOMATION_RUN_ID; else process.env.GENTLE_COMPANION_AUTOMATION_RUN_ID = original;
  }
});

async function sharedLifecycleSession(options: { models?: Array<{ id: string; provider: string; name: string }>; permissionMode?: any; commands?: Array<{ name: string; description?: string; source: string }>; onUserMessage?: (text: string, ctx: any, sendOptions: any) => void; shareEnv?: boolean } = {}) {
  const socketCount = state.sockets.length;
  const probeCount = state.probes;
  (globalThis as any).__companionLifecycleTest = state;
  const { default: install } = await import(extension);
  const events: Record<string, (event: any, ctx: any) => any> = {};
  const commands: Record<string, any> = {};
  const submissions: Array<{ text: string; options: any }> = [];
  const modelChanges: any[] = [];
  const thinkingLevelChanges: string[] = [];
  const bus: Record<string, (value: unknown) => void> = {};
  if (options.permissionMode) bus['gentle:yolo:host-ui'] = (request: any) => request.respond(options.permissionMode);
  let idle = true;
  let aborts = 0;
  let pendingNotify: NodeJS.Timeout | undefined;
  const notices: string[] = [];
  const ctx: any = {
    cwd: '/project/demo', hasUI: true, isIdle: () => idle,
    modelRegistry: { getAvailable: () => options.models ?? [] },
    // The session's own abort: the bridge calls `ctx.abort()` for the `abort` command, and a fake
    // ctx without it made that frame indistinguishable from one nobody handled.
    abort: () => { aborts += 1; },
    ui: { notify(message: string) { notices.push(String(message)); }, select: async () => undefined, confirm: async () => false,
      input: async () => undefined, custom: async () => undefined, setStatus() {} }
  };
  install({
    getSessionName: () => undefined, getCommands: () => options.commands ?? [], appendEntry() {},
    setModel: async (model: any) => { modelChanges.push(model); ctx.model = model; return true; },
    setThinkingLevel: (level: string) => { thinkingLevelChanges.push(level); ctx.thinkingLevel = level; },
    events: {
      on: (channel: string, handler: (value: unknown) => void) => { bus[channel] = handler; },
      emit: (channel: string, value: unknown) => { (bus[channel] as ((value: unknown) => void) | undefined)?.(value); }
    },
    on: (name: string, handler: any) => { events[name] = handler; },
    registerCommand: (name: string, command: any) => { commands[name] = command; },
    registerTool() {},
    sendUserMessage: async (text: string, sendOptions: any) => {
      if (!idle && !sendOptions?.deliverAs) throw new Error('Busy submissions require deliverAs');
      submissions.push({ text, options: sendOptions });
      // Like Pi's runtime: pi.sendUserMessage resolves before an async extension command
      // handler notifies, so a notice relay that ends at the return would miss it.
      pendingNotify = setTimeout(() => options.onUserMessage?.(text, ctx, sendOptions), 5);
    }
  });
  const previousShare = process.env.GENTLE_COMPANION_SHARE;
  if (options.shareEnv) process.env.GENTLE_COMPANION_SHARE = '1';
  try {
    events.session_start({}, ctx);
  } finally {
    if (options.shareEnv) {
      if (previousShare === undefined) delete process.env.GENTLE_COMPANION_SHARE;
      else process.env.GENTLE_COMPANION_SHARE = previousShare;
    }
  }
  if (options.shareEnv) {
    for (let i = 0; i < 200 && state.sockets.length === socketCount; i++) await new Promise(resolve => setTimeout(resolve, 5));
  } else {
    await commands.companion.handler('', ctx);
  }
  await nextTurn();
  const socket = state.sockets.at(-1);
  socket.readyState = 1;
  socket.emit('open');
  return {
    events, ctx, commands, socket, submissions, notices, modelChanges, thinkingLevelChanges, bus,
    get aborts() { return aborts; },
    setIdle(value: boolean) { idle = value; },
    close() {
      if (pendingNotify) clearTimeout(pendingNotify);
      events.session_shutdown({}, ctx);
      state.sockets.splice(socketCount);
      state.probes = probeCount;
    }
  };
}

test('session stays active through startup, retry and queued work until settlement', async () => {
  const app = await sharedLifecycleSession();
  try {
    app.setIdle(false);
    assert.ok(app.events.before_agent_start, 'startup has a busy-status handler');
    app.events.before_agent_start({ messageType: 'user', prompt: 'Review' }, app.ctx);
    assert.equal(app.socket.frames.at(-1).session.status, 'active');
    app.events.agent_start({}, app.ctx);
    app.events.agent_end({ messages: [] }, app.ctx);
    assert.equal(app.socket.frames.findLast((frame: any) => frame.session?.status).session.status, 'active');
    assert.equal(app.socket.frames.at(-1).event, 'agent.end', 'low-level activity remains visible');
    app.events.agent_start({}, app.ctx);
    app.events.agent_end({ messages: [] }, app.ctx);
    assert.equal(app.socket.frames.findLast((frame: any) => frame.session?.status).session.status, 'active');
    app.setIdle(true);
    app.events.agent_settled({ aborted: false }, app.ctx);
    assert.equal(app.socket.frames.findLast((frame: any) => frame.session?.status).session.status, 'idle');
    assert.deepEqual(app.socket.frames.at(-1), { type: 'event', event: 'agent.settled', payload: { aborted: false } });
    app.setIdle(false);
    app.events.before_agent_start({ messageType: 'custom', message: {} }, app.ctx);
    assert.equal(app.socket.frames.at(-1).session.status, 'active');
    app.setIdle(true);
    app.events.agent_settled({ aborted: true }, app.ctx);
    assert.equal(app.socket.frames.findLast((frame: any) => frame.session?.status).session.status, 'idle', 'aborted runs settle too');
    assert.deepEqual(app.socket.frames.at(-1).payload, { aborted: true });
  } finally { app.close(); }
});

for (const command of [
  { type: 'prompt', text: 'Review changes', expected: 'Review changes', delivery: 'followUp' },
  { type: 'plan', text: 'Review changes', expected: '/plan Review changes', delivery: 'followUp' },
  { type: 'plan', text: '  ', expected: '/plan', delivery: 'followUp' },
  { type: 'steer', text: 'Focus on auth', expected: 'Focus on auth', delivery: 'steer' }
]) {
  test(`remote ${command.type} (${JSON.stringify(command.text)}) submits safely while idle or starting`, async () => {
    const app = await sharedLifecycleSession();
    try {
      for (const idle of [true, false]) {
        app.setIdle(idle);
        app.socket.emit('message', JSON.stringify({ type: 'command', command }));
        await nextTurn();
      }
      assert.deepEqual(app.submissions.map(submission => ({ text: submission.text, delivery: submission.options?.deliverAs })), [
        { text: command.expected, delivery: command.delivery },
        { text: command.expected, delivery: command.delivery }
      ]);
      assert.equal(app.socket.frames.some((frame: any) => frame.type === 'error'), false);
    } finally { app.close(); }
  });
}

test('a remote extension command runs through Pi and its notices return as command.notice', async () => {
  const app = await sharedLifecycleSession({
    commands: [{ name: 'gentle:design', description: 'Design canvas', source: 'extension' }],
    onUserMessage: (text, ctx) => {
      if (text.startsWith('/gentle:design')) ctx.ui.notify('Design canvas: http://127.0.0.1:44983/tok/d/gentle-graph/', 'info');
      else ctx.ui.notify('ordinary notice during a prompt', 'info');
    }
  });
  try {
    app.socket.emit('message', JSON.stringify({ type: 'command', command: { type: 'prompt', text: '/gentle:design ' } }));
    await nextTurn();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(app.submissions.at(-1)!.text, '/gentle:design ');
    assert.equal(app.submissions.at(-1)!.options.expandPromptTemplates, true);
    const notices = () => app.socket.frames.filter((frame: any) => frame.event === 'command.notice');
    assert.deepEqual(notices().at(-1)!.payload, { text: 'Design canvas: http://127.0.0.1:44983/tok/d/gentle-graph/', level: 'info' });
    assert.ok(app.notices.includes('Design canvas: http://127.0.0.1:44983/tok/d/gentle-graph/'), 'the terminal notification still happens');

    app.socket.emit('message', JSON.stringify({ type: 'command', command: { type: 'steer', text: '/gentle:design open' } }));
    await nextTurn();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(app.submissions.at(-1)!.options.deliverAs, 'steer');
    assert.equal(notices().length, 2);

    app.socket.emit('message', JSON.stringify({ type: 'command', command: { type: 'prompt', text: 'hello' } }));
    await nextTurn();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(notices().length, 2);
    assert.ok(app.notices.includes('ordinary notice during a prompt'));
  } finally { app.close(); }
});

test('sharing off is sharing_off and a real session shutdown emits session.shutdown', async () => {
  const app = await sharedLifecycleSession();
  try {
    await app.commands['remote-control'].handler('off', app.ctx);
    await nextTurn();
    assert.deepEqual(app.socket.frames.at(-1).session, { remoteEnabled: false, status: 'sharing_off' });

    await app.commands['remote-control'].handler('on', app.ctx);
    await nextTurn();
    const resumed = state.sockets.at(-1);
    resumed.readyState = 1;
    resumed.emit('open');
    await nextTurn();
    assert.equal(resumed.frames[0].session.status, 'idle');

    app.events.session_shutdown({ type: 'session_shutdown', reason: 'quit' }, app.ctx);
    await nextTurn();
    const shutdown = resumed.frames.findLast((frame: any) => frame.type === 'event' && frame.event === 'session.shutdown');
    assert.equal(shutdown?.payload?.reason, 'quit');
    assert.equal(resumed.frames.some((frame: any) => frame.session?.status === 'stopped'), false, 'shutdown is an explicit event, not the legacy stopped status');
    // Phase 0 renamed the one over-status: `stopped` became `ended`, and the bridge still does not
    // claim either one. The daemon derives `ended` from the `session.shutdown` event asserted above.
    assert.equal(resumed.frames.some((frame: any) => frame.session?.status === 'ended'), false, 'the bridge sends no ended status of its own');
  } finally { app.close(); }
});

test('GENTLE_COMPANION_SHARE=1 shares the session at startup without a command', async () => {
  const before = state.sockets.length;
  const app = await sharedLifecycleSession({ shareEnv: true });
  try {
    assert.equal(state.sockets.length, before + 1, 'the session connects on its own');
    assert.equal(app.socket.frames[0].type, 'register');
    assert.equal(app.socket.frames[0].session.remoteEnabled, true);
    assert.equal(app.socket.frames[0].session.status, 'idle');
  } finally { app.close(); }
});

test('in an RPC session ui.custom cancels with a visible notice instead of disappearing', async () => {
  const app = await sharedLifecycleSession();
  try {
    app.ctx.mode = 'rpc';
    let built = false;
    const result = await app.ctx.ui.custom(() => { built = true; return undefined; });
    assert.equal(result, undefined);
    assert.equal(built, false, 'the custom component never runs in RPC');
    const notice = app.socket.frames.findLast((frame: any) => frame.type === 'event' && frame.event === 'command.notice');
    assert.match(notice.payload.text, /needs the TUI/);
  } finally { app.close(); }
});

test('unknown server messages and a malformed command do not break the bridge', async () => {
  const app = await sharedLifecycleSession();
  try {
    app.socket.emit('message', JSON.stringify({ type: 'future.event', payload: {} }));
    app.socket.emit('message', JSON.stringify({ type: 'command' }));
    app.socket.emit('message', JSON.stringify({ type: 'command', command: { nope: 1 } }));
    await nextTurn();
    assert.equal(app.socket.frames.some((frame: any) => frame.type === 'error'), false, 'an unknown message must not become an error frame');
    app.socket.emit('message', JSON.stringify({ type: 'command', command: { type: 'prompt', text: 'still works' } }));
    await nextTurn();
    assert.equal(app.submissions.at(-1)!.text, 'still works');
  } finally { app.close(); }
});

test('register announces the settings capability to the daemon', async () => {
  const app = await sharedLifecycleSession();
  try {
    const register = app.socket.frames.find((frame: any) => frame.type === 'register');
    assert.equal(register?.type, 'register');
    assert.ok(register.features.includes('settings'));
  } finally { app.close(); }
});

test('a reload shutdown does not announce a terminal session end; a real quit does', async () => {
  const reloaded = await sharedLifecycleSession();
  try {
    reloaded.events.session_shutdown({ type: 'session_shutdown', reason: 'reload' }, reloaded.ctx);
    await nextTurn();
    assert.equal(reloaded.socket.frames.some((frame: any) => frame.type === 'event' && frame.event === 'session.shutdown'), false, 'reload must not end the session');
  } finally { reloaded.close(); }
  const quit = await sharedLifecycleSession();
  try {
    quit.events.session_shutdown({ type: 'session_shutdown', reason: 'quit' }, quit.ctx);
    await nextTurn();
    assert.equal(quit.socket.frames.some((frame: any) => frame.type === 'event' && frame.event === 'session.shutdown'), true, 'quit still announces the explicit end');
  } finally { quit.close(); }
});

test('remote abort stops the turn instead of submitting anything', async () => {
  // The console's Stop control and Esc both send this frame, and what makes them honest is that
  // the bridge answers it with the session's own abort -- not with an empty prompt, and not with
  // nothing at all, which is what a type nobody dispatches would do.
  const app = await sharedLifecycleSession();
  try {
    for (const idle of [false, true]) {
      app.setIdle(idle);
      app.socket.emit('message', JSON.stringify({ type: 'command', command: { type: 'abort' } }));
      await nextTurn();
    }
    assert.equal(app.aborts, 2, 'the session abort ran once per frame');
    assert.equal(app.submissions.length, 0, 'and nothing was sent as a message');
    assert.equal(app.socket.frames.some((frame: any) => frame.type === 'error'), false, 'and no error was reported');
  } finally { app.close(); }
});

test('daemon starts privately and remote-control alone shares with safe session resets', async () => {
  const { default: install } = await import(extension);
  const events: Record<string, (event: any, ctx: any) => any> = {};
  const commands: Record<string, any> = {};
  const tools: Record<string, any> = {};
  const notices: string[] = [];
  let prompts = 0;
  let sessionName: string | undefined = 'Workspace polish';
  const bus: Record<string, (data: any) => void> = {};
  const branch: any[] = [];
  const ctx = {
    cwd: '/project/demo', hasUI: true, isIdle: () => true,
    sessionManager: { getBranch: () => branch, getEntries: () => branch },
    model: { id: 'initial-model' } as { id: string } | undefined, thinkingLevel: 'medium' as string | undefined,
    ui: {
      notify: (message: string) => notices.push(message),
      select: async () => undefined, confirm: async () => false,
      input: async () => undefined, custom: async () => undefined,
      setStatus: (_key: string, _value: string | undefined) => {}
    }
  };
  const originalSelect = ctx.ui.select;
  const originalStatus = ctx.ui.setStatus;
  install({
    getSessionName: () => sessionName,
    appendEntry: (customType: string, data: unknown) => { branch.push({ type: 'custom', customType, data }); },
    events: { on: (channel: string, fn: any) => { bus[channel] = fn; }, emit: () => {} },
    sendUserMessage: async () => { prompts++; },
    on: (name: string, fn: any) => { events[name] = fn; },
    registerCommand: (name: string, command: any) => { commands[name] = command; },
    registerTool: (tool: any) => { tools[tool.name] = tool; }
  });
  events.session_start({}, ctx);
  events.agent_start({}, ctx);
  events.agent_end({}, ctx);
  events.model_select({}, ctx);
  await commands.companion.handler('off', ctx);
  await nextTurn();
  assert.equal(state.probes, 1, 'session startup checks the daemon independently of sharing');
  assert.equal(state.sockets.length, 0);
  assert.equal(ctx.ui.select, originalSelect, 'dialog wrappers are deferred too');

  await commands['remote-control'].handler('', ctx);
  await nextTurn();
  assert.ok(state.probes > 1);
  assert.equal(state.sockets.length, 1);
  const live = state.sockets[0];
  live.readyState = 1;
  live.emit('open');
  assert.equal(live.frames[0].session.remoteEnabled, true);
  assert.equal(live.frames[0].session.shortTitle, 'Workspace polish', 'existing Pi names survive session startup');
  assert.equal(live.frames[0].session.name, 'Workspace polish');
  assert.notEqual(ctx.ui.select, originalSelect);
  ctx.model = { id: 'new-model' };
  ctx.thinkingLevel = 'high';
  events.model_select({}, ctx);
  assert.equal(live.frames.at(-1).session.mainModel, 'new-model');
  assert.equal(live.frames.at(-1).session.effort, 'high');
  ctx.cwd = '/project/moved';
  events.thinking_level_select({}, ctx);
  assert.equal(live.frames.at(-1).session.cwd, '/project/moved');
  sessionName = undefined;
  events.session_info_changed({}, ctx);
  assert.equal(live.frames.at(-1).session.name, null, 'cleared titles do not stick in the browser');
  assert.equal(live.frames.at(-1).session.shortTitle, 'moved');
  bus['companion:telemetry']({ source: 'quota-extension', providers: [{ provider: 'codex', weekly: { usedPercent: 25 } }] });
  assert.equal(live.frames.at(-1).session.telemetry.providers[0].weekly.usedPercent, 25);
  bus['session:usage']({ source: 'other-footer', cost: { amount: 1.25 }, context: { percent: 40 } });
  assert.equal(live.frames.at(-1).session.telemetry.cost.amount, 1.25);
  assert.equal(live.frames.at(-1).session.telemetry.providers[0].provider, 'codex');
  const beforeWrongSession = live.frames.length;
  bus['companion:telemetry']({ sessionId: 'some-other-session', cost: 999 });
  assert.equal(live.frames.length, beforeWrongSession);
  ctx.ui.setStatus('another-footer', 'ctx 51% | cost $2.50');
  sessionName = 'Auto refreshed while idle';
  ctx.cwd = '/project/idle-move';
  ctx.model = { id: 'idle-model' };
  ctx.thinkingLevel = 'low';
  await new Promise(resolve => setTimeout(resolve, 1100));
  const refreshed = live.frames.at(-1).session;
  assert.equal(refreshed.name, sessionName);
  assert.equal(refreshed.cwd, ctx.cwd);
  assert.equal(refreshed.mainModel, 'idle-model');
  assert.equal(refreshed.effort, 'low');
  assert.equal(refreshed.telemetry.cost.amount, 2.5);
  assert.equal(refreshed.telemetry.context, undefined, 'switching models invalidates old extension context estimates');
  ctx.ui.setStatus('another-footer', 'ctx 51% | cost $2.50');
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal(live.frames.at(-1).session.telemetry.context.percent, 51);
  events.session_compact({}, ctx);
  assert.equal(live.frames.at(-1).session.telemetry.context, undefined, 'compaction clears fallback context when native usage is unavailable');
  assert.equal(live.frames.at(-1).session.telemetry.cost.amount, 2.5);
  ctx.model = undefined;
  ctx.thinkingLevel = undefined;
  events.model_select({}, ctx);
  assert.equal(live.frames.at(-1).session.mainModel, null, 'missing models explicitly clear browser metadata');
  assert.equal(live.frames.at(-1).session.effort, null, 'missing effort explicitly clears browser metadata');
  const unchanged = live.frames.length;
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal(live.frames.length, unchanged, 'unchanged idle metadata does not flood the transport');
  await commands.companion.handler('', ctx);
  assert.equal(state.sockets.length, 1, 'repeated activation does not duplicate sockets');

  events.tool_execution_end({ toolCallId: 'shell-1', toolName: 'jar_shell', isError: false, result: {
    content: [{ type: 'text', text: 'output'.repeat(500) }],
    details: { jobs: [{ id: 's1', name: 'dev server', status: 'running' }] }
  } }, ctx);
  const shells = live.frames.findLast((frame: any) => frame.session?.backgroundWork)?.session.backgroundWork.shells;
  assert.deepEqual(shells.map(({ startedAt, ...item }: any) => item), [{ id: 's1', name: 'dev server', state: 'running' }]);
  assert.ok(Number.isFinite(shells[0].startedAt));
  assert.equal(live.frames.at(-1).payload.result.length, 3000, 'shell output is not cut to the old 1200-character preview');
  events.tool_execution_update({ toolName: 'jar_delegate', partialResult: { details: {
    batch: 'a', runs: [{ index: 0, name: 'scout', state: 'working' }]
  } } }, ctx);
  assert.equal(live.frames.at(-1).session.backgroundWork.agents.length, 1);
  events.message_end({ message: { role: 'custom', customType: 'pi-jar.subagent', details: { events: [{ key: 'delegate-a-0', turn: 1 }] } } }, ctx);
  assert.equal(live.frames.at(-1).session.backgroundWork.agents[0].state, 'idle');
  events.message_end({ message: { role: 'custom', customType: 'pi-jar.shell', details: { events: [{ id: 's1', status: 'exited' }] } } }, ctx);
  assert.equal(live.frames.at(-1).session.backgroundWork.shells[0].state, 'exited');
  // Gentle Shell's desktop feed pushes the same jobs and agents objects its snapshot file holds.
  bus['gentle-ai:desktop-feed']({
    digest: 'abc', identity: { sessionId: 'x', agentDir: '/tmp' },
    jobs: { running: [{ id: 'g1', label: 'cargo test', startedAt: 1_700_000_000_000, elapsedMs: 10 }], recent: [] },
    agents: { items: [{ id: 'ga1', name: 'scout', state: 'running' }], active: 1, spend: { runs: 1, tokens: 0, cost: 0 } }
  });
  const fed = live.frames.at(-1).session.backgroundWork;
  assert.ok(fed.shells.some((item: any) => item.id === 'g1' && item.name === 'cargo test' && item.state === 'running'), 'desktop feed jobs reach the card under their label');
  assert.ok(fed.agents.some((item: any) => item.id === 'ga1' && item.state === 'working'), 'desktop feed agent states map onto the card');

  const nativeTask = { id: 'native-task', title: 'Review changes', status: 'in_progress' };
  branch.push({ type: 'custom', customType: 'pi-jar.task', data: { v: 1, op: 'write', items: [nativeTask] } });
  events.tool_execution_end({ toolCallId: 'task-1', toolName: 'jar_todo', isError: false, result: { details: { items: [] } } }, ctx);
  assert.deepEqual(live.frames.findLast((frame: any) => frame.session?.tasks)?.session.tasks, [nativeTask], 'native task history is authoritative, not truncated tool previews');
  const externalTask = { id: 'external-task', title: 'Run checks', status: 'completed' };
  bus['companion:tasks']({ items: [externalTask] });
  assert.deepEqual(live.frames.at(-1).session.tasks, [externalTask]);
  assert.equal(branch.at(-1).customType, 'companion.tasks', 'compatible task snapshots persist on the active branch');
  const taskFrames = live.frames.length;
  bus['companion:tasks']({ items: [{ id: 'bad' }] });
  bus['companion:tasks']({ sessionId: 'another-session', items: [] });
  assert.equal(live.frames.length, taskFrames, 'malformed or mismatched snapshots cannot clear valid tasks');

  const probes = state.probes;
  await commands['remote-control'].handler('', ctx);
  assert.deepEqual(live.frames.at(-1).session, { remoteEnabled: false, status: 'sharing_off' });
  assert.equal(live.readyState, 1, 'sharing off keeps the WebSocket open as a dormant control channel');
  assert.equal(ctx.ui.select, originalSelect, 'remote off restores local dialogs');
  assert.equal(ctx.ui.setStatus, originalStatus, 'remote off restores extension status producers');
  live.emit('message', JSON.stringify({ type: 'command', command: { type: 'prompt', text: 'stale control' } }));
  await nextTurn();
  assert.equal(prompts, 0, 'a dormant channel ignores queued controls');
  assert.equal(state.probes, probes);
  assert.equal(state.sockets.length, 1, 'dormant channel does not reconnect or spawn');
  const beforeEnable = live.frames.length;
  live.emit('message', JSON.stringify({ type: 'command', command: { type: 'session.reactivate' } }));
  for (let i = 0; i < 100 && !live.frames.slice(beforeEnable).some((frame: any) => frame.session?.remoteEnabled === true); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(state.sockets.length, 1, 're-enabling uses the dormant socket instead of opening another');
  const enabled = live.frames.slice(beforeEnable).findLast((frame: any) => frame.session?.remoteEnabled === true);
  assert.equal(enabled.session.status, 'idle');
  assert.ok(live.frames.slice(beforeEnable).some((frame: any) => frame.session?.remoteEnabled === true));
  assert.notEqual(ctx.ui.select, originalSelect);
  await commands.companion.handler('off', ctx);
  assert.equal(live.readyState, 1, '/companion off keeps the same dormant channel');
  events.session_start({}, ctx);
  assert.equal(live.readyState, 3, 'a session switch closes the old bridge socket');
  assert.equal(ctx.ui.select, originalSelect, 'switch restores terminal dialogs');
  events.agent_start({}, ctx);
  await nextTurn();
  assert.ok(state.probes > probes, 'new session checks daemon availability without inheriting sharing');
  assert.equal(state.sockets.length, 1);
  state.deferProbe = true;
  const pendingEnable = commands.companion.handler('', ctx);
  await nextTurn();
  assert.ok(state.resolveProbe);
  await commands.companion.handler('off', ctx);
  state.deferProbe = false;
  state.resolveProbe();
  await pendingEnable;
  await nextTurn();
  assert.equal(state.sockets.length, 1, 'a late daemon probe cannot undo a newer sharing-off command');
  assert.equal(ctx.ui.select, originalSelect);
  events.session_shutdown({}, ctx);
  delete (globalThis as any).__companionLifecycleTest;
});

test('resume restores opt-in and stable identity, explicit off persists, and titles follow prompts and renames', async () => {
  (globalThis as any).__companionLifecycleTest = state;
  const { default: install } = await import(extension);
  const base = state.sockets.length;
  const history = new Map<string, any[]>([['session-one', []], ['session-two', []]]);
  const branches = new Map<string, any[]>([['session-one', []], ['session-two', []]]);
  let id = 'session-one';
  let name: string | undefined;
  const ctx: any = {
    cwd: '/project/demo', hasUI: true, isIdle: () => true,
    sessionManager: {
      getSessionId: () => id, getEntries: () => history.get(id), getBranch: () => branches.get(id)
    },
    ui: { notify() {}, select: async () => undefined, confirm: async () => false,
      input: async () => undefined, custom: async () => undefined, setStatus() {} }
  };
  function launch() {
    const events: Record<string, any> = {}, commands: Record<string, any> = {};
    install({
      getSessionName: () => name, getCommands: () => [],
      appendEntry: (customType: string, data: unknown) => history.get(id)!.push({ type: 'custom', customType, data }),
      events: { on() {}, emit() {} }, on: (key: string, fn: any) => { events[key] = fn; },
      registerCommand: (key: string, command: any) => { commands[key] = command; }, registerTool() {}
    });
    return { events, commands };
  }
  function open() {
    const socket = state.sockets.at(-1);
    socket.readyState = 1;
    socket.emit('open');
    return socket;
  }
  let app = launch();
  try {
    app.events.session_start({}, ctx);
    await nextTurn();
    assert.equal(state.sockets.length, base, 'a fresh session is private');
    app.events.input({ text: 'Fix login\n  redirect handling', source: 'interactive' }, ctx);
    await app.commands['remote-control'].handler('on', ctx);
    await nextTurn();
    const first = open();
    assert.ok(first.url.endsWith('/ws/bridge/session-one'));
    assert.equal(first.frames[0].session.id, 'session-one');
    assert.equal(first.frames[0].session.shortTitle, 'Fix login redirect handling');
    branches.set(id, [{ type: 'message', message: { role: 'user', content: [
      { type: 'image', data: 'ignored' }, { type: 'text', text: 'Fix login\n  redirect handling' }
    ] } }]);
    app.events.input({ text: 'Now run tests' }, ctx);
    name = 'Authentication repair';
    app.events.session_info_changed({ name }, ctx);
    assert.equal(first.frames.at(-1).session.shortTitle, name);
    name = undefined;
    app.events.session_info_changed({ name }, ctx);
    assert.equal(first.frames.at(-1).session.shortTitle, 'Fix login redirect handling');
    const originalBranch = branches.get(id)!;
    branches.set(id, [{ type: 'message', message: { role: 'user', content: 'Review authorization flow' } }]);
    app.events.session_tree({}, ctx);
    assert.equal(first.frames.at(-1).session.shortTitle, 'Review authorization flow');
    branches.set(id, originalBranch);
    app.events.session_tree({}, ctx);
    app.events.session_shutdown({}, ctx);

    // A new Pi process resumes the same saved session, not a new dashboard row.
    app = launch();
    app.events.session_start({}, ctx);
    await nextTurn();
    const resumed = open();
    assert.equal(state.sockets.length, base + 2);
    assert.equal(resumed.url, first.url);
    assert.equal(resumed.frames[0].session.shortTitle, 'Fix login redirect handling');
    assert.equal(history.get(id)!.length, 1, 'restoration does not append another opt-in');

    // Switching to a different session must not inherit remote control.
    id = 'session-two';
    // Forked history can contain the original opt-in, but it belongs to another ID.
    history.set(id, [...history.get('session-one')!]);
    app.events.session_start({}, ctx);
    await nextTurn();
    assert.equal(state.sockets.length, base + 2);
    branches.set(id, [{ type: 'message', message: { role: 'user', content: 'Investigate payments' } }]);
    await app.commands.companion.handler('', ctx);
    await nextTurn();
    const second = open();
    assert.ok(second.url.endsWith('/ws/bridge/session-two'));
    assert.equal(second.frames[0].session.shortTitle, 'Investigate payments');

    id = 'session-one';
    app.events.session_start({}, ctx);
    await nextTurn();
    assert.equal(open().url, first.url);
    await app.commands['remote-control'].handler('off', ctx);
    app.events.session_shutdown({}, ctx);
    app = launch();
    const before = state.sockets.length;
    app.events.session_start({}, ctx);
    await nextTurn();
    assert.equal(state.sockets.length, before, 'explicit off survives restart');
    await app.commands['remote-control'].handler('on', ctx);
    await nextTurn();
    assert.equal(open().url, first.url, 're-enabling still uses the same identity');
  } finally {
    app.events.session_shutdown({}, ctx);
    delete (globalThis as any).__companionLifecycleTest;
  }
});

test('model-written titles are saved once and reused on resume without another model call', async () => {
  (globalThis as any).__companionLifecycleTest = state;
  const { default: install } = await import(extension);
  const prompt = 'please look into why the checkout page sometimes double charges customers after a retry and fix it';
  const history: any[] = [];
  const branch = [{ type: 'message', message: { role: 'user', content: prompt } }];
  let calls = 0;
  const ctx: any = {
    cwd: '/project/shop', hasUI: true, isIdle: () => true, model: { id: 'm' },
    modelRegistry: { hasConfiguredAuth: () => true, complete: async () => { calls++; return { content: [{ type: 'text', text: 'Fix checkout double charges' }] }; } },
    sessionManager: { getSessionId: () => 'titled', getEntries: () => history, getBranch: () => branch },
    ui: { notify() {}, select: async () => undefined, confirm: async () => false,
      input: async () => undefined, custom: async () => undefined, setStatus() {} }
  };
  function launch() {
    const events: Record<string, any> = {}, commands: Record<string, any> = {};
    install({
      getSessionName: () => undefined, getCommands: () => [],
      appendEntry: (customType: string, data: unknown) => history.push({ type: 'custom', customType, data }),
      events: { on() {}, emit() {} }, on: (key: string, fn: any) => { events[key] = fn; },
      registerCommand: (key: string, command: any) => { commands[key] = command; }, registerTool() {}
    });
    return { events, commands };
  }
  let app = launch();
  try {
    app.events.session_start({}, ctx);
    await app.commands['remote-control'].handler('on', ctx);
    for (let i = 0; i < 5; i++) await nextTurn();
    let socket = state.sockets.at(-1);
    socket.readyState = 1; socket.emit('open');
    for (let i = 0; i < 5; i++) await nextTurn();
    app.events.input({ text: 'continue' }, ctx);
    assert.equal(calls, 1);
    const saved = history.filter(entry => entry.customType === 'companion:title');
    assert.equal(saved.length, 1);
    assert.equal(saved[0].data.title, 'Fix checkout double charges');
    assert.ok(!JSON.stringify(saved[0].data).includes('checkout page'), 'the prompt itself is not duplicated');
    assert.equal(socket.frames.at(-1).session.shortTitle, 'Fix checkout double charges');
    app.events.session_shutdown({}, ctx);

    app = launch();
    app.events.session_start({}, ctx);
    for (let i = 0; i < 5; i++) await nextTurn();
    socket = state.sockets.at(-1);
    socket.readyState = 1; socket.emit('open');
    for (let i = 0; i < 5; i++) await nextTurn();
    assert.equal(socket.frames[0].session.shortTitle, 'Fix checkout double charges');
    assert.equal(calls, 1, 'resume reuses the saved title');
    assert.equal(history.filter(entry => entry.customType === 'companion:title').length, 1);
  } finally {
    app.events.session_shutdown({}, ctx);
    delete (globalThis as any).__companionLifecycleTest;
  }
});

test('native model and thinking level commands change only what this Pi session offers', async () => {
  const models = [{ id: 'gpt-test', provider: 'openai-codex', name: 'GPT Test' }];
  const app = await sharedLifecycleSession({ models });
  try {
    const registered = app.socket.frames.findLast((frame: any) => frame.type === 'register').session;
    assert.deepEqual(registered.availableModels, models, 'the snapshot lists the models this session can select');
    assert.equal(registered.mainModelProvider, null, 'no model yet is an explicit null, not a missing field');

    // A model this session has: selected, accepted with its requestId.
    app.socket.emit('message', JSON.stringify({ type: 'command', requestId: 'model-select-1', command: { type: 'model_select', modelId: 'openai-codex/gpt-test' } }));
    await nextTurn();
    assert.equal(app.modelChanges[0]?.id, 'gpt-test');
    assert.equal(app.socket.frames.findLast((frame: any) => frame.event === 'command.result').payload.status, 'accepted');

    // One it does not: refused before Pi is touched.
    app.socket.emit('message', JSON.stringify({ type: 'command', requestId: 'model-select-2', command: { type: 'model_select', modelId: 'not-available' } }));
    await nextTurn();
    assert.equal(app.modelChanges.length, 1);
    assert.equal(app.socket.frames.findLast((frame: any) => frame.event === 'command.result').payload.status, 'rejected');

    // Thinking effort: a name from Pi's ThinkingLevel is passed through and the snapshot's effort follows.
    app.ctx.thinkingLevel = 'medium';
    app.socket.emit('message', JSON.stringify({ type: 'command', requestId: 'think-level-1', command: { type: 'thinking_level', level: 'high' } }));
    await nextTurn();
    assert.deepEqual(app.thinkingLevelChanges, ['high']);
    assert.equal(app.socket.frames.findLast((frame: any) => frame.event === 'command.result').payload.status, 'accepted');
    assert.equal(app.socket.frames.findLast((frame: any) => frame.session?.effort).session.effort, 'high');

    // A name outside the enum never reaches Pi.
    app.socket.emit('message', JSON.stringify({ type: 'command', requestId: 'think-level-2', command: { type: 'thinking_level', level: 'turbo' } }));
    await nextTurn();
    assert.deepEqual(app.thinkingLevelChanges, ['high']);
    assert.equal(app.socket.frames.findLast((frame: any) => frame.event === 'command.result').payload.status, 'rejected');
  } finally { app.close(); }
});

test('an unreadable federated pending report marks the kept list stale instead of reading as none', async () => {
  const app = await sharedLifecycleSession();
  try {
    const entry = { peer: 'a'.repeat(64), ask: 'ask-1', session: 's-1' };
    // Mirrors the daemon: every session.update merges into what an earlier one said.
    const merged: Record<string, any> = {};
    const patch = () => {
      const frame = app.socket.frames.at(-1);
      assert.equal(frame.type, 'session.update');
      Object.assign(merged, frame.session);
      return merged;
    };

    app.bus['gentle-intercom:pending']({ asks: [entry] });
    assert.deepEqual(app.socket.frames.at(-1).session, { federatedAsks: [entry], federatedAsksStale: false });
    patch();

    // A report that cannot be read keeps the list and says it is stale -- it must never look like
    // «nothing waiting», which is the empty list with stale false.
    app.bus['gentle-intercom:pending']({ asks: [{ nonsense: true }] });
    assert.deepEqual(app.socket.frames.at(-1).session, { federatedAsksStale: true });
    patch();
    assert.deepEqual(merged.federatedAsks, [entry], 'the last good list survives the refusal');
    assert.equal(merged.federatedAsksStale, true);

    // The same unreadable report again does not send the flag twice.
    const before = app.socket.frames.length;
    app.bus['gentle-intercom:pending']({ asks: [{ nonsense: true }] });
    assert.equal(app.socket.frames.length, before);

    // An empty but readable report is a fact: nothing waiting, and not stale.
    app.bus['gentle-intercom:pending']({ asks: [] });
    assert.deepEqual(app.socket.frames.at(-1).session, { federatedAsks: [], federatedAsksStale: false });
  } finally { app.close(); }
});

test('the permission mode is read from gentle-shell and changed with a receipt', async () => {
  let mode = 'normal';
  const sets: string[] = [];
  const adapter = {
    read: async () => (mode === 'yolo' ? 'ON' : 'OFF'),
    toggle: async () => {},
    readSnapshot: async () => ({ yolo: mode === 'yolo' ? 'ON' : 'OFF', mode, defaultMode: 'normal' }),
    readMode: async () => mode,
    setMode: async (next: string) => { sets.push(next); mode = next; return true; },
    observe: () => () => {},
    dispose: () => {}
  };
  const app = await sharedLifecycleSession({ permissionMode: adapter });
  try {
    await nextTurn();
    assert.equal(
      app.socket.frames.findLast((frame: any) => frame.session?.permissionMode)?.session.permissionMode,
      'normal',
      'the snapshot carries the mode gentle-shell reported'
    );

    app.socket.emit('message', JSON.stringify({ type: 'command', requestId: 'permission-mode-1', command: { type: 'permission_mode', mode: 'yolo' } }));
    await nextTurn();
    assert.deepEqual(sets, ['yolo'], 'the adapter received the requested mode');
    assert.equal(app.socket.frames.findLast((frame: any) => frame.event === 'command.result').payload.status, 'accepted');
    assert.equal(
      app.socket.frames.findLast((frame: any) => frame.session?.permissionMode)?.session.permissionMode,
      'yolo'
    );

    // A name outside the enum never reaches gentle-shell.
    app.socket.emit('message', JSON.stringify({ type: 'command', requestId: 'permission-mode-2', command: { type: 'permission_mode', mode: 'bogus' } }));
    await nextTurn();
    assert.deepEqual(sets, ['yolo']);
    assert.equal(app.socket.frames.findLast((frame: any) => frame.event === 'command.result').payload.status, 'rejected');

    // A busy session refuses before the adapter is asked.
    app.setIdle(false);
    app.socket.emit('message', JSON.stringify({ type: 'command', requestId: 'permission-mode-3', command: { type: 'permission_mode', mode: 'normal' } }));
    await nextTurn();
    assert.deepEqual(sets, ['yolo']);
    app.setIdle(true);
  } finally { app.close(); }
});

test('without a permission-mode adapter the snapshot never claims a mode', async () => {
  const app = await sharedLifecycleSession();
  try {
    await nextTurn();
    assert.equal(app.socket.frames.some((frame: any) => frame.session && 'permissionMode' in frame.session), false);
    app.socket.emit('message', JSON.stringify({ type: 'command', requestId: 'permission-mode-9', command: { type: 'permission_mode', mode: 'yolo' } }));
    // discovery waits 100 ms for an answer before deciding the host cannot be controlled
    await new Promise(resolve => setTimeout(resolve, 150));
    const receipt = app.socket.frames.findLast((frame: any) => frame.event === 'command.result');
    assert.ok(receipt, 'a refusal still answers');
    assert.equal(receipt.payload.status, 'rejected');
  } finally { app.close(); }
});
