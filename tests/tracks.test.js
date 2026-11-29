// Test dei dati ufficiali dei tracciati (data/tracks.json) e della ri-etichettatura delle curve.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TRACKS } from '../public/js/shared/constants.js';
import { officialTrack, labelCorners } from '../server/tracks.js';

// data/tracks.json non è nel repository: lo genera `npm start` al primo avvio (tools/build-tracks.js)
const HAS = fs.existsSync(new URL('../data/tracks.json', import.meta.url));
const skip = !HAS && 'data/tracks.json assente (lo genera npm start)';
const doc = HAS ? JSON.parse(fs.readFileSync(new URL('../data/tracks.json', import.meta.url), 'utf8')) : null;

// curva rilevata sintetica (come detectCorners) con apice a una frazione del giro
const det = (n, frac, len) => {
  const apex = Math.round(frac * len);
  return { n, entry: apex - 120, apex, exit: apex + 80, refMinSpeed: 100, steerSign: 1, dir: 'destra' };
};

test('data/tracks.json: struttura valida e file piccolo', { skip }, () => {
  assert.ok(fs.statSync(new URL('../data/tracks.json', import.meta.url)).size < 1024 * 1024);
  assert.ok(doc.meta && doc.tracks);
  const ids = Object.keys(doc.tracks);
  assert.ok(ids.length >= 26, `troppo pochi tracciati: ${ids.length}`);
  for (const id of ids) {
    const t = doc.tracks[id];
    const where = `${id} ${t.name}`;
    assert.ok(id in TRACKS, `${where}: trackId sconosciuto al gioco`);
    assert.equal(t.trackId, Number(id));
    assert.ok(t.lengthM > 3000 && t.lengthM < 7500, `${where}: lunghezza ${t.lengthM}`);
    assert.ok(t.corners.length >= 8 && t.corners.length <= 30, `${where}: ${t.corners.length} curve`);
    assert.ok(t.outline.length >= 100 && t.outline.length <= 600, `${where}: outline ${t.outline.length}`);
    assert.ok(t.outline.every((p) => p.length === 2 && p.every(Number.isFinite)), `${where}: outline non numerico`);
    const labels = new Set();
    let prev = 0;
    for (const c of t.corners) {
      assert.ok(c.fraction > prev && c.fraction < 1, `${where}: frazione ${c.fraction} della curva ${c.label}`);
      prev = c.fraction;
      assert.ok(Math.abs(c.distanceM - c.fraction * t.lengthM) < 5, `${where}: distanza curva ${c.label}`);
      assert.ok(Number.isInteger(c.number) && c.number >= 1);
      assert.equal(typeof c.label, 'string');
      assert.ok(!labels.has(c.label), `${where}: etichetta ${c.label} duplicata`);
      labels.add(c.label);
      assert.ok(c.name === null || (typeof c.name === 'string' && c.name.length > 0), `${where}: nome non valido`);
    }
    if (t.reversed) assert.deepEqual(t.corners.map((c) => c.number), t.corners.map((_, k) => k + 1));
  }
  // i layout inversi esistono e sono derivati da quelli diretti
  for (const [rev, fwd] of [[39, 7], [40, 17], [41, 26]]) {
    const r = officialTrack(rev), f = officialTrack(fwd);
    assert.equal(r.reversed, true);
    assert.equal(r.corners.length, f.corners.length);
    assert.equal(r.corners[0].name, f.corners.at(-1).name);
  }
});

test('nomi noti al posto giusto', { skip }, () => {
  const name = (id, label) => officialTrack(id).corners.find((c) => c.label === label)?.name;
  assert.equal(name(11, '1'), 'Variante del Rettifilo');
  assert.equal(name(11, '11'), 'Curva Alboreto');
  assert.equal(name(10, '1'), 'La Source');
  assert.equal(name(10, '2'), 'Eau Rouge');
  assert.equal(name(7, '9'), 'Copse');
  assert.equal(officialTrack(39).corners[0].name, 'Club');
});

