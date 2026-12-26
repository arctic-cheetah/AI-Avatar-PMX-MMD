import { pickGesture } from "./poke-map.js";

// Observe OrbitControls' pointer stream without taking capture, cancelling
// events or synthesising clicks. Block a press for its entire lifetime.
export class IdleTaps {
  constructor({ canvas, controls, idle, pick, request, load, play, react }) {
    this.enabled = false;
    this.serial = 0;
    this.idle = idle;
    this.load = load;
    this.play = play;
    this.react = react;
    const contact = event => {
      const rect = canvas.getBoundingClientRect();
      const x = 2 * (event.clientX - rect.left) / rect.width - 1;
      const y = 1 - 2 * (event.clientY - rect.top) / rect.height;
      return Math.abs(x) <= 1 && Math.abs(y) <= 1 ? pick({ x, y }) : null;
    };
    const discard = () => { this.press = null; };
    controls.addEventListener("change", discard);
    for (const event of ["pointercancel", "lostpointercapture", "wheel", "contextmenu"]) {
      canvas.addEventListener(event, discard);
    }
    canvas.addEventListener("pointerdown", event => {
      discard();
      if (!event.isPrimary || event.button !== 0 || this.pending || !this.available()) return;
      if (contact(event)) this.press = event;
    });
    const moved = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) > 5;
    canvas.addEventListener("pointermove", event => {
      if (this.press?.pointerId === event.pointerId && moved(this.press, event)) discard();
    });
    canvas.addEventListener("pointerup", event => {
      const start = this.press;
      discard();
      if (!start || start.pointerId !== event.pointerId || event.button !== 0 ||
          moved(start, event) || event.timeStamp - start.timeStamp > 650 || !this.available()) return;
      const hit = contact(event);
      if (!hit) return;
      const ref = ++this.serial;
      this.pending = { hit, ref };
      this.timer = setTimeout(() => this.cancel(), 30000);
      if (!request(hit.region, ref)) this.cancel();
    });
  }

  available() {
    return this.enabled && this.idle();
  }

  ready(enabled) {
    this.enabled = enabled;
    if (!enabled) this.cancel();
  }

  cancel() {
    this.press = null;
    this.pending = null;
    clearTimeout(this.timer);
  }

  async clip(ref, id) {
    const entry = this.pending;
    if (!entry || entry.ref !== ref || entry.loading) return;
    entry.loading = true;
    const current = () => this.pending === entry && this.available();
    try {
      if (!id || !current()) return;
      const clip = await this.load(id);
      // Check again after AudioContext.resume and the output worklet setup.
      if (current() && await this.play(clip, current)) {
        this.react(entry.hit, pickGesture(entry.hit.region));
      }
    } catch (error) {
      console.warn("Could not play tap reaction", error);
    } finally {
      if (this.pending === entry) this.cancel();
    }
  }
}
