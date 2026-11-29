// Helper condivisi dalle viste dello Storico: formati, etichette, piccoli pezzi di HTML

import { compound, team, WEATHER, RESULT_STATUS, PENALTY_TYPES, INFRINGEMENTS, RETIREMENT_REASONS, DRS_DISABLED_REASONS, SC_EVENT_TYPES, COLLISION_SEVERITY } from '../shared/constants.js';
import { lapTime, esc, surname, fixed, clock } from '../format.js';
import { t, tn, getLang } from '../shared/i18n.js';

export const BATTERY_J = 4e6; // capacità della batteria ERS nel gioco

// ---------------------------------------------------------------- tipi di sessione
const KINDS = {
  prove: { short: 'PL', label: 'Prove' },
  qualifica: { short: 'Q', label: 'Qualifica' },
  gara: { short: 'Gara', label: 'Gara' },
  timetrial: { short: 'TT', label: 'Time trial' },
  altro: { short: 'Altro', label: 'Altro' },
};
export const kindOf = (k) => { const x = KINDS[k] || KINDS.altro; return { short: t(x.short), label: t(x.label) }; };
export function kindBadge(kind, long = false) {
  const k = KINDS[kind] ? kind : 'altro';
  return `<span class="kind k-${k}" title="${esc(t(KINDS[k].label))}">${esc(t(long ? KINDS[k].label : KINDS[k].short))}</span>`;
}

// ---------------------------------------------------------------- date
// formati creati alla prima richiesta, nella lingua scelta
const FMT = {};
const fmt = (k, opts) => { const loc = getLang() === 'en' ? 'en-GB' : 'it-IT'; return (FMT[`${loc}|${k}`] ||= new Intl.DateTimeFormat(loc, opts)); };
const D = { format: (v) => fmt('D', { day: 'numeric', month: 'short', year: 'numeric' }).format(v) };
const DM = { format: (v) => fmt('DM', { day: 'numeric', month: 'short' }).format(v) };
const WD = { format: (v) => fmt('WD', { weekday: 'short', day: 'numeric', month: 'short' }).format(v) };
const HM = { format: (v) => fmt('HM', { hour: '2-digit', minute: '2-digit' }).format(v) };
const ok = (t) => Number.isFinite(t) && t > 0;
export const fmtDate = (t) => (ok(t) ? D.format(t) : '–');
export const fmtDay = (t) => (ok(t) ? WD.format(t) : '–');
export const fmtHour = (t) => (ok(t) ? HM.format(t) : '');
export function fmtRange(a, b) {
  if (!ok(a)) return '–';
  if (!ok(b) || new Date(a).toDateString() === new Date(b).toDateString()) return D.format(a);
  const A = new Date(a), B = new Date(b);
  if (A.getFullYear() === B.getFullYear() && A.getMonth() === B.getMonth()) return `${A.getDate()}–${D.format(b)}`;
  return `${A.getFullYear() === B.getFullYear() ? DM.format(a) : D.format(a)} – ${D.format(b)}`;
}

// ---------------------------------------------------------------- numeri
export const MJ = (j, d = 2) => (j == null || !Number.isFinite(j) ? '–' : (j / 1e6).toFixed(d));
export const kg = (v) => (v == null || !Number.isFinite(v) ? '–' : v.toFixed(1));
export const sec3 = (ms) => (ms == null || !Number.isFinite(ms) ? '–' : (ms / 1000).toFixed(3));
// differenza in secondi con segno (− tipografico)
export function dS(s, d = 3) {
  if (s == null || !Number.isFinite(s)) return '–';
  if (Math.abs(s) < 0.5 * 10 ** -d) return `±${(0).toFixed(d)}`;
  return `${s > 0 ? '+' : '−'}${Math.abs(s).toFixed(d)}`;
}
// classe colore per il tempo perso rispetto al più veloce (stesse soglie della dashboard)
export const lossCls = (s) => (s == null ? '' : s <= 0.005 ? 't-purple' : s < 0.03 ? 't-green' : s < 0.1 ? 't-yellow' : 't-bad');
export const pos = (p) => (p ? `P${p}` : '–');

export function weatherText(w) {
  if (w == null) return '';
  return typeof w === 'number' ? t(WEATHER[w] ?? '') : t(String(w));
}
export function statusText(s) {
  if (s == null) return '';
  return typeof s === 'number' ? RESULT_STATUS[s] ?? '' : String(s);
}

// ---------------------------------------------------------------- piloti
export function teamColor(d) {
  if (d?.teamColor) return d.teamColor;
  if (typeof d?.team === 'number') return team(d.team).color;
  return '#9AA4B2';
}
export function teamName(d) {
  if (typeof d?.team === 'number') return team(d.team).name;
  return d?.team ?? '';
}
// colore leggibile sul fondo scuro: i team grigi o quasi neri passano all'azzurro informativo
export function lineColor(hex, fallback) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  return s < 0.25 || l < 0.3 ? fallback : hex;
}
export const driverMap = (drivers) => new Map((drivers || []).map((d) => [d.car, d]));

export function tyreChip(visual, age) {
  if (visual == null) return '<span class="t-muted">–</span>';
  const c = compound(visual);
  return `<span class="tyre-chip" title="${esc(t(c.name))}"><span class="ring" style="--c:${c.color};color:${c.color}"><span>${esc(c.short)}</span></span>${age != null ? `<span class="age">${age}</span>` : ''}</span>`;
}

