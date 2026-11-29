// Test dello stratega AI: le decisioni le prende il modello (finto), i calcoli arrivano dal motore di strategia.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Strategist, parseDecision, STRATEGIST_PROMPT } from '../server/strategist.js';

const tick = () => new Promise((r) => setImmediate(r));

function setup({ reply, kind = 'gara', aiStrategy = true } = {}) {
  const strategy = Object.assign(new EventEmitter(), {
    sessionUID: 's1',
    briefing: () => 'STRATEGIA: calcoli',
    analysis: () => ({ race: true, lap: 12, lapsLeft: 20 }),
  });
  const announced = [];
  const prompts = [];
  let t = 1_000_000;
  const opts = [];
  const engineer = {
    opts,
    config: { aiStrategy, voiceMode: 'completo' },
    briefing: (q, o) => `DATI ${q} ${JSON.stringify(o)}`,
    complete: async (messages, o = {}) => {
      prompts.push(messages);
      opts.push(o);
      const r = typeof reply === 'function' ? reply(prompts.length, o) : reply;
      if (r instanceof Error) throw r;
      return { text: r, by: o.task === 'second' ? 'groq' : 'gemini', backend: o.task === 'second' ? 'groq-big' : 'gemini-lite' };
    },
    announce: (entry, opts) => announced.push({ entry, opts }),
  };
  const st = new Strategist({ engineer, strategy, sessionCtx: { current: { kind } }, now: () => t });
  return { st, strategy, engineer, announced, prompts, advance: (ms) => { t += ms; } };
}

const decision = (o = {}) => JSON.stringify({ decisione: 'box', parla: true, radio: 'Box questo giro, medie: rientri sesto davanti ad Alonso.', motivazione: 'Perdita al pit 22 s, rientro P6 con 2 s su Alonso.', piano: 'box giro 12 per medie', confidenza: 0.8, ...o });

test('momento decisivo: decide il modello, con i calcoli del muretto nel messaggio', async () => {
  const { strategy, announced, prompts, st } = setup({ reply: '```json\n' + decision() + '\n```' });
  strategy.emit('call', { key: 'sc-box', level: 'crit', title: 'Safety car: sosta a prezzo ridotto', radio: 'Regola: box', detail: 'perdita 11 s' });
  await tick(); await tick(); await tick();
  assert.equal(prompts.length, 2, 'decisione critica: decisione più seconda opinione');
  assert.equal(prompts[0][0].content, STRATEGIST_PROMPT);
  assert.match(prompts[0][1].content, /DATI E CALCOLI AGGIORNATI/);
  assert.match(prompts[0][1].content, /Safety car: sosta a prezzo ridotto \(perdita 11 s\)/);
  assert.match(prompts[0][1].content, /forStrategist/);
  assert.equal(announced.length, 1);
  const a = announced[0];
  assert.equal(a.entry.answer, 'Box questo giro, medie: rientri sesto davanti ad Alonso.');
  assert.equal(a.entry.by, 'gemini');
  assert.match(a.entry.detail, /Perdita al pit 22 s/);
  assert.equal(a.opts.speak, true);
  assert.equal(a.opts.urgent, true);
  assert.equal(st.snapshot().last.decisione, 'box');
  assert.equal(st.snapshot().last.lap, 12);
});

test('revisione a ogni giro in gara; se il modello non ha nulla da dire resta zitto', async () => {
  const { strategy, announced, prompts, advance } = setup({ reply: decision({ decisione: 'nessun cambio', parla: false, radio: '' }) });
  strategy.emit('update', { analysis: { race: true, lap: 5, lapsLeft: 10 } });
  await tick(); await tick();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0][1].content, /REVISIONE DI FINE GIRO \(giro 5\)/);
  assert.equal(announced[0].opts.speak, false);
  // giro successivo troppo vicino (meno di 15 s): niente nuova richiesta
  strategy.emit('update', { analysis: { race: true, lap: 6, lapsLeft: 9 } });
  await tick();
  assert.equal(prompts.length, 1);
  advance(20000);
  strategy.emit('update', { analysis: { race: true, lap: 7, lapsLeft: 8 } });
  await tick(); await tick();
  assert.equal(prompts.length, 2);
  // le decisioni precedenti tornano nel messaggio successivo
  assert.match(prompts[1][1].content, /TUE DECISIONI PRECEDENTI:\n- giro 12: nessun cambio/);
});

test('eventi arrivati mentre il modello ragiona: valutati insieme subito dopo', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { strategy, engineer, prompts } = setup({ reply: decision() });
  engineer.complete = async (m) => { prompts.push(m); if (prompts.length === 1) await gate; return { text: decision(), by: 'groq' }; };
  strategy.emit('call', { key: 'a', level: 'warn', title: 'Finestra aperta' });
  strategy.emit('call', { key: 'b', level: 'info', title: 'Hamilton ai box' });
  strategy.emit('call', { key: 'c', level: 'warn', title: 'Rischio undercut da Russell' });
  assert.equal(prompts.length, 1);
  release();
  await tick(); await tick(); await tick();
  assert.equal(prompts.length, 2);
  assert.match(prompts[1][1].content, /Hamilton ai box[\s\S]*Rischio undercut da Russell/);
});

