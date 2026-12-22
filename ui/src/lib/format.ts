import { t } from './i18n.svelte.ts';
import type { Session, SessionStatus } from './types.ts';

export function formatBytes(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

/** Accepts epoch seconds, epoch milliseconds or an ISO string. */
export function toDate(value: number | string) {
  if (typeof value === 'string') return new Date(value);
  return new Date(value < 1e12 ? value * 1000 : value);
}

export function relativeTime(value: number | string, now = Date.now()) {
  const seconds = Math.round((now - toDate(value).getTime()) / 1000);
  if (seconds < 45) return t('format.justnow');
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t('format.min', { n: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t(hours === 1 ? 'format.hour' : 'format.hours', { n: hours });
  const days = Math.round(hours / 24);
  if (days < 7) return t(days === 1 ? 'format.day' : 'format.days', { n: days });
  return toDate(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Background-work timestamps are epoch milliseconds; absent legacy timestamps stay unknown. */
export function elapsedTime(startedAt: number | undefined, now = Date.now()): string {
  if (startedAt === undefined || !Number.isFinite(startedAt) || !Number.isFinite(now)) return t('format.time.unavailable');
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
  return `${Math.floor(seconds / 86400)}d ${Math.floor(seconds % 86400 / 3600)}h`;
}

export function shortDate(value: number | string) {
  return toDate(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function statusLabel(status: SessionStatus): string {
  return t('status.' + status);
}

export function sessionTitle(session: Session) {
  return session.name?.trim() || session.shortTitle || t('session.empty');
}

/** Collapse the home directory so paths stay readable in narrow cards. */
export function prettyPath(path: string) {
  return path.replace(/^\/(Users|home)\/[^/]+/, '~');
}

/**
 * Reading order for the list: what is working first, then what is reachable, and what is over last.
 *
 * Every status has an entry on purpose -- a missing one would read as `undefined`, and `undefined`
 * would put that session after `ended` without anyone deciding it.
 */
const order: Record<SessionStatus, number> = {
  active: 0, idle: 1, reconnecting: 2, disconnected_live: 3, sharing_off: 4, ended: 5
};

export function sortSessions(sessions: Session[]) {
  return [...sessions].sort(
    (a, b) => order[a.status] - order[b.status] || b.connectedAt.localeCompare(a.connectedAt)
  );
}