export function cornerTitle(c) {
  if (!c) return '';
  const lbl = c.label ?? String(c.n);
  return c.name ? t('Curva {n} · {name}', { n: lbl, name: c.name }) : t('Curva {n}', { n: lbl });
}
export function cornerCell(c) {
  const lbl = c.label ?? String(c.n);
  const meta = [c.dir ? (c.dir === 'sinistra' ? t('sx') : t('dx')) : '', c.sector ? `S${c.sector}` : ''].filter(Boolean).join(' · ');
  return `<span class="cn"><b>${esc(lbl)}</b><span>${c.name ? esc(c.name) : `<span class="t-muted">${t('Curva')}</span>`}${meta ? ` <small>${meta}</small>` : ''}</span></span>`;
}

// ---------------------------------------------------------------- stati vuoti ed errori
export function emptyState(title, text, action = '') {
  return `<div class="st-empty"><h2>${esc(title)}</h2><p>${text}</p>${action}</div>`;
}

// ---------------------------------------------------------------- eventi di sessione
export function eventText(e, nameOf) {
  const name = (idx) => (idx == null || idx === 255 ? '?' : `<span class="drv">${esc(surname(nameOf(idx)) || `#${idx}`)}</span>`);
  switch (e.code) {
    case 'SSTA': return [t('Sessione iniziata'), ''];
    case 'SEND': return [t('Sessione terminata'), ''];
    case 'FTLP': return [t('Giro più veloce: {who} {time}', { who: name(e.vehicleIdx), time: lapTime(e.lapTime * 1000) }), 'ev-ftlp'];
    case 'RTMT': return [t('Ritiro: {who} ({reason})', { who: name(e.vehicleIdx), reason: RETIREMENT_REASONS[e.reason] != null ? t(RETIREMENT_REASONS[e.reason]) : e.reason }), 'ev-ret'];
    case 'DRSE': return [t('DRS abilitato'), ''];
    case 'DRSD': return [`${t('DRS disabilitato')}${DRS_DISABLED_REASONS[e.reason] ? ` (${t(DRS_DISABLED_REASONS[e.reason])})` : ''}`, ''];
    case 'TMPT': return [t('Compagno di squadra ai box: {who}', { who: name(e.vehicleIdx) }), ''];
    case 'CHQF': return [t('Bandiera a scacchi'), ''];
    case 'RCWN': return [t('Vince {who}', { who: name(e.vehicleIdx) }), 'ev-ftlp'];
    case 'PENA': {
      const extra = e.time && e.time !== 255 ? ` +${e.time} s` : '';
      const other = e.otherVehicleIdx !== 255 && e.otherVehicleIdx != null ? ` ${t('con {who}', { who: name(e.otherVehicleIdx) })}` : '';
      return [`${name(e.vehicleIdx)}: ${t(PENALTY_TYPES[e.penaltyType] ?? 'Penalità')}${extra} · ${t(INFRINGEMENTS[e.infringementType] ?? '')}${other}${e.lapNum ? ` (${t('giro {n}', { n: e.lapNum })})` : ''}`, 'ev-pen'];
    }
    case 'SPTP': return [`Speed trap: ${name(e.vehicleIdx)} ${fixed(e.speed, 1)} km/h${e.isOverallFastestInSession ? ` · ${t('record della sessione')}` : ''}`, ''];
    case 'STLG': return [tn(e.numLights, 'Semaforo: {n} luce', 'Semaforo: {n} luci'), ''];
    case 'LGOT': return [t('Spegnimento semafori: via!'), ''];
    case 'DTSV': return [t('{who} ha scontato il drive through', { who: name(e.vehicleIdx) }), 'ev-pen'];
    case 'SGSV': return [t('{who} ha scontato lo stop & go ({s} s)', { who: name(e.vehicleIdx), s: fixed(e.stopTime, 1) }), 'ev-pen'];
    case 'FLBK': return [t('Flashback usato'), ''];
    case 'RDFL': return [t('Bandiera rossa'), 'ev-ret'];
    case 'OVTK': return [t('{a} supera {b}', { a: name(e.overtakingVehicleIdx), b: name(e.beingOvertakenVehicleIdx) }), ''];
    case 'SCAR': {
      const type = ['', 'Safety car', 'Virtual safety car', 'Safety car del giro di formazione'][e.safetyCarType] || 'Safety car';
      return [`${t(type)} ${t(SC_EVENT_TYPES[e.eventType] ?? '')}`, 'ev-sc'];
    }
    case 'COLL': return [`${t('Contatto tra {a} e {b}', { a: name(e.vehicle1Idx), b: name(e.vehicle2Idx) })}${e.severity != null ? ` (${t(COLLISION_SEVERITY[e.severity] ?? '')})` : ''}`, 'ev-pen'];
    case 'PMEN': return [`${t('Modalità aerodinamica parziale attivata')}${DRS_DISABLED_REASONS[e.reason] ? ` (${t(DRS_DISABLED_REASONS[e.reason])})` : ''}`, 'ev-sc'];
    case 'PMDI': return [t('Modalità aerodinamica parziale disattivata'), ''];
    case 'OVEN': return [t('Overtake mode abilitato'), ''];
    case 'OVDI': return [t('Overtake mode disabilitato'), ''];
    default: return [esc(e.code ?? '?'), ''];
  }
}
export const eventClock = (t) => (t == null ? '' : clock(t));

// ---------------------------------------------------------------- statistiche
export const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
export function stdev(a) {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1));
}
export const minBy = (arr, f) => arr.reduce((b, x) => (f(x) != null && (b == null || f(x) < f(b)) ? x : b), null);
