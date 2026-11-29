// Verificatore: i numeri, i tempi e le curve citati dal modello devono trovarsi nei fatti del dossier.
// Accetta gli arrotondamenti ("0.2" per 0.214), il segno, i millisecondi scritti in secondi e la virgola decimale.
// Non può controllare il ragionamento, ma impedisce che l'ingegnere dica numeri inventati.

// Numeri e tempi in un testo. I tempi "1:12.345" diventano secondi.
export function numbersIn(text) {
  const out = [];
  let s = String(text ?? '');
  s = s.replace(/(\d+):(\d{2}(?:[.,]\d+)?)/g, (raw, m, sec) => {
    const v = Number(m) * 60 + Number(sec.replace(',', '.'));
    out.push({ raw, value: v, decimals: (sec.split(/[.,]/)[1] || '').length, time: true });
    return ' ';
  });
  const re = /(?<![\d.,])[-−+]?\d+(?:[.,]\d+)?/g;
  let m;
  while ((m = re.exec(s))) {
    const raw = m[0];
    const norm = raw.replace('−', '-').replace(',', '.');
    out.push({ raw: raw.trim(), value: Number(norm), decimals: (norm.split('.')[1] || '').length, time: false });
  }
  return out;
}

// Indice dei valori ammessi: tutti i numeri dei fatti, più eventuali valori extra (es. giro attuale e successivi)
export function factIndex(facts, extra = []) {
  const values = [];
  for (const f of facts) for (const n of numbersIn(f.text)) values.push(n.value);
  for (const v of extra) if (Number.isFinite(v)) values.push(v);
  return values;
}

const SMALL = 3; // 0..3: conteggi e ordinali ("una cosa", "2 curve"), sempre ammessi

export function numberOk(n, values) {
  const x = Math.abs(n.value);
  if (!n.time && Number.isInteger(n.value) && x <= SMALL && n.decimals === 0) return true;
  const tol = 0.5 * 10 ** -n.decimals + 1e-9;
  for (const y0 of values) {
    const y = Math.abs(y0);
    if (Math.abs(x - y) <= tol) return true;
    // secondi scritti da un fatto in millisecondi (25.012 da 25012 ms): solo fatti interi grandi
    if (!n.time && n.decimals > 0 && y >= 1000 && Number.isInteger(y) && Math.abs(x * 1000 - y) <= tol * 1000) return true;
    // millisecondi scritti da un fatto in secondi (240 ms da 0.240 s): solo interi del testo
    if (!n.time && n.decimals === 0 && x >= 10 && y < 10 && Math.abs(x - y * 1000) <= 0.5) return true;
  }
  return false;
}

// ---------------------------------------------------------------- direzione di frenata e gas
// "freni 28 m prima" (descrizione) e "frena 28 m più tardi" (ordine) dicono la stessa cosa al contrario.
const DIR = (w) => (/prima|anticip/i.test(w) ? 'prima' : 'dopo');
const N = String.raw`(\d+(?:[.,]\d+)?)\s*(?:m|metri)\s+(prima|dopo|più tardi|piu tardi|in anticipo|in ritardo)`;
const RE = {
  desc: new RegExp(String.raw`\b(?:freni|frenat[aoi]|frenando|frenavi|stai frenando)\b[^.;:]{0,30}?` + N, 'gi'),
  cmd: new RegExp(String.raw`\b(?:frena|frenare|anticipa la frenata|ritarda la frenata)\b[^.;:]{0,30}?` + N, 'gi'),
  gas: new RegExp(String.raw`\bgas\b[^.;:]{0,30}?` + N, 'gi'),
};

export function claimsIn(text) {
  const out = [];
  for (const [kind, re] of Object.entries(RE)) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(String(text ?? '')))) out.push({ kind, n: Number(m[1].replace(',', '.')), dir: DIR(m[2]), raw: m[0] });
  }
  return out;
}