test('labelCorners Monza: chicane unite, curve in pieno ignorate, curva senza corrispondenza', { skip }, () => {
  const len = 5793; // lunghezza del giro nel gioco (diversa da quella del tracciato ufficiale)
  const detected = [
    det(1, 0.162, len), // Rettifilo (1-2)
    det(2, 0.373, len), // Roggia (4-5)
    det(3, 0.44, len), // Lesmo 1
    det(4, 0.495, len), // Lesmo 2
    det(5, 0.60, len), // niente di ufficiale qui
    det(6, 0.692, len), // Ascari (8-10)
    det(7, 0.903, len), // Parabolica
  ];
  const before = JSON.stringify(detected);
  const out = labelCorners(detected, 11, len);
  assert.equal(JSON.stringify(detected), before, 'non deve modificare l\'input');
  assert.deepEqual(out.map((c) => c.label), ['1-2', '4-5', '6', '7', '5', '8-10', '11']);
  assert.equal(out[0].name, 'Variante del Rettifilo');
  assert.deepEqual(out[0].official, ['1', '2']);
  assert.equal(out[2].name, 'Lesmo 1');
  assert.equal(out[4].name, null);
  assert.deepEqual(out[4].official, []);
  assert.equal(out[6].name, 'Curva Alboreto');
  // il resto dei campi resta com'era
  assert.equal(out[0].apex, detected[0].apex);
  assert.equal(out[0].n, 1);
  // Curva Biassono (3) è in pieno: nessuna curva rilevata la riceve
  assert.ok(!out.some((c) => c.official.includes('3')));
});

test('labelCorners Spa: La Source, Rivage, Bus Stop unita', { skip }, () => {
  const len = 7004;
  const out = labelCorners([det(1, 0.056, len), det(2, 0.437, len), det(3, 0.967, len)], 10, len);
  assert.deepEqual(out.map((c) => c.label), ['1', '8', '18-19']);
  assert.deepEqual(out.map((c) => c.name), ['La Source', 'Rivage', 'Bus Stop']);
});

test('labelCorners: nomi diversi uniti, layout inverso', { skip }, () => {
  const len = 5891;
  const sil = labelCorners([det(1, 0.665, len)], 7, len)[0]; // dentro Maggotts-Becketts
  assert.match(sil.label, /^1[0-3]-1[1-4]$/);
  assert.match(sil.name, /Becketts/);
  const rev = labelCorners([det(1, 0.03, len)], 39, len)[0]; // Club percorsa al contrario
  assert.equal(rev.name, 'Club');
  assert.equal(rev.label, '1-2');
});

test('labelCorners: tracciato sconosciuto o dati mancanti → numerazione interna', () => {
  const cs = [{ n: 1, apex: 500 }, { n: 2, apex: 1500 }];
  for (const id of [999, null, undefined, 42]) {
    const out = labelCorners(cs, id, 3000);
    assert.deepEqual(out.map((c) => [c.label, c.name, c.official.length]), [['1', null, 0], ['2', null, 0]]);
  }
  assert.deepEqual(labelCorners(null, 11, 5793), []);
  assert.equal(officialTrack(999), null);
  // senza lunghezza del gioco usa quella ufficiale
  if (HAS) assert.equal(labelCorners([{ n: 1, apex: 0.157 * 5765 }], 11)[0].label, '1-2');
});

test('cornerTitle e spokenCorner', async () => {
  const { cornerTitle, spokenCorner } = await import('../server/tracks.js');
  assert.equal(cornerTitle({ n: 1, label: '1-2', name: 'Variante del Rettifilo' }), '1-2 · Variante del Rettifilo');
  assert.equal(cornerTitle({ n: 3 }), '3');
  assert.equal(spokenCorner({ n: 1, label: '1-2', name: 'Variante del Rettifilo' }), 'Variante del Rettifilo');
  assert.equal(spokenCorner({ n: 4, label: '4-5', name: null }), 'curve 4 e 5');
  assert.equal(spokenCorner({ n: 7, label: '7', name: null }), 'curva 7');
});
