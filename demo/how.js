// The "how it works" page: scroll reveals and small live visualisations built on the real codec.
import {startDust} from './dust.js';
import {DATA_BYTES, HEADER_SIZE} from './core/envelope.js';

const $ = id => document.getElementById(id);
const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
try { startDust($('dust')); } catch { /* decoration only */ }

// ---- reveal on scroll, reading progress ----
const observer = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); observer.unobserve(e.target); }
}, {threshold: 0.18});
document.querySelectorAll('.reveal').forEach(el => (REDUCED ? el.classList.add('in') : observer.observe(el)));
const progress = () => {
  const max = document.documentElement.scrollHeight - window.innerHeight;
  $('progress').style.transform = `scaleX(${max > 0 ? window.scrollY / max : 0})`;
};
window.addEventListener('scroll', progress, {passive: true});
progress();

// Run an animation only while its element is on screen.
function whileVisible(el, draw) {
  let raf = 0, on = false;
  const loop = t => { draw(t); if (on) raf = requestAnimationFrame(loop); };
  new IntersectionObserver(([e]) => {
    on = e.isIntersecting && !REDUCED;
    cancelAnimationFrame(raf);
    if (on) raf = requestAnimationFrame(loop); else draw(0);
  }).observe(el);
  draw(0);
}

// ---- 01 bytes and 02 packet, from the live text ----
async function compressedLength(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer()).length;
}
async function updateText() {
  const text = $('live-text').value;
  const bytes = new TextEncoder().encode(text);
  const row = $('bytes');
  row.replaceChildren();
  let i = 0;
  for (const ch of Array.from(text)) {
    const n = new TextEncoder().encode(ch).length;
    const group = document.createElement('span');
    group.className = `char w${Math.min(n, 4)}`;
    const glyph = document.createElement('b');
    glyph.textContent = ch === ' ' ? '␠' : ch;
    group.append(glyph);
    for (let k = 0; k < n; k++, i++) {
      const cell = document.createElement('i');
      cell.textContent = bytes[i].toString(16).padStart(2, '0');
      group.append(cell);
    }
    row.append(group);
  }
  $('bytes-caption').textContent = `${Array.from(text).length} characters → ${bytes.length} bytes`;
  const body = await compressedLength(bytes);
  const used = HEADER_SIZE + body, share = used / DATA_BYTES;
  $('packet-body').style.flexGrow = String(Math.max(body, 8));
  $('packet-pad').style.flexGrow = String(Math.max(DATA_BYTES - used, 0));
  $('capacity').style.width = `${Math.min(100, share * 100).toFixed(1)}%`;
  $('packet-caption').textContent = `compressed to ${body} bytes · packet ${used} of ${DATA_BYTES} bytes used (${Math.round(share * 100)} %)`
    + ' · short texts can grow slightly, long ones shrink a lot';
}
$('live-text').addEventListener('input', updateText);
updateText();

// ---- 03 Reed–Solomon grid ----
{
  const c = $('rs'), ctx = c.getContext('2d'), cols = 34, rows = 30, size = 15;
  const tints = ['#8fb0ff', '#c9b8ff', '#ff5fa2', '#ffd9a8'];
  const damage = new Float32Array(cols * rows);
  let next = 0;
  whileVisible(c, t => {
    if (t > next) { // a burst of damage, as a crop of JPEG noise would cause
      next = t + 2600;
      const start = (Math.random() * cols * rows) | 0;
      for (let k = 0; k < 60; k++) damage[(start + k * 3 + ((Math.random() * 3) | 0)) % damage.length] = 1;
    }
    ctx.clearRect(0, 0, c.width, c.height);
    for (let i = 0; i < cols * rows; i++) {
      const x = (i % cols) * size, y = ((i / cols) | 0) * size;
      const d = damage[i];
      ctx.fillStyle = d > 0.05 ? `rgba(255, 90, 90, ${0.35 + d * 0.65})` : tints[i % 4];
      ctx.globalAlpha = d > 0.05 ? 1 : (i % 4 === 0 ? 0.55 : 0.35);
      ctx.fillRect(x + 1, y + 1, size - 2, size - 2);
      if (t && d > 0) damage[i] = Math.max(0, d - 0.012); // repaired
    }
    ctx.globalAlpha = 1;
  });
}

// ---- 04 the 8×8 pattern and the even/odd ladder ----
{
  const k = $('kernel').getContext('2d'), cell = 30;
  for (let r = 0; r < 8; r++) for (let col = 0; col < 8; col++) {
    const v = (Math.cos(Math.PI * (2 * col + 1) / 16) - Math.cos(Math.PI * (2 * r + 1) / 16)) / (4 * Math.SQRT2);
    const a = Math.min(1, Math.abs(v) * 3.2);
    k.fillStyle = v >= 0 ? `rgba(255, 217, 168, ${a})` : `rgba(143, 176, 255, ${a})`;
    k.fillRect(col * cell + 1, r * cell + 1, cell - 2, cell - 2);
  }
  const ladder = $('ladder'), l = ladder.getContext('2d');
  whileVisible(ladder, t => {
    l.clearRect(0, 0, 240, 240);
    l.font = '13px "Space Grotesk Variable", sans-serif';
    for (let s = 0; s < 6; s++) {
      const y = 25 + s * 38;
      l.strokeStyle = s % 2 ? 'rgba(255, 95, 162, .7)' : 'rgba(143, 176, 255, .7)';
      l.beginPath(); l.moveTo(30, y); l.lineTo(200, y); l.stroke();
      l.fillStyle = 'rgba(238, 240, 247, .6)';
      l.fillText(s % 2 ? '1' : '0', 210, y + 4);
    }
    // a measured value drifts, then snaps to the nearest step of the wanted bit
    const phase = (t / 2400) % 1, wantOdd = Math.floor(t / 2400) % 2 === 1;
    const raw = 25 + 2.4 * 38 + Math.sin(t / 700) * 6;
    const steps = [0, 1, 2, 3, 4, 5].filter(s => (s % 2 === 1) === wantOdd);
    const target = 25 + steps.reduce((a, b) => (Math.abs(25 + b * 38 - raw) < Math.abs(25 + a * 38 - raw) ? b : a)) * 38;
    const y = phase < 0.45 ? raw : raw + (target - raw) * Math.min(1, (phase - 0.45) / 0.25);
    l.fillStyle = '#eef0f7';
    l.beginPath(); l.arc(115, y, 7, 0, Math.PI * 2); l.fill();
    l.fillStyle = 'rgba(238, 240, 247, .55)';
    l.fillText(`bit ${wantOdd ? 1 : 0}`, 30, 236);
  });
}

// ---- 05 one colour value, last bit flipping ----
{
  const box = $('lsb');
  const render = bit => {
    const value = 180 | bit;
    box.replaceChildren();
    for (const [label, v] of [['before', 180], ['after', value]]) {
      const row = document.createElement('div');
      row.className = 'lsb-row';
      const name = document.createElement('span');
      name.textContent = `${label} · ${v}`;
      row.append(name);
      v.toString(2).padStart(8, '0').split('').forEach((b, i) => {
        const cell = document.createElement('i');
        cell.textContent = b;
        if (i === 7) cell.className = label === 'after' ? 'hot' : 'last';
        row.append(cell);
      });
      box.append(row);
    }
  };
  let shown = -1;
  whileVisible(box, t => { const bit = Math.floor(t / 1600) % 2; if (bit !== shown) { shown = bit; render(bit); } });
}
