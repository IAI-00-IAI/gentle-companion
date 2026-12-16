import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/**
 * **Gentle Shell's permission mode, read and set from the Companion.**
 *
 * The mode is per-session authority that lives in gentle-shell's `yolo-session-policy`
 * (`lib/yolo-session-policy.ts`): `normal`, `auto`, `yolo` or `super-yolo`. **There is no Pi API for
 * it**, and the status keys the policy paints (`gentle:yolo`, `gentle:mode`) are opaque to every
 * reader but the footer — so the only clean door is the one gentle-shell opens for UI hosts: a
 * `pi.events` request on `gentle:yolo:host-ui` (`HOST_UI_CHANNEL` in gentle-shell) whose `respond`
 * receives an adapter with `read`, `readSnapshot`, `setMode`, `observe` and `dispose`.
 *
 * The policy re-validates on every call the context we send back (same session manager, session id
 * and cwd; an interactive primary session), so the adapter cannot be used to move authority to
 * another session. An adapter that answers `UNAVAILABLE`, or one that never answers at all, means
 * this host cannot be controlled from here — and the snapshot field stays absent rather than
 * claiming `normal`.
 */
export const YOLO_HOST_UI_CHANNEL = "gentle:yolo:host-ui";

export type YoloDisplay = "ON" | "OFF" | "UNAVAILABLE";

export type PermissionModeSnapshot = {
  yolo: YoloDisplay;
  mode: "normal" | "auto" | "yolo" | "super-yolo";
  defaultMode: "normal" | "auto" | "yolo" | "super-yolo";
};

export interface PermissionModeAdapter {
  read(): Promise<YoloDisplay>;
  readMode?(): Promise<"normal" | "auto" | "yolo" | "super-yolo">;
  readSnapshot?(): Promise<PermissionModeSnapshot>;
  setMode?(mode: "normal" | "auto" | "yolo" | "super-yolo"): Promise<boolean>;
  observe?(refresh: () => void): () => void;
  dispose?(): void;
}

const isAdapter = (value: unknown): value is PermissionModeAdapter =>
  !!value && typeof value === "object" && typeof (value as { read?: unknown }).read === "function";

/** The same 100 ms bound gentle-shell's own `discoverYoloUiAdapter` uses. */
export function discoverPermissionMode(
  pi: ExtensionAPI,
  context: ExtensionContext,
  timeoutMs = 100
): Promise<PermissionModeAdapter | undefined> {
  return new Promise(resolve => {
    let settled = false;
    const finish = (value: PermissionModeAdapter | undefined) => {
      if (settled) { value?.dispose?.(); return; }
      settled = true; clearTimeout(timer); resolve(value);
    };
    const timer = setTimeout(() => finish(undefined), timeoutMs);
    try {
      pi.events?.emit?.(YOLO_HOST_UI_CHANNEL, {
        context,
        respond: (value: unknown) => { if (isAdapter(value)) finish(value); },
      });
    } catch { finish(undefined); }
  });
}