// Affermazioni dei fatti: "freni N m prima/più tardi di X", "apri il gas N m prima/più tardi di X", con la curva
export function factClaims(facts) {
  const out = [];
  for (const f of facts) {
    const corner = (String(f.text).match(/^Curva (\S+?)[ ,(]/) || [])[1]?.toLowerCase() ?? null;
    for (const c of claimsIn(f.text)) out.push({ kind: c.kind === 'gas' ? 'gas' : 'freno', n: c.n, dir: c.dir, corner });
  }
  return out;
}

// Consigli senza numeri ("frena più tardi", "apri il gas prima") nella frase di una curva: devono correggere
// il difetto della curva, non peggiorarlo. Le descrizioni ("… di Russell", "rispetto a") non sono consigli.
const ADVICE = {
  freno: /\b(?:frena|frenare|stacca|staccare)\b[^.;:]{0,20}?\b(più tardi|piu tardi|dopo|più presto|prima|in anticipo|in ritardo)\b/i,
  gas: /(?:\b(?:apri|aprire|riapri|riaprire|anticipa|dai|dare)\b[^.;:]{0,15}?\bgas\b|\bgas(?: pieno)?)[^.;:]{0,20}?\b(più tardi|piu tardi|dopo|più presto|prima|in anticipo|in ritardo)\b/i,
};

function adviceProblems(text, claims) {
  if (!claims?.length) return [];
  const bad = [];
  for (const sent of String(text ?? '').split(/(?<=[.!?;])\s+/)) {
    if (/\bdi [A-ZÀ-Ý]|rispetto|contro\b/.test(sent)) continue; // descrizione del confronto, non un consiglio
    const corners = cornersIn(sent);
    if (corners.length !== 1) continue;
    for (const [kind, re] of Object.entries(ADVICE)) {
      const m = sent.match(re);
      if (!m || /\d+\s*(?:m|metri)\b/.test(m[0])) continue; // con il numero lo controlla claimProblems
      const dir = /prima|presto|anticipo/i.test(m[1]) ? 'prima' : 'dopo';
      const fact = claims.find((f) => f.kind === kind && f.corner === corners[0]);
      // il difetto è "freni prima" → il consiglio giusto è "frena più tardi" (direzione opposta)
      if (fact && fact.dir === dir) bad.push(`${m[0]} in curva ${corners[0]} (consiglio al contrario: ${kind === 'gas' ? 'apri il gas' : 'freni'} già ${dir === 'prima' ? 'prima' : 'più tardi'})`);
    }
  }
  return bad;
}

function claimProblems(text, claims) {
  if (!claims?.length) return [];
  const bad = [];
  for (const c of claimsIn(text)) {
    const kind = c.kind === 'gas' ? 'gas' : 'freno';
    const same = claims.filter((f) => f.kind === kind && Math.abs(f.n - c.n) <= 0.5 + 1e-9);
    if (!same.length) { bad.push(`${c.raw} (numero non riferito a ${kind === 'gas' ? 'gas' : 'frenata'})`); continue; }
    if (kind === 'gas') continue; // "apri il gas" vale sia come descrizione sia come ordine
    const want = c.kind === 'cmd' ? (c.dir === 'prima' ? 'dopo' : 'prima') : c.dir; // l'ordine corregge: direzione opposta
    if (!same.some((f) => f.dir === want)) bad.push(`${c.raw} (direzione sbagliata)`);
  }
  return bad;
}

// Curve citate ("curva 4", "curve 4 e 9")
export function cornersIn(text) {
  const out = [];
  const re = /\bcurv[ae]\s+((?:\d+[a-z]?)(?:\s*(?:,|e|-|\/)\s*\d+[a-z]?)*)/gi;
  let m;
  while ((m = re.exec(String(text ?? '')))) for (const x of m[1].split(/\s*(?:,|e|-|\/)\s*/)) if (x) out.push(x.toLowerCase());
  return out;
}

// Controlla un testo: numeri e curve sconosciuti
export function verifyText(text, { values, corners = null, claims = null }) {
  const badNumbers = numbersIn(text).filter((n) => !numberOk(n, values)).map((n) => n.raw);
  const known = corners ? new Set(corners.flatMap((c) => String(c).toLowerCase().split(/[-/]/))) : null;
  const badCorners = known ? cornersIn(text).filter((c) => !known.has(c)) : [];
  badNumbers.push(...claimProblems(text, claims), ...adviceProblems(text, claims));
  return { ok: !badNumbers.length && !badCorners.length, badNumbers, badCorners };
}

// Toglie le frasi che contengono numeri o curve non verificati
export function stripUnverified(text, ctx) {
  // frasi: il punto chiude una frase solo se seguito da spazio o fine testo (non nei decimali)
  const sentences = String(text ?? '').split(/(?<=[.!?])\s+/).filter(Boolean);
  return sentences.filter((x) => verifyText(x, ctx).ok).join(' ').replace(/\s+/g, ' ').trim();
}

// Controlla tutte le parti di un'analisi del giro che finiscono a schermo o a voce
export function verifyAnalysis(an, ctx) {
  const problems = [];
  const check = (where, text) => {
    if (!text) return;
    const r = verifyText(text, ctx);
    if (!r.ok) problems.push({ where, ...r });
  };
  check('sintesi', an.sintesi);
  for (const r of an.risposte || []) check(r.id, r.risposta);
  (an.radio || []).forEach((m, k) => check(`radio${k + 1}`, m.testo));
  if (an.strategia) check('strategia', `${an.strategia.decisione || ''} ${an.strategia.piano || ''}`);
  return problems;
}
