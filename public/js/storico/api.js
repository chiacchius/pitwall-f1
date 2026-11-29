// Accesso all'archivio con una piccola cache in memoria (svuotata a ogni modifica):
// tornare indietro tra le viste non rifà le richieste.

import { t } from '../shared/i18n.js';

const cache = new Map();
const MAX = 80;

export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export function get(path) {
  if (cache.has(path)) {
    const p = cache.get(path);
    cache.delete(path); cache.set(path, p); // più recente in coda
    return p;
  }
  const p = fetch(path, { headers: { accept: 'application/json' } }).then(async (r) => {
    if (!r.ok) {
      let msg = '';
      try { msg = (await r.json()).error || ''; } catch { /* corpo non JSON */ }
      throw new ApiError(msg || t('Errore {n}', { n: r.status }), r.status);
    }
    return r.json();
  }).catch((e) => {
    cache.delete(path); // un errore non resta in cache: si può riprovare
    throw e instanceof ApiError ? e : new ApiError(t('Archivio non raggiungibile'), 0);
  });
  cache.set(path, p);
  if (cache.size > MAX) cache.delete(cache.keys().next().value);
  return p;
}

// Come get(), ma un errore diventa null (per i dati accessori)
export const maybe = (path) => get(path).catch(() => null);

export const api = {
  weekends: () => get('/api/archive/weekends'),
  weekend: (key) => get(`/api/archive/weekends/${encodeURIComponent(key)}`),
  session: (id, q = '') => get(`/api/archive/sessions/${encodeURIComponent(id)}${q ? `?${q}` : ''}`),
  corner: (id, n, car) => get(`/api/archive/sessions/${encodeURIComponent(id)}/corner/${n}${car != null ? `?car=${car}` : ''}`),
  trace: (lapId) => get(`/api/archive/laps/${encodeURIComponent(lapId)}/trace`),
  tracks: () => maybe('/api/archive/tracks'),
};

// Modifiche (POST/DELETE): svuotano la cache, perché i dati letti prima possono essere cambiati
export async function send(method, path, body) {
  cache.clear();
  const r = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await r.json(); } catch { /* corpo vuoto */ }
  if (!r.ok) throw new ApiError(data?.error || t('Errore {n}', { n: r.status }), r.status);
  return data;
}

// Lettura sempre fresca (stati che cambiano: debrief in corso, importazioni)
export async function fresh(path) {
  const r = await fetch(path, { headers: { accept: 'application/json' }, cache: 'no-store' });
  if (!r.ok) throw new ApiError(t('Errore {n}', { n: r.status }), r.status);
  return r.json();
}
