// Formattazione numeri/tempi per la dashboard

export function lapTime(ms) {
  if (!ms || ms <= 0 || !Number.isFinite(ms)) return '–';
  const m = Math.floor(ms / 60000);
  const s = (ms % 60000) / 1000;
  return m ? `${m}:${s.toFixed(3).padStart(6, '0')}` : s.toFixed(3);
}

export function sectorTime(ms) {
  if (!ms || ms <= 0) return '–';
  return ms >= 60000 ? lapTime(ms) : (ms / 1000).toFixed(3);
}

export function gap(ms, digits = 3) {
  if (ms == null || !Number.isFinite(ms)) return '–';
  if (ms === 0) return '–';
  return `+${(ms / 1000).toFixed(digits)}`;
}

export function delta(sec, digits = 3) {
  if (sec == null || !Number.isFinite(sec)) return '–';
  const sign = sec > 0 ? '+' : sec < 0 ? '−' : '±';
  return `${sign}${Math.abs(sec).toFixed(digits)}`;
}

export function clock(sec) {
  if (sec == null || sec < 0) return '–';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

export const pct = (v, d = 0) => (v == null || !Number.isFinite(v) ? '–' : `${v.toFixed(d)}%`);
export const fixed = (v, d = 1) => (v == null || !Number.isFinite(v) ? '–' : v.toFixed(d));
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Cognome in maiuscolo stile grafica TV ("Charles Leclerc" → "LECLERC")
export function surname(name) {
  if (!name) return '';
  const parts = name.trim().split(/\s+/);
  // se il gioco scrive il cognome in maiuscolo ("Max VERSTAPPEN") usa quello
  // le iniziali puntate ("D. Fischer") non sono un cognome
  const initial = (p) => /^\p{L}{1,2}\.$/u.test(p);
  const upper = parts.filter((p) => p.length > 1 && !initial(p) && p === p.toUpperCase() && /\p{L}/u.test(p));
  if (upper.length && upper.length < parts.length) return upper.join(' ');
  return parts[parts.length - 1].toUpperCase();
}

export function shortName(name) {
  const s = surname(name);
  return s.slice(0, 3);
}

// Colore per la temperatura gomma (finestra di lavoro intorno a 90-105 °C per le slick)
export function tyreTempColor(t, wet = false) {
  const lo = wet ? 50 : 80, hi = wet ? 90 : 108;
  if (t < lo - 15) return 'var(--cold-2)';
  if (t < lo) return 'var(--cold-1)';
  if (t <= hi) return 'var(--ok)';
  if (t <= hi + 12) return 'var(--hot-1)';
  return 'var(--hot-2)';
}

export function brakeTempColor(t) {
  if (t < 300) return 'var(--cold-1)';
  if (t < 850) return 'var(--ok)';
  if (t < 1000) return 'var(--hot-1)';
  return 'var(--hot-2)';
}

export function wearColor(w) {
  if (w < 35) return 'var(--ok)';
  if (w < 60) return 'var(--warn)';
  return 'var(--bad)';
}
