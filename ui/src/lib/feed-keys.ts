/**
 * Keyboard scrolling for the activity feed.
 *
 * Page Up / Page Down did nothing in the feed while the wheel worked, and the reason is not a
 * missing listener: it is where the focus goes. The wheel acts on whatever is under the pointer,
 * so it never needed focus. Page keys act on the FOCUSED element, and the feed opens with the
 * focus in the composer (`promptEl.focus()`), so the keys moved the textarea and the feed stood
 * still. A `tabindex="0"` on the feed is necessary for WCAG 2.1.1 and was already there, but it
 * only helps a reader who has already tabbed into it.
 *
 * So the containment has to be explicit, and it has to be narrow:
 *
 * - only when the focused element is the composer, or nothing in particular;
 * - never when the composer itself can scroll, because there Page Up is how you reach the first
 *   line of what you are typing;
 * - never when a dialog is open, because its own scrolling is its own;
 * - never when the feed already has the focus, because the browser is already scrolling it and
 *   stepping in would double the distance.
 */

/** The keys the feed handles. */
const PAGE_KEYS: readonly string[] = ['PageUp', 'PageDown'];

export interface PageKeyInput {
  /** The pressed key, as `KeyboardEvent.key` spells it. */
  pressed: string;
  /** True when the feed container itself holds the focus. */
  focusInFeed: boolean;
  /** True when the composer textarea holds the focus. */
  focusInComposer: boolean;
  /**
   * True when the composer has more content than its box shows, so it scrolls on its own.
   *
   * This is the honest test rather than "the draft has a newline": a long single line that wraps
   * past the box also needs Page Up to reach its beginning, and a two-line draft that fits does
   * not need it at all.
   */
  composerScrollable: boolean;
  /** True when any modal `<dialog>` is open. */
  dialogOpen: boolean;
  /** Where the container is now, and how tall one page is. */
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}

export interface PageKeyDecision {
  /** True when this press must move the feed instead of the focused element. */
  handled: boolean;
  /** The scroll position to move to. Only meaningful when `handled`. */
  top: number;
}

/**
 * Decide whether a Page Up / Page Down press belongs to the feed, and where it lands.
 *
 * Returns `handled: false` whenever the press should stay with whatever has focus. The default is
 * `false` on purpose: taking a key away from a text field is a decision that has to be justified
 * case by case, not a behaviour to fall into.
 */
export function pageKeyDecision(input: PageKeyInput): PageKeyDecision {
  const stays = { handled: false, top: input.scrollTop };
  if (!PAGE_KEYS.includes(input.pressed)) return stays;
  if (input.dialogOpen) return stays;
  if (input.focusInFeed) return stays;
  if (!input.focusInComposer) return stays;
  if (input.composerScrollable) return stays;

  // 90% of a page, not 100%: the overlap keeps a line from slipping between two presses, and it
  // is the proportion terminals and browsers use for that reason.
  const distance = Math.max(1, Math.round(input.clientHeight * 0.9));
  const max = Math.max(0, input.scrollHeight - input.clientHeight);
  const delta = input.pressed === 'PageUp' ? -distance : distance;
  return { handled: true, top: Math.min(max, Math.max(0, input.scrollTop + delta)) };
}
