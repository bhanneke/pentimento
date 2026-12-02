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
  $('bytes-caption').textContent = `${Array.from(text).length} characters become ${bytes.length} numbers (each from 0 to 255)`;
  const body = await compressedLength(bytes);
  const used = HEADER_SIZE + body, share = used / DATA_BYTES;
  $('packet-body').style.flexGrow = String(Math.max(body, 8));
  $('packet-pad').style.flexGrow = String(Math.max(DATA_BYTES - used, 0));
  $('capacity').style.width = `${Math.min(100, share * 100).toFixed(1)}%`;
  $('packet-caption').textContent = `your note takes ${body} numbers after squeezing · the envelope is ${Math.round(share * 100)} % full`
    + ' (very short notes can even grow a little; long ones shrink a lot)';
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

// ---- 04 a painted scene, one tiny square enlarged ----
{
  const S = 320, scene = $('scene'), sc = scene.getContext('2d');
  // a small landscape painted in code (no picture file): sky, sun, hills, water
  const sky = sc.createLinearGradient(0, 0, 0, S * 0.55);
  sky.addColorStop(0, '#1b2350'); sky.addColorStop(0.7, '#c0607c'); sky.addColorStop(1, '#f2b27a');
  sc.fillStyle = sky; sc.fillRect(0, 0, S, S * 0.55);
  sc.fillStyle = '#ffe2a8'; sc.beginPath(); sc.arc(S * 0.66, S * 0.44, S * 0.08, 0, Math.PI * 2); sc.fill();
  sc.fillStyle = '#2b2440'; sc.beginPath(); sc.moveTo(0, S * 0.55);
  for (let x = 0; x <= S; x += 8) sc.lineTo(x, S * 0.5 + Math.sin(x / 40) * 10 + Math.sin(x / 13) * 3);
  sc.lineTo(S, S * 0.6); sc.lineTo(0, S * 0.6); sc.fill();
  const water = sc.createLinearGradient(0, S * 0.58, 0, S);
  water.addColorStop(0, '#3b3560'); water.addColorStop(1, '#0d1230');
  sc.fillStyle = water; sc.fillRect(0, S * 0.58, S, S * 0.42);
  for (let k = 0; k < 40; k++) { sc.fillStyle = `rgba(255, 220, 160, ${0.15 + Math.random() * 0.3})`; sc.fillRect(S * 0.6 + (Math.random() - 0.5) * 50, S * 0.62 + Math.random() * S * 0.35, 6 + Math.random() * 18, 2); }
  const base = sc.getImageData(0, 0, S, S);
  const bx = Math.round(S * 0.6), by = Math.round(S * 0.36), N = 8; // the marked square, near the sun
  const pattern = (r, c) => (Math.cos(Math.PI * (2 * c + 1) / 16) - Math.cos(Math.PI * (2 * r + 1) / 16)) / (4 * Math.SQRT2);
  const zc = $('zoom').getContext('2d'), cell = S / N;
  const drawScene = () => {
    sc.putImageData(base, 0, 0);
    sc.strokeStyle = '#eef0f7'; sc.lineWidth = 2; sc.strokeRect(bx - 3, by - 3, N + 6, N + 6);
    sc.strokeStyle = 'rgba(238, 240, 247, .35)'; sc.lineWidth = 1;
    sc.beginPath(); sc.moveTo(bx + N + 3, by - 3); sc.lineTo(S, 0); sc.moveTo(bx + N + 3, by + N + 3); sc.lineTo(S, S); sc.stroke();
  };
  let shownBit = -1;
  const drawZoom = (bit, amount) => {
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const i = ((by + r) * S + bx + c) * 4, d = (bit ? 1 : -1) * amount * pattern(r, c) * 15 * 40;
      const v = k => Math.max(0, Math.min(255, base.data[i + k] + d));
      zc.fillStyle = `rgb(${v(0)}, ${v(1)}, ${v(2)})`;
      zc.fillRect(c * cell + 2, r * cell + 2, cell - 4, cell - 4);
    }
    zc.fillStyle = "rgba(4, 5, 10, .78)"; zc.fillRect(8, S - 44, 210, 34);
    zc.fillStyle = '#eef0f7'; zc.font = '600 18px "Space Grotesk Variable", sans-serif';
    zc.fillText(amount < 0.05 ? 'original' : `this square says ${bit}`, 18, S - 21);
  };
  drawScene();
  whileVisible(scene, t => {
    const cycle = (t / 1800) % 3, bit = Math.floor(t / 5400) % 2;
    const amount = REDUCED ? 1 : cycle < 1 ? 0 : Math.min(1, cycle - 1); // original, then fade in the pattern
    const key = `${bit}-${amount.toFixed(2)}`;
    if (key !== shownBit) { shownBit = key; drawZoom(REDUCED ? 1 : bit, amount); }
  });
}

// ---- 05 one colour value, last bit flipping ----
{
  const box = $('lsb');
  if (box) {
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
}
