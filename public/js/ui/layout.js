// Layout personalizzabile: bordi trascinabili tra i pannelli, riduzione a icona e ingrandimento.
// Le proporzioni vengono salvate nel browser (localStorage).

import { $$, store } from './dom.js';
import { t } from '../shared/i18n.js';

const KEY = 'pw.layout.v1';
const MIN_PANE = 120; // px minimi di un pannello durante il trascinamento

// Proporzioni iniziali (flex-grow) di ogni contenitore
const narrow = typeof window !== 'undefined' && window.innerWidth < 1600;
const DEFAULTS = {
  wall: [3.6, 1],
  top: narrow ? [1.3, 1.08, 0.72] : [1.08, 1.2, 0.78],
  focus: [0.6, 1],
  side: [1, 0.74, 0.56],
  bottom: [1.05, 0.95, 1.1, 0.85, 0.85],
};

let state = load();
let onChange = () => {};

function load() {
  try {
    const s = JSON.parse(store(KEY) || 'null');
    if (s && s.sizes && Array.isArray(s.collapsed)) return s;
  } catch { /* layout salvato non valido */ }
  return { sizes: {}, collapsed: [] };
}

function save() {
  store(KEY, JSON.stringify(state));
}

const itemsOf = (split) => [...split.children].filter((c) => c.classList.contains('split-item'));
const isCollapsed = (el) => el.classList.contains('collapsed') || el.classList.contains('all-collapsed');
const axis = (split) => (split.classList.contains('row') ? 'x' : 'y');

function applySizes(split) {
  const id = split.dataset.split;
  const items = itemsOf(split);
  const saved = state.sizes[id];
  // se nel frattempo sono stati aggiunti pannelli, le proporzioni salvate non valgono più
  const sizes = saved && saved.length === items.length ? saved : DEFAULTS[id] || [];
  items.forEach((el, k) => { el.style.flexGrow = String(sizes[k] ?? 1); });
}

function rememberSizes(split) {
  state.sizes[split.dataset.split] = itemsOf(split).map((el) => Number(el.style.flexGrow) || 1);
  save();
}

// ---------------------------------------------------------------- bordi trascinabili
function neighbours(gutter) {
  const split = gutter.parentElement;
  const items = itemsOf(split);
  const before = items.filter((el) => el.compareDocumentPosition(gutter) & Node.DOCUMENT_POSITION_FOLLOWING);
  const after = items.filter((el) => el.compareDocumentPosition(gutter) & Node.DOCUMENT_POSITION_PRECEDING);
  const prev = [...before].reverse().find((el) => !isCollapsed(el));
  const next = after.find((el) => !isCollapsed(el));
  return { split, prev, next };
}

function resizeBy(gutter, deltaPx, base) {
  const { split, prev, next } = base || neighbours(gutter);
  if (!prev || !next) return;
  const dir = axis(split);
  const size = (el) => { const r = el.getBoundingClientRect(); return dir === 'x' ? r.width : r.height; };
  const p0 = base?.p0 ?? size(prev);
  const n0 = base?.n0 ?? size(next);
  const gp = base?.gp ?? Number(prev.style.flexGrow || 1);
  const gn = base?.gn ?? Number(next.style.flexGrow || 1);
  const sum = p0 + n0;
  const np = Math.max(MIN_PANE, Math.min(sum - MIN_PANE, p0 + deltaPx));
  prev.style.flexGrow = String(((gp + gn) * np) / sum);
  next.style.flexGrow = String(((gp + gn) * (sum - np)) / sum);
  onChange();
}

function makeGutter(split) {
  const g = document.createElement('div');
  g.className = 'gutter';
  g.setAttribute('role', 'separator');
  g.setAttribute('tabindex', '0');
  g.setAttribute('aria-orientation', axis(split) === 'x' ? 'vertical' : 'horizontal');
  g.setAttribute('aria-label', t('Trascina per ridimensionare i pannelli'));
  g.title = t('Trascina per ridimensionare · doppio clic per pareggiare');

  g.addEventListener('pointerdown', (e) => {
    const nb = neighbours(g);
    if (!nb.prev || !nb.next) return;
    e.preventDefault();
    try { g.setPointerCapture(e.pointerId); } catch { /* puntatore non catturabile */ }
    const dir = axis(nb.split);
    const start = dir === 'x' ? e.clientX : e.clientY;
    const rp = nb.prev.getBoundingClientRect(), rn = nb.next.getBoundingClientRect();
    const base = { ...nb, p0: dir === 'x' ? rp.width : rp.height, n0: dir === 'x' ? rn.width : rn.height, gp: Number(nb.prev.style.flexGrow || 1), gn: Number(nb.next.style.flexGrow || 1) };
    document.body.classList.add(dir === 'x' ? 'resizing-x' : 'resizing-y');
    g.classList.add('active');
    const move = (ev) => resizeBy(g, (dir === 'x' ? ev.clientX : ev.clientY) - start, base);
    const up = () => {
      g.removeEventListener('pointermove', move);
      g.removeEventListener('pointerup', up);
      g.removeEventListener('pointercancel', up);
      document.body.classList.remove('resizing-x', 'resizing-y');
      g.classList.remove('active');
      rememberSizes(nb.split);
    };
    g.addEventListener('pointermove', move);
    g.addEventListener('pointerup', up);
    g.addEventListener('pointercancel', up);
  });

  // doppio clic: i due pannelli adiacenti tornano della stessa dimensione
  g.addEventListener('dblclick', () => {
    const { split, prev, next } = neighbours(g);
    if (!prev || !next) return;
    const avg = (Number(prev.style.flexGrow || 1) + Number(next.style.flexGrow || 1)) / 2;
    prev.style.flexGrow = next.style.flexGrow = String(avg);
    rememberSizes(split);
    onChange();
  });

  // tastiera: frecce per spostare il bordo
  g.addEventListener('keydown', (e) => {
    const x = axis(g.parentElement) === 'x';
    const step = e.shiftKey ? 80 : 24;
    const map = x ? { ArrowLeft: -step, ArrowRight: step } : { ArrowUp: -step, ArrowDown: step };
    if (!(e.key in map)) return;
    e.preventDefault();
    resizeBy(g, map[e.key]);
    rememberSizes(g.parentElement);
  });
  return g;
}

