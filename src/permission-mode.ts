import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/**
 * **Gentle Shell's permission mode, read and set from the Companion.**
 *
 * The mode is per-session authority that lives in gentle-shell's `yolo-session-policy`
 * (`lib/yolo-session-policy.ts`): `normal`, `auto`, `yolo` or `super-yolo`. There is no Pi API for
 * it, and the status keys the policy paints (`gentle:yolo`, `gentle:mode`) are opaque to every
 * reader but the footer.
 *
 * **The door is a published contract**: `gentle-shell/docs/yolo-host-ui.md` documents the channel
 * `gentle:yolo:host-ui` (exported there as `HOST_UI_CHANNEL`), the `{ context, respond }` request,
 * the 100 ms discovery budget and the adapter. The companion is a separate package, so the name is
 * repeated here as a literal — that document is the contract, and its changes are additive except
 * for announced breaks.
 *
 * **What the owner validates on every call** (we only shape the reply): the real, live
 * `ExtensionContext` of the session — same session manager, session id and cwd, an interactive
 * primary host with an identifiable workspace. A refused or silent owner leaves the snapshot field
 * absent — «unknown», never a fabricated `normal`.
 */
export const YOLO_HOST_UI_CHANNEL = "gentle:yolo:host-ui";

export type YoloDisplay = "ON" | "OFF" | "UNAVAILABLE";

export type YoloPermissionMode = "normal" | "auto" | "yolo" | "super-yolo";

export type PermissionModeSnapshot = {
  yolo: YoloDisplay;
  mode: YoloPermissionMode;
  defaultMode: YoloPermissionMode;
};

/**
 * `docs/yolo-host-ui.md`: `read`, `toggle`, `observe` and `dispose` are required (an adapter
 * missing any of them is not one); the rest are optional and a consumer must not require them.
 * `toggle` is the human action (`/gentle:yolo`); the Companion sets modes explicitly through
 * `setMode` and only falls back to `toggle` never — an explicit command names its mode.
 */
export interface PermissionModeAdapter {
  read(): Promise<YoloDisplay>;
  toggle(): Promise<void>;
  observe(refresh: () => void): () => void;
  dispose(): void;
  readMode?(): Promise<YoloPermissionMode>;
  readSnapshot?(): Promise<PermissionModeSnapshot>;
  setMode?(mode: YoloPermissionMode): Promise<boolean>;
}

const isAdapter = (value: unknown): value is PermissionModeAdapter => {
  if (!value || typeof value !== "object") return false;
  const adapter = value as Partial<PermissionModeAdapter>;
  return [adapter.read, adapter.toggle, adapter.observe, adapter.dispose].every(member => typeof member === "function");
};

/** The 100 ms task budget `docs/yolo-host-ui.md` fixes; the owner answers synchronously inside the emit. */
export function discoverPermissionMode(
  pi: ExtensionAPI,
  context: ExtensionContext,
  timeoutMs = 100
): Promise<PermissionModeAdapter | undefined> {
  return new Promise(resolve => {
    let settled = false;
    const finish = (value: PermissionModeAdapter | undefined) => {
      // A respond that arrives after the budget is ignored, and its adapter is disposed.
      if (settled) { value?.dispose(); return; }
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
