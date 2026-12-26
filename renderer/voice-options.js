/**
 * Opt-in voice options (#314). The question rise fill gives pitch to a breathy
 * last question word that RVC's pitch detector dropped, so its rise can act.
 * Like speech buffering (#278), the choice is kept in localStorage and sent to
 * the bridge whenever the page connects; with no stored choice the page only
 * asks. The bridge tells every page about a change. See docs/testing-kokoro.md §2j.
 */

export const QUESTION_FILL_KEY = 'yidhari.question-pitch-fill';
const STORED = { on: true, off: false };

/** @param {unknown} value @returns {boolean | null} */
function known(value) {
  return typeof value === 'boolean' ? value : null;
}

/** The renderer → bridge voice frame; null returns to the launch flag. */
export function voiceFrame(questionPitchFill) {
  return JSON.stringify({ type: 'voice', questionPitchFill: known(questionPitchFill) });
}

/** On connect: a stored choice is set; no choice only asks, so another page's choice stands. */
export function voiceConnectFrame(questionPitchFill) {
  return known(questionPitchFill) === null ? JSON.stringify({ type: 'voice' }) : voiceFrame(questionPitchFill);
}

/** The stored choice: true, false, or null when none (or storage throws). */
export function storedQuestionFill(local) {
  try {
    local ??= globalThis.localStorage;
    return STORED[local?.getItem(QUESTION_FILL_KEY)] ?? null;
  } catch {
    return null;
  }
}

/** @param {boolean} value @returns {string} The panel's name for a value. */
export function questionFillLabel(value) {
  return value ? 'On' : 'Off';
}

/**
 * Bind the select ('' is the launch default, 'on', 'off'): start from storage,
 * then save and report each change. The starting choice is sent on connect.
 * @param {{ value: string, addEventListener(type: string, fn: () => void): void } | null} select
 * @param {(value: boolean | null) => void} onChange
 * @param {{ local?: Storage }} [options]
 */
export function bindQuestionFillSelect(select, onChange, { local } = {}) {
  try {
    local ??= globalThis.localStorage;
  } catch { /* Session-only. */ }
  if (!select) return;
  const stored = storedQuestionFill(local);
  select.value = stored === null ? '' : stored ? 'on' : 'off';
  select.addEventListener('change', () => {
    const value = STORED[select.value] ?? null;
    try {
      if (value === null) local?.removeItem(QUESTION_FILL_KEY);
      else local?.setItem(QUESTION_FILL_KEY, select.value);
    } catch { /* Session-only. */ }
    onChange(value);
  });
}
