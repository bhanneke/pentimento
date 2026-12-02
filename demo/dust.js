// Ambient particle dust behind the page, in the tokenizing.rocks palette. A light 2D canvas:
// capped at 30 fps, paused in hidden tabs, one still frame for reduced motion.
// flare(x, y) pushes nearby particles outward and lights them up when a message appears.

const STOPS = [[143, 176, 255], [201, 184, 255], [255, 95, 162], [255, 217, 168]];
function tint(t) {
  const x = Math.min(0.999, Math.max(0, t)) * (STOPS.length - 1), i = x | 0, f = x - i;
  return STOPS[i].map((c, k) => Math.round(c + (STOPS[i + 1][k] - c) * f));
}

export function startDust(canvas) {
  const ctx = canvas.getContext('2d');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let w = 0, h = 0, dpr = 1, particles = [], flares = [], running = !reduced, last = 0, t = 0;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    w = window.innerWidth; h = window.innerHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const count = Math.round(Math.min(1400, (w * h) / 900));
    particles = Array.from({length: count}, () => ({
      x: Math.random() * w, y: Math.random() * h, vx: 0, vy: 0,
      size: 0.6 + Math.random() * 1.6, glow: 0, seed: Math.random() * 1000,
    }));
    ctx.fillStyle = '#04050a';
    ctx.fillRect(0, 0, w, h);
  }

  function step(dt) {
    t += dt;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(4, 5, 10, 0.22)'; // trails fade
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    for (const p of particles) {
      // a slow flow field from a few sines: no two particles take the same path
      const a = Math.sin(p.x * 0.0021 + t * 0.15 + p.seed) + Math.cos(p.y * 0.0017 - t * 0.11);
      p.vx += Math.cos(a * 1.7) * 6 * dt;
      p.vy += Math.sin(a * 1.7) * 6 * dt - 1.2 * dt;
      for (const f of flares) {
        const dx = p.x - f.x, dy = p.y - f.y, d2 = dx * dx + dy * dy + 400;
        const push = f.power * 9e5 / d2;
        if (push > 0.2) { const d = Math.sqrt(d2); p.vx += (dx / d) * push * dt; p.vy += (dy / d) * push * dt; p.glow = Math.min(1, p.glow + push * 0.02); }
      }
      p.vx *= Math.exp(-dt * 0.9); p.vy *= Math.exp(-dt * 0.9);
      p.x += p.vx * dt * 8; p.y += p.vy * dt * 8;
      if (p.x < -10) p.x = w + 10; else if (p.x > w + 10) p.x = -10;
      if (p.y < -10) p.y = h + 10; else if (p.y > h + 10) p.y = -10;
      p.glow *= Math.exp(-dt * 0.8);
      const [r, g, b] = tint(p.x / w * 0.85 + p.y / h * 0.15);
      const alpha = 0.18 + p.glow * 0.7;
      ctx.fillStyle = `rgba(${r},${g},${b},${alpha})`;
      const s = p.size * (1 + p.glow * 1.6);
      ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
    }
    flares = flares.filter(f => (f.power *= Math.exp(-dt * 2.2)) > 0.02);
  }

  function frame(now) {
    if (!running) return;
    const dt = Math.min(0.05, (now - last) / 1000 || 0.033);
    if (now - last >= 32) { last = now; step(dt); }
    requestAnimationFrame(frame);
  }

  resize();
  window.addEventListener('resize', () => { resize(); if (reduced) for (let i = 0; i < 60; i++) step(1 / 30); });
  document.addEventListener('visibilitychange', () => {
    if (reduced) return;
    running = !document.hidden;
    if (running) { last = performance.now(); requestAnimationFrame(frame); }
  });
  if (reduced) for (let i = 0; i < 60; i++) step(1 / 30);
  else requestAnimationFrame(frame);

  return {
    flare(x, y) {
      if (reduced) return;
      flares.push({x, y, power: 1});
    },
  };
}
