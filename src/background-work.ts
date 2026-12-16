import type { BackgroundWork } from './protocol.js';
import { DESKTOP_FEED_TOOL } from './background-feed.ts';

type Item = { id: string; name: string; state: string; startedAt?: number };
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/**
 * Gentle Shell's task states (gentle-shell lib/agents-protocol.ts TASK_STATUS) onto the four the
 * card knows: queued stays queued, running and waiting are working, completed and cancelled are
 * stopped, failed and timed_out are failed. An unknown state passes through as reported.
 */
const DESKTOP_AGENT_STATES: Record<string, string> = {
  queued: 'queued',
  running: 'working',
  waiting: 'working',
  completed: 'stopped',
  cancelled: 'stopped',
  failed: 'failed',
  timed_out: 'failed'
};

/**
 * Observe structured background work, never infer process liveness from transcript text.
 * Sources: Jar results (pi-jar.shell / pi-jar.subagent and their tools) and Gentle Shell's
 * desktop snapshot.
 */
export class BackgroundWorkTracker {
  private shells = new Map<string, Item>();
  private agents = new Map<string, Item>();

  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  ingest(tool: string, value: unknown) {
    const details = object(value);
    if (tool === DESKTOP_FEED_TOOL) {
      this.ingestDesktopFeed(details);
      return;
    }
    const name = tool.split(/[._]/).slice(-2).join('_');
    if ((name === 'jar_shell' || tool === 'pi-jar.shell') && Array.isArray(details.jobs)) {
      const ids = new Set(details.jobs.map(job => object(job).id));
      for (const job of details.jobs) this.upsert(this.shells, job, 'status');
      for (const [id, item] of this.shells) if (!ids.has(id) && item.state === 'running') this.update(this.shells, id, 'stopped');
    }
    if (name === 'jar_delegate' && Array.isArray(details.runs)) {
      for (const raw of details.runs) {
        const run = object(raw);
        this.upsert(this.agents, { ...run, id: run.key ?? `delegate-${details.batch}-${run.index}` }, 'state');
      }
    }
    if (name === 'jar_subagent' && typeof details.key === 'string') {
      if (details.state) this.upsert(this.agents, details, 'state');
      else if (details.status === 'accepted' && details.action === 'resume') this.update(this.agents, details.key, 'working');
    }
    if (tool === 'pi-jar.shell' && Array.isArray(details.events)) {
      for (const event of details.events) this.upsert(this.shells, event, 'status');
    }
    if (tool === 'pi-jar.subagent' && Array.isArray(details.events)) {
      for (const raw of details.events) {
        const event = object(raw);
        if (typeof event.key !== 'string') continue;
        const report = object(event.report);
        if (report.state) this.upsert(this.agents, { ...report, key: event.key }, 'state');
        else if (typeof event.turn === 'number') this.update(this.agents, event.key, 'idle');
        else if (event.status === 'completed') {
          const state = event.action === 'resume' ? 'working' : event.action === 'stop' ? 'stopped' : event.action === 'pause' ? 'paused' : undefined;
          if (state) this.update(this.agents, event.key, state);
        }
      }
    }
  }

  private upsert(items: Map<string, Item>, raw: unknown, field: string) {
    const value = object(raw);
    const id = value.key ?? value.id;
    if (typeof id !== 'string' || typeof value[field] !== 'string') return;
    const previous = items.get(id);
    const state = value[field] as string;
    const reported = typeof value.startedAt === 'string' ? Date.parse(value.startedAt)
      : typeof value.startedAt === 'number' ? (value.startedAt < 1e12 ? value.startedAt * 1000 : value.startedAt) : NaN;
    // Without a source timestamp, measure from the first active report, not popup opening.
    const activeStates = ['running', 'working', 'queued'];
    let startedAt = previous?.startedAt;
    if (Number.isFinite(reported) && reported > 0) {
      startedAt = reported;
    } else if (activeStates.includes(state) && (!previous || !activeStates.includes(previous.state))) {
      startedAt = this.now();
    }
    items.set(id, { id, name: typeof value.name === 'string' ? value.name.slice(0, 120) : previous?.name ?? id, state, ...(startedAt !== undefined ? { startedAt } : {}) });
  }

  private update(items: Map<string, Item>, id: string, state: string) {
    this.upsert(items, { id, state }, 'state');
  }

  /**
   * Gentle Shell's desktop snapshot (`gentle-shell.desktop-feed/v1`, gentle-shell lib/desktop-feed.ts).
   *
   * shells <- jobs.running (state running) + jobs.recent (gentle-shell's own terminal status:
   * exited / stopped / failed), with the job `label` as the tracker's `name`.
   * agents <- agents.items, states through DESKTOP_AGENT_STATES above.
   *
   * **The feed carries no startedAt for agents** (jobs do): upsert stamps the first observation
   * through `now()`, so the elapsed clock starts when the snapshot is first read, not when the
   * agent really started.
   *
   * Both lists are complete snapshots of what gentle-shell still reports (50 each,
   * DESKTOP_FEED_LIMITS), so an active item that disappears from the snapshot has stopped --
   * the same rule the Jar shell ingest follows.
   */
  private ingestDesktopFeed(value: Record<string, unknown>) {
    const jobs = object(value.jobs);
    if (Array.isArray(jobs.running) || Array.isArray(jobs.recent)) {
      const seen = new Set<string>();
      for (const raw of Array.isArray(jobs.running) ? jobs.running : []) {
        const job = object(raw);
        if (typeof job.id !== 'string') continue;
        seen.add(job.id);
        this.upsert(this.shells, { id: job.id, name: job.label, state: 'running', startedAt: job.startedAt }, 'state');
      }
      for (const raw of Array.isArray(jobs.recent) ? jobs.recent : []) {
        const job = object(raw);
        if (typeof job.id !== 'string' || typeof job.status !== 'string') continue;
        seen.add(job.id);
        this.upsert(this.shells, { id: job.id, name: job.label, state: job.status, startedAt: job.startedAt }, 'state');
      }
      for (const [id, item] of this.shells) if (!seen.has(id) && item.state === 'running') this.update(this.shells, id, 'stopped');
    }
    const agents = object(value.agents);
    if (Array.isArray(agents.items)) {
      const seen = new Set<string>();
      for (const raw of agents.items) {
        const agent = object(raw);
        if (typeof agent.id !== 'string' || typeof agent.state !== 'string') continue;
        seen.add(agent.id);
        this.upsert(this.agents, { id: agent.id, name: agent.name ?? agent.id, state: DESKTOP_AGENT_STATES[agent.state] ?? agent.state }, 'state');
      }
      for (const [id, item] of this.agents) {
        if (!seen.has(id) && ['running', 'working', 'queued'].includes(item.state)) this.update(this.agents, id, 'stopped');
      }
    }
  }

  snapshot(): BackgroundWork {
    return {
      shells: [...this.shells.values()].map(item => ({ ...item })),
      agents: [...this.agents.values()].map(item => ({ ...item }))
    };
  }
}
