// Pannello "Radio": microfono del Mac attivato dal tasto sulla PS5 (push-to-talk)

import { buttonName } from '../shared/constants.js';
import { $, setText } from './dom.js';
import { t, getLang } from '../shared/i18n.js';

const loc = () => (getLang() === 'en' ? 'en-GB' : 'it-IT');

let V = null; // ultimo stato ricevuto dal server
let level = -90;
let recordingFor = 0;

async function post(route, body = {}) {
  try {
    const r = await fetch(`/api/voice${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (r.ok) applyVoice(await r.json());
  } catch { /* lo stato arriva comunque dallo stream */ }
}

export function initVoice() {
  // dopo un clic col mouse il pulsante perde il focus, così la barra spaziatrice resta per parlare
  const clickBlur = (fn) => (e) => { fn(); if (e.detail > 0) e.currentTarget.blur(); };
  $('#micToggle').addEventListener('click', clickBlur(() => post('/arm', { on: !V?.armed })));
  $('#voiceLearn').addEventListener('click', clickBlur(() => post('/learn', V?.learning ? { cancel: true } : {})));
  $('#voiceMode').addEventListener('change', (e) => post('/config', { mode: e.target.value }));
  $('#voiceDevice').addEventListener('change', (e) => post('/config', { device: e.target.value || null }));
  $('#voiceDevice').addEventListener('focus', () => post('/devices'));

  // pulsante a schermo: tieni premuto
  const ptt = $('#pttBtn');
  let pttDown = false;
  const down = (e) => { e.preventDefault(); if (pttDown) return; pttDown = true; ptt.setPointerCapture?.(e.pointerId); post('/ptt', { down: true }); };
  const up = () => { if (!pttDown) return; pttDown = false; post('/ptt', { down: false }); };
  ptt.addEventListener('pointerdown', down);
  ptt.addEventListener('pointerup', up);
  ptt.addEventListener('pointercancel', up);

  // barra spaziatrice (quando non stai scrivendo in un campo)
  let spaceDown = false;
  const typing = (el) => el && (el.isContentEditable || /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(el.tagName) || el.getAttribute('role') === 'tab' || el.getAttribute('role') === 'separator' || el.closest?.('tr[data-idx]'));
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat || typing(document.activeElement)) return;
    e.preventDefault();
    if (!spaceDown) { spaceDown = true; post('/ptt', { down: true }); }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code !== 'Space' || !spaceDown) return;
    e.preventDefault();
    spaceDown = false;
    post('/ptt', { down: false });
  });
  window.addEventListener('blur', () => { if (spaceDown) { spaceDown = false; post('/ptt', { down: false }); } });
}

export function applyVoice(v) {
  const prevClip = V?.lastClip?.name;
  V = v;
  if (!v.armed) level = -90;
  if (!v.recording) recordingFor = 0;
  render(prevClip);
}

export function applyLevel(l) {
  level = l.level;
  recordingFor = l.recordingFor || 0;
  renderLive();
}

function statusText() {
  const btn = t(buttonName(V.config.button));
  if (V.error) return { cls: 'err', text: V.error };
  if (V.learning) return { cls: 'learn', text: t('Premi ora sul volante o sul controller il tasto che vuoi usare per parlare…') };
  if (V.recording) {
    const end = V.config.mode === 'hold' ? t('rilascia {btn} per finire', { btn }) : t('premi di nuovo {btn} per finire', { btn });
    return { cls: 'rec', text: `${t('Ti ascolto… {s} s', { s: recordingFor.toFixed(1) })} · ${end}` };
  }
  if (!V.armed) return { cls: 'off', text: t('Microfono spento: accendilo per parlare con il tasto sul volante.') };
  return { cls: 'ready', text: V.config.mode === 'hold' ? t('Pronto: tieni premuto {btn} per parlare.', { btn }) : t('Pronto: premi {btn} per parlare.', { btn }) };
}

function render(prevClip) {
  if (!V) return;
  const st = statusText();
  const box = $('#radioStatus');
  box.className = `radio-status ${st.cls}`;
  setText($('#radioText'), st.text);
  setText($('#radioNote'), V.test ? t('tono di prova') : V.armed ? (V.device || '') : '');

  const mic = $('#micToggle');
  mic.setAttribute('aria-pressed', String(!!V.armed));
  setText(mic, V.armed ? t('Spegni microfono') : t('Accendi microfono'));

  const hint = $('#radioHint');
  hint.hidden = !V.hint;
  setText(hint, V.hint || '');

  setText($('#voiceButton'), t(buttonName(V.config.button)));
  const learn = $('#voiceLearn');
  setText(learn, V.learning ? t('Annulla') : t('Cambia'));
  if (V.learning) $('#radioSettings').open = true;
  $('#voiceMode').value = V.config.mode;

  // elenco microfoni
  const sel = $('#voiceDevice');
  const opts = [['', `${t('Predefinito di sistema')}${V.device && !V.config.device ? ` (${V.device})` : ''}`], ...V.devices.map((d) => [d, d])];
  const sig = JSON.stringify(opts) + V.config.device;
  if (sel._sig !== sig && document.activeElement !== sel) {
    sel.innerHTML = '';
    for (const [val, label] of opts) {
      const o = document.createElement('option');
      o.value = val;
      o.textContent = label;
      sel.appendChild(o);
    }
    sel.value = V.config.device || '';
    sel._sig = sig;
  }

  // ultima registrazione
  const clip = V.lastClip;
  $('#radioClip').hidden = !clip;
  if (clip) {
    setText($('#clipInfo'), `${clip.seconds} s · ${new Date(clip.at).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`);
    const audio = $('#clipAudio');
    if (clip.name !== prevClip || !audio.src) audio.src = `/api/voice/clip/${encodeURIComponent(clip.name)}`;
  }
  renderLive();
}

function renderLive() {
  if (!V) return;
  const pct = V.armed ? Math.max(0, Math.min(1, (level + 60) / 60)) : 0;
  const bar = $('#vuBar');
  bar.style.width = `${pct * 100}%`;
  bar.classList.toggle('rec', !!V.recording);
  const lis = $('#listening');
  lis.hidden = !V.recording;
  if (V.recording) {
    setText($('#listeningText'), t('Ti ascolto {s} s', { s: recordingFor.toFixed(1) }));
    setText($('#radioText'), statusText().text);
  }
}