test('modello non disponibile: parlano le regole dell\'app, dichiarandolo', async () => {
  const { strategy, announced, st } = setup({ reply: Object.assign(new Error('limite'), { kind: 'rate' }) });
  strategy.emit('call', { key: 'box', level: 'crit', title: 'Box questo giro', radio: 'Box questo giro, montiamo le medie.' });
  await tick(); await tick();
  assert.equal(announced.length, 1);
  assert.equal(announced[0].entry.by, 'regole');
  assert.equal(announced[0].entry.answer, 'Box questo giro, montiamo le medie.');
  assert.match(announced[0].entry.detail, /l'AI non era disponibile/);
  assert.equal(st.snapshot().stats.fallbacks, 1);
  assert.equal(st.snapshot().lastError.message, 'limite');
});

test('strategia AI spenta: solo regole, nessuna richiesta al modello', async () => {
  const { strategy, announced, prompts } = setup({ reply: decision(), aiStrategy: false });
  strategy.emit('call', { key: 'w', level: 'warn', title: 'Finestra', radio: 'Finestra aperta.' });
  strategy.emit('update', { analysis: { race: true, lap: 3, lapsLeft: 10 } });
  await tick();
  assert.equal(prompts.length, 0);
  assert.equal(announced[0].entry.by, 'regole');
  assert.equal(announced[0].opts.isAlert, true);
});

test('parseDecision: JSON non valido o senza decisione rifiutato, "parla" senza testo diventa false', () => {
  assert.equal(parseDecision('box!'), null);
  assert.equal(parseDecision('{"radio": "ciao"}'), null);
  const d = parseDecision('{"decisione": "resta fuori", "parla": true, "radio": "", "confidenza": 3}');
  assert.equal(d.parla, false);
  assert.equal(d.confidenza, 1);
});

test('decisione critica: seconda opinione d\'accordo → confermata; in disaccordo → decide l\'arbitro', async () => {
  // d'accordo
  const a = setup({ reply: (n, o) => decision({ decisione: o.task === 'second' ? 'copri' : 'box' }) });
  a.strategy.emit('call', { key: 'rival-pit', level: 'info', title: 'Russell ai box' });
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(a.engineer.opts.map((o) => o.task), ['decision', 'second']);
  assert.deepEqual(a.engineer.opts[1].exclude, ['gemini-lite'], 'la seconda opinione viene da un altro modello');
  assert.equal(a.st.snapshot().last.check.status, 'confermata');
  assert.match(a.announced[0].entry.detail, /Confermata da Groq/);
  // disaccordo → arbitro
  const b = setup({ reply: (n, o) => (o.task === 'second' ? decision({ decisione: 'resta fuori', parla: false, radio: '' })
    : o.task === 'arbiter' ? decision({ decisione: 'resta fuori', radio: 'Resta fuori: rientreresti nel traffico dietro a Ocon.' }) : decision()) });
  b.strategy.emit('call', { key: 'sc-box', level: 'crit', title: 'Safety car' });
  for (let i = 0; i < 6; i++) await tick();
  assert.deepEqual(b.engineer.opts.map((o) => o.task), ['decision', 'second', 'arbiter']);
  const last = b.st.snapshot().last;
  assert.equal(last.decisione, 'resta fuori');
  assert.equal(last.check.status, 'arbitrata');
  assert.equal(b.announced[0].entry.answer, 'Resta fuori: rientreresti nel traffico dietro a Ocon.');
});

test('decisione critica senza arbitro: vale la prima, con il dubbio dichiarato', async () => {
  const c = setup({ reply: (n, o) => (o.task === 'second' ? decision({ decisione: 'resta fuori' }) : o.task === 'arbiter' ? new Error('quota') : decision()) });
  c.strategy.emit('call', { key: 'box', level: 'crit', title: 'Box questo giro' });
  for (let i = 0; i < 6; i++) await tick();
  const last = c.st.snapshot().last;
  assert.equal(last.decisione, 'box');
  assert.equal(last.check.status, 'disaccordo');
  assert.ok(last.confidenza <= 0.5);
  assert.match(last.motivazione, /l'altro modello proponeva "resta fuori"/);
});

test('revisione ordinaria: un solo modello, niente seconda opinione', async () => {
  const { strategy, engineer } = setup({ reply: decision({ decisione: 'nessun cambio', parla: false, radio: '' }) });
  strategy.emit('update', { analysis: { race: true, lap: 4, lapsLeft: 10 } });
  for (let i = 0; i < 4; i++) await tick();
  assert.deepEqual(engineer.opts.map((o) => o.task), ['decision']);
});

test('voce essenziale: il modello solo nei momenti decisivi; a voce solo quelli critici', async () => {
  const { strategy, engineer, announced, prompts } = setup({ reply: (n, o) => decision({ decisione: 'box' }) });
  engineer.config.voiceMode = 'essenziale';
  // non decisivo (chi mi raggiunge): resta a schermo, nessuna richiesta
  strategy.emit('call', { key: 'caught', level: 'warn', title: 'Russell recupera', radio: 'Russell recupera.' });
  strategy.emit('update', { analysis: { race: true, lap: 4, lapsLeft: 10 } });
  await tick(); await tick();
  assert.equal(prompts.length, 0);
  assert.equal(announced[0].opts.speak, false);
  // safety car: decide il modello (con la seconda opinione) e si dice a voce
  strategy.emit('call', { key: 'sc-box', level: 'crit', title: 'Safety car', radio: 'Box, box.' });
  for (let i = 0; i < 6; i++) await tick();
  assert.deepEqual(engineer.opts.map((o) => o.task), ['decision', 'second']);
  const last = announced.at(-1);
  assert.equal(last.entry.by, 'gemini'); // il finto modello risponde come "gemini": conta che a decidere sia il modello
  assert.equal(last.opts.speak, true);
  assert.equal(last.opts.urgent, true);
});
