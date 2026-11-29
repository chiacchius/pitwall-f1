// Pannello Radio, parte "ingegnere": stato, conversazione, domanda scritta, impostazioni

import { $, setText, setHTML } from './dom.js';
import { esc } from '../format.js';
import { t, getLang } from '../shared/i18n.js';

const loc = () => (getLang() === 'en' ? 'en-GB' : 'it-IT');

let E = null;

export const engineerLog = () => E?.log || [];

async function post(route, body = {}) {
  try {
    const r = await fetch(`/api/engineer${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (r.ok) applyEngineer(await r.json());
  } catch { /* lo stato arriva comunque dallo stream */ }
}

export function initEngineer() {
  $('#askForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#askInput');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    post('/ask', { text });
  });
  $('#keyForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#keyInput');
    post('/config', { apiKey: input.value.trim() });
    input.value = '';
  });
  $('#gemForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#gemInput');
    post('/config', { geminiKey: input.value.trim() });
    input.value = '';
  });
  $('#gemModel').addEventListener('change', (e) => post('/config', { geminiModel: e.target.value }));
  $('#engModel').addEventListener('change', (e) => post('/config', { chatModel: e.target.value }));
  $('#engVoice').addEventListener('change', (e) => post('/config', { voice: e.target.value }));
  $('#engTestVoice').addEventListener('click', () => post('/test-voice'));
  $('#engAlerts').addEventListener('change', (e) => post('/config', { speakAlerts: e.target.checked }));
  $('#engClaude').addEventListener('change', (e) => post('/config', { claude: e.target.checked }));
  $('#engAiAnalysis').addEventListener('change', (e) => post('/config', { aiAnalysis: e.target.checked }));
  $('#engAiStrategy').addEventListener('change', (e) => post('/config', { aiStrategy: e.target.checked }));
  $('#engStop').addEventListener('click', () => post('/stop'));
  $('#btnRadio').addEventListener('click', () => post('/config', E?.config.voiceMode === 'completo' ? { voiceMode: 'essenziale' } : { voiceMode: 'completo', speakAlerts: true }));
  $('#voiceEngine').addEventListener('change', (e) => post('/config', { voiceEngine: e.target.value }));
  $('#aiSpeaker').addEventListener('change', (e) => post('/config', { aiSpeaker: e.target.value }));
  $('#voiceScope').addEventListener('change', (e) => post('/config', { voiceMode: e.target.value }));
}

const STATUS = {
  idle: '',
  transcribing: 'Trascrivo la domanda…',
  thinking: "L'ingegnere sta pensando…",
  speaking: "L'ingegnere sta parlando.",
  error: '',
};

const secs = (ms) => (ms == null ? '' : `${(ms / 1000).toFixed(1)} s`);

export function applyEngineer(e) {
  E = e;
  // stato
  let status = STATUS[e.status] ? t(STATUS[e.status]) : '';
  let cls = e.status;
  if (e.status === 'error' && e.lastError) status = e.lastError.message;
  if (!e.keyConfigured && !e.geminiConfigured && e.status === 'idle') {
    status = e.localStt?.ready ? t('Chiave Groq mancante: trascrivo in locale, ma per rispondere serve la chiave.') : t('Per parlare con l\'ingegnere inserisci una chiave gratuita Gemini o Groq nelle impostazioni qui sotto.');
    cls = 'warn';
  }
  const st = $('#engStatus');
  st.className = `eng-status ${cls}`;
  setText(st, status);
  st.hidden = !status;
  $('#engStop').hidden = !(e.status === 'speaking' || e.status === 'thinking' || e.status === 'transcribing');

  // conversazione (più recente in alto)
  const AUTO = { coach: t('Guida'), energy: t('Energia'), strategy: t('Strategia'), debrief: t('Debrief'), analysis: t('Analisi') };
  const items = [...e.log].reverse().map((m) => {
    const time = new Date(m.at).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' });
    const detail = m.detail ? `<p class="d">${esc(m.detail)}</p>` : '';
    // chiamate automatiche (consigli, strategia, debrief): niente domanda, solo l'argomento
    if (AUTO[m.source]) {
      const by = [m.by === 'claude' ? 'Claude' : m.by === 'gemini' ? 'Gemini' : m.by === 'groq' ? 'Groq' : m.by === 'regole' ? t('regole dell\'app') : '', m.verified === true ? t('verificato') : m.verified === false ? t('in parte non verificato') : ''].filter(Boolean).join(', ');
      return `<li class="auto ${m.source}"><p class="a"><span class="who">${AUTO[m.source]}</span>${esc(m.answer ?? '')}</p>${detail}<p class="meta">${esc([time, m.question, by].filter(Boolean).join(' · '))}</p></li>`;
    }
    const who = m.by === 'claude' ? 'Claude' : m.by === 'gemini' ? 'Gemini' : m.by === 'groq' ? (m.fallback ? t('Groq (riserva)') : 'Groq') : m.by === 'regole' ? t('regole dell\'app') : '';
    const meta = [time, who, m.source === 'voce' ? `${t('voce')}${m.sttBy ? ` · ${m.sttBy === 'locale' ? t('Whisper locale') : 'Groq'}` : ''}` : t('scritta'), m.timings?.total ? t('risposta in {t}', { t: secs(m.timings.total) }) : ''].filter(Boolean).join(' · ');
    const answer = m.answer != null
      ? `<p class="a"><span class="who">${t('Ingegnere')}</span>${esc(m.answer)}</p>`
      : `<p class="a err"><span class="who">${t('Errore')}</span>${esc(m.error || '')}</p>`;
    return `<li><p class="q"><span class="who">${t('Tu')}</span>${esc(m.question)}</p>${answer}${detail}<p class="meta">${esc(meta)}</p></li>`;
  });
  setHTML($('#convo'), items.join('') || `<li class="empty-convo">${t('Premi il tasto sul volante o scrivi qui sopra: l\'ingegnere risponde con i dati di questa sessione.')}</li>`);

  // impostazioni
  const paused = e.geminiPausedUntil ? new Date(e.geminiPausedUntil).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' }) : null;
  setText($('#gemState'), !e.geminiConfigured ? t('mancante') : paused ? `${t('in pausa fino alle {t}', { t: paused })}${e.geminiError ? ` (${e.geminiError.message})` : ''}` : e.geminiFromEnv ? t('configurata (GEMINI_API_KEY)') : t('configurata'));
  $('#gemState').style.color = e.geminiConfigured && !paused ? 'var(--ok)' : 'var(--warn)';
  $('#gemForm').hidden = e.geminiFromEnv;
  // modelli letti dalla chiave; i Flash-Lite sono quelli che funzionano con i limiti gratuiti
  const gm = $('#gemModel');
  const models = e.geminiModels?.length ? e.geminiModels : [e.config.geminiModel];
  const list = models.includes(e.config.geminiModel) ? models : [e.config.geminiModel, ...models];
  const gsig = list.join('|');
  if (gm._sig !== gsig && document.activeElement !== gm) {
    gm.innerHTML = list.map((m) => `<option value="${esc(m)}">${esc(m)}${/flash-lite/.test(m) ? ` · ${t('gratis, consigliato')}` : /pro/.test(m) ? ` · ${t('di solito a pagamento')}` : ''}</option>`).join('');
    gm._sig = gsig;
  }
  gm.value = e.config.geminiModel;
  setText($('#keyState'), e.keyFromEnv ? t('configurata (variabile GROQ_API_KEY)') : e.keyConfigured ? t('configurata') : t('mancante'));
  $('#keyState').style.color = e.keyConfigured ? 'var(--ok)' : 'var(--warn)';
  $('#keyForm').hidden = e.keyFromEnv;
  $('#keyInput').placeholder = e.keyConfigured ? t('Sostituisci la chiave (gsk_…)') : t('Incolla la chiave (gsk_…)');
  if (!e.keyConfigured && !e.geminiConfigured) $('#engSettings').open = true;
  const model = $('#engModel');
  if (![...model.options].some((o) => o.value === e.config.chatModel)) {
    const o = document.createElement('option');
    o.value = o.textContent = e.config.chatModel;
    model.appendChild(o);
  }
  model.value = e.config.chatModel;
  const voiceSel = $('#engVoice');
  const voices = e.voices.includes(e.config.voice) ? e.voices : [e.config.voice, ...e.voices];
  const sig = voices.join('|');
  if (voiceSel._sig !== sig && document.activeElement !== voiceSel) {
    voiceSel.innerHTML = voices.map((v) => `<option value="${esc(v)}">${esc(v.replace(/ \(Italiano \(Italia\)\)$/, ''))}${/premium|enhanced|migliorat|ottimizzat/i.test(v) ? '' : ` · ${t('compatta')}`}</option>`).join('');
    voiceSel._sig = sig;
  }
  voiceSel.value = e.config.voice;
  $('#voiceHelp').hidden = /premium|enhanced|migliorat|ottimizzat/i.test(e.config.voice) || (e.aiVoice?.installed && e.config.voiceEngine !== 'mac');
  $('#engAlerts').checked = !!e.config.speakAlerts;
  $('#engAiStrategy').checked = e.config.aiStrategy !== false;
  $('#engAiAnalysis').checked = e.config.aiAnalysis !== false;
  $('#engClaude').checked = e.config.claude !== false && !!e.claudeAvailable;
  $('#engClaude').disabled = !e.claudeAvailable;
  const cm = e.models?.claude;
  setText($('#claudeState'), !e.claudeAvailable ? t('Claude Code non trovato') : cm?.pausedUntil ? t('in pausa fino alle {t}', { t: new Date(cm.pausedUntil).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' }) }) : '');
  // richieste usate oggi per modello
  const NAMES = { claude: 'Claude', 'gemini-lite': 'Flash-Lite', 'gemini-best': 'Flash', 'groq-big': 'Groq 120B', 'groq-fast': 'Groq 20B' };
  setText($('#modelUse'), Object.entries(e.models || {}).filter(([id, m]) => m.configured && NAMES[id]).map(([id, m]) => `${NAMES[id]} ${m.used}${m.limit ? `/${m.limit}` : ''}${m.pausedUntil ? ` (${t('in pausa')})` : ''}`).join(' · ') || '–');
  const ls = e.localStt;
  setText($('#localStt'), ls?.ready ? t('pronto') : ls?.bin ? t('manca il modello (npm run setup-whisper)') : t('non installato (npm run setup-whisper)'));

  // pulsante in alto
  const rb = $('#btnRadio');
  rb.setAttribute('aria-pressed', String(e.config.voiceMode === 'completo' && !!e.config.speakAlerts));
  $('#voiceScope').value = e.config.voiceMode || 'essenziale';
  // voce AI
  const av = e.aiVoice;
  $('#voiceEngine').value = e.config.voiceEngine || 'ai';
  $('#aiSpeaker').value = e.config.aiSpeaker || 'Aiden';
  $('#aiSpeaker').disabled = e.config.voiceEngine === 'mac' || !av?.installed;
  setText($('#aiVoiceState'), !av?.installed ? t('(non installata)') : e.config.voiceEngine === 'mac' ? '' : av.ready ? t('(pronta)') : t('(in avvio…)'));
}
