// Examples page: background dust, scroll reveals and reading progress. No network requests.
import {startDust} from './dust.js';

const $ = id => document.getElementById(id);
const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
try { startDust($('dust')); } catch { /* decoration only */ }
const observer = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); observer.unobserve(e.target); }
}, {threshold: 0.15});
document.querySelectorAll('.reveal').forEach(el => (REDUCED ? el.classList.add('in') : observer.observe(el)));
const progress = () => {
  const max = document.documentElement.scrollHeight - window.innerHeight;
  $('progress').style.transform = `scaleX(${max > 0 ? window.scrollY / max : 0})`;
};
window.addEventListener('scroll', progress, {passive: true});
progress();

// Channel tabs, like the language tabs on code examples. #whatsapp, #telegram and #bluesky link to a tab.
const tabs = [...document.querySelectorAll('.channel-tabs [role="tab"]')];
function select(tab, focus = false) {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    $(t.getAttribute('aria-controls')).hidden = !on;
  }
  if (focus) tab.focus();
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => {
    select(tab);
    history.replaceState(null, '', '#' + tab.id.replace('tab-', ''));
  });
  tab.addEventListener('keydown', e => {
    const step = {ArrowRight: 1, ArrowLeft: -1}[e.key];
    if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); select(tabs[e.key === 'Home' ? 0 : tabs.length - 1], true); }
    else if (step) { e.preventDefault(); select(tabs[(i + step + tabs.length) % tabs.length], true); }
  });
});
function fromHash() {
  const linked = tabs.find(t => '#' + t.id.replace('tab-', '') === location.hash);
  if (linked) { select(linked); $('channels').scrollIntoView(); }
}
window.addEventListener('hashchange', fromHash);
fromHash();
