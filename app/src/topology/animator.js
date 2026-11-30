// Particle animation, decoupled from data rendering.
// Particles are a bounded visual hint of direction; count/speed are NOT packet counts or speeds.
import { s } from '../util/dom.js';

const COLORS = { bad: '#b23e37', warn: '#a36b18', '': '#526777' };

export function createAnimator() {
  let items = [];
  let clock = 0;
  let last = 0;
  let paused = false;
  let raf = 0;

  function position() {
    for (const a of items) {
      if (!a.len) continue;
      const max = a.failing ? a.len * 0.55 : a.len; // failing paths: particles never arrive
      const p = a.path.getPointAtLength((clock * a.speed + a.offset) % max);
      a.dot.setAttribute('cx', p.x);
      a.dot.setAttribute('cy', p.y);
    }
  }

  function tick(t) {
    raf = 0;
    if (paused || document.hidden || !items.length) { last = 0; return; }
    if (last) clock += Math.min((t - last) / 1000, 0.05);
    last = t;
    position();
    raf = requestAnimationFrame(tick);
  }

  function kick() {
    if (!raf && !paused && !document.hidden && items.length) raf = requestAnimationFrame(tick);
  }

  document.addEventListener('visibilitychange', () => { last = 0; kick(); });

  return {
    /** Replace particle set from renderer output. */
    set(specs) {
      items = [];
      for (const { path, edge, layer } of specs) {
        const len = path.getTotalLength();
        const state = edge.state || '';
        const n = Math.min(5, Math.ceil(len / 95));
        for (let i = 0; i < n; i++) {
          const dot = s('circle', { r: state === 'bad' ? 3 : 2.4, fill: COLORS[state] ?? COLORS[''], class: 'particle' }, layer);
          // latency hint: degraded paths move slower (visual only, not measured speed)
          const speed = (35 + (edge.width ?? 2) * 8) * (state === 'warn' ? 0.55 : 1);
          items.push({ path, dot, len, offset: i * 95, speed, failing: state === 'bad' });
        }
      }
      position();
      kick();
    },
    clear() { items = []; },
    setPaused(v) { paused = v; last = 0; if (!v) kick(); },
    get paused() { return paused; },
    get count() { return items.length; },
    get running() { return !!raf; },
  };
}
