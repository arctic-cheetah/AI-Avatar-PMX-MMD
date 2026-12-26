/**
 * #387: the chat log's views. All shows every bubble; each sister's view shows
 * her bubbles and your messages that reached her, filed by her stable ID from
 * the bridge. Display only: a hidden bubble is still spoken and replayable.
 */

import { MAX_LABEL } from './sister-routing.js';

export const ALL = 'all';

export class SisterViews {
  constructor() {
    this.view = ALL;
    /** @type {Map<string, { label: string, last: number, unread: number }>} sister ID -> her view */
    this.sisters = new Map();
    this.clock = 0;
  }

  /**
   * File an entry. Her newest label names her view; a live message from her
   * counts as unread while another sister's view is open (All shows it).
   */
  note(entry, { live = false } = {}) {
    const id = entry?.sister;
    if (!id) return;
    const label = entry.who === 'you' ? entry.sisterLabel : entry.source;
    const known = this.sisters.get(id);
    const view = known ?? { label: '', last: 0, unread: 0 };
    if (typeof label === 'string' && label.trim()) view.label = label.slice(0, MAX_LABEL);
    else if (!known) view.label = 'Yidhari';
    view.last = ++this.clock;
    if (live && entry.who !== 'you' && this.view !== ALL && this.view !== id) view.unread += 1;
    this.sisters.set(id, view);
  }

  /** A listening sister's current label from the sister list, for a view she already has. */
  rename(id, label) {
    const view = this.sisters.get(id);
    if (view && typeof label === 'string' && label.trim()) view.label = label.slice(0, MAX_LABEL);
  }

  /** Open a view; false if it names no sister known here. */
  choose(value) {
    if (value !== ALL && !this.sisters.has(value)) return false;
    this.view = value;
    if (value !== ALL) this.sisters.get(value).unread = 0;
    return true;
  }

  /** Whether a bubble filed under this sister ID (or none) shows in the open view. */
  shows(id) {
    return this.view === ALL || id === this.view;
  }

  /** The picker's options: All, then sisters by latest message, with unread counts. */
  options() {
    const sisters = [...this.sisters.entries()].sort(([, a], [, b]) => b.last - a.last);
    return [
      [ALL, '🗂️ All'],
      ...sisters.map(([id, view]) => [id, view.unread ? `${view.label} · ${view.unread} new` : view.label]),
    ];
  }

  label(id) {
    return this.sisters.get(id)?.label ?? null;
  }

  clear() {
    this.view = ALL;
    this.sisters.clear();
    this.clock = 0;
  }
}