// ---------------------------------------------------------------- riduci / ingrandisci
const ICONS = {
  min: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 9.5h8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  restoreMin: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5h7v5h-7z" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
  max: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 5V2h3M7 2h3v3M10 7v3H7M5 10H2V7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  restoreMax: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 1.5v3h-3M7.5 1.5v3h3M10.5 7.5h-3v3M1.5 7.5h3v3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

function paneTitle(pane) {
  return pane.querySelector('.panel-head h2')?.textContent || (pane.dataset.pane === 'analysis' ? t('Analisi') : t('Pannello'));
}

function addTools(pane) {
  const head = pane.querySelector('.panel-head');
  if (!head) return;
  const title = paneTitle(pane);
  const tools = document.createElement('div');
  tools.className = 'pane-tools';
  tools.innerHTML = `<button type="button" class="pane-btn" data-act="min"></button><button type="button" class="pane-btn" data-act="max"></button>`;
  head.appendChild(tools);
  // titolo verticale mostrato quando il pannello è ridotto in una riga
  const label = document.createElement('span');
  label.className = 'collapsed-label';
  label.textContent = title;
  pane.appendChild(label);

  tools.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    e.stopPropagation();
    if (b.dataset.act === 'min') toggleCollapse(pane);
    else toggleMax(pane);
  });
  head.addEventListener('dblclick', (e) => {
    if (e.target.closest('button, input, select, label, [role="tab"]')) return;
    toggleMax(pane);
  });
  label.addEventListener('click', () => toggleCollapse(pane, false));
  refreshButtons(pane);
}

function refreshButtons(pane) {
  const title = paneTitle(pane);
  const min = pane.querySelector('[data-act="min"]');
  const max = pane.querySelector('[data-act="max"]');
  if (!min || !max) return;
  const col = pane.classList.contains('collapsed');
  const big = pane.classList.contains('maximized');
  min.innerHTML = col ? ICONS.restoreMin : ICONS.min;
  min.title = col ? t('Riapri {title}', { title }) : t('Riduci {title}', { title });
  min.setAttribute('aria-label', min.title);
  min.hidden = big;
  max.innerHTML = big ? ICONS.restoreMax : ICONS.max;
  max.title = big ? t('Torna al layout (Esc)') : t('Ingrandisci {title} a tutto schermo', { title });
  max.setAttribute('aria-label', max.title);
}

function updateGroups() {
  for (const split of $$('[data-split]')) {
    const items = itemsOf(split);
    split.classList.toggle('all-collapsed', items.length > 0 && items.every(isCollapsed));
  }
  // i bordi vicino a pannelli ridotti non servono
  for (const g of $$('.gutter')) {
    const { prev, next } = neighbours(g);
    g.classList.toggle('inert', !prev || !next);
  }
}

function toggleCollapse(pane, force) {
  const on = force ?? !pane.classList.contains('collapsed');
  if (on && pane.classList.contains('maximized')) toggleMax(pane);
  pane.classList.toggle('collapsed', on);
  const id = pane.dataset.pane;
  state.collapsed = state.collapsed.filter((x) => x !== id);
  if (on) state.collapsed.push(id);
  save();
  refreshButtons(pane);
  updateGroups();
  onChange();
}

function toggleMax(pane) {
  const on = !pane.classList.contains('maximized');
  for (const p of $$('.panel.maximized')) { p.classList.remove('maximized'); refreshButtons(p); }
  if (on && pane.classList.contains('collapsed')) toggleCollapse(pane, false);
  pane.classList.toggle('maximized', on);
  document.body.classList.toggle('has-max', on);
  refreshButtons(pane);
  onChange();
}

// ---------------------------------------------------------------- avvio / ripristino
export function initLayout(changed) {
  onChange = () => { changed(); window.dispatchEvent(new Event('resize')); };
  for (const split of $$('[data-split]')) {
    const kids = [...split.children];
    kids.forEach((el, k) => {
      el.classList.add('split-item');
      if (k > 0) split.insertBefore(makeGutter(split), el);
    });
    applySizes(split);
  }
  for (const pane of $$('[data-pane]')) {
    addTools(pane);
    if (state.collapsed.includes(pane.dataset.pane)) {
      pane.classList.add('collapsed');
      refreshButtons(pane);
    }
  }
  updateGroups();
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const m = document.querySelector('.panel.maximized');
      if (m) toggleMax(m);
    }
  });
}

export function resetLayout() {
  state = { sizes: {}, collapsed: [] };
  save();
  for (const p of $$('.panel.maximized')) p.classList.remove('maximized');
  document.body.classList.remove('has-max');
  for (const pane of $$('[data-pane]')) { pane.classList.remove('collapsed'); refreshButtons(pane); }
  for (const split of $$('[data-split]')) applySizes(split);
  updateGroups();
  onChange();
}
