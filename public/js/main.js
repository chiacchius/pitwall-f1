// Avvio della dashboard: connessione al server, controlli, ciclo di rendering

import { S, applySnapshot, applyUpdate, focusIdx, playerIdx } from './store.js';
import { computeAlerts } from './alerts.js';
import { initTiming, renderTiming } from './ui/timing.js';
import { renderCar } from './ui/car.js';
import { initMap, drawMap, renderTyres, renderDamage } from './ui/side.js';
import { renderSessionBar, renderAlerts, renderFeed, renderStrategy, renderWeather } from './ui/bottom.js';
import { initAnalysis, activeTab, drawTraces, renderLaps, drawChart, renderTyreSets, renderSetup, renderResults, renderDebug } from './ui/analysis.js';
import { $ } from './ui/dom.js';
import { team } from './shared/constants.js';
import { initLayout, resetLayout } from './ui/layout.js';
import { initVoice, applyVoice, applyLevel } from './ui/voice.js';
import { initEngineer, applyEngineer } from './ui/engineer.js';
import { initCorners, renderCorners } from './ui/corners.js';
import { renderEnergy } from './ui/energy.js';
import { renderRace } from './ui/race.js';
import { initShortcuts } from './ui/shortcuts.js';
import { initLapReport, renderLapReport } from './ui/lapreport.js';
import { loadLocale, translateDom, getLang, LANGS, t } from './shared/i18n.js';

// Selettore della lingua in alto: salva la scelta sul server (vale anche per la voce dell'ingegnere) e ricarica
function initLangSwitch() {
  const sel = document.getElementById('langSel');
  if (!sel) return;
  sel.innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  sel.value = getLang();
  sel.addEventListener('change', async () => {
    await fetch('/api/engineer/config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lang: sel.value }) }).catch(() => {});
    location.reload();
  });
}

let dirty = true;

// ---------------------------------------------------------------- connessione
function connect() {
  const es = new EventSource('/events');
  es.addEventListener('snapshot', (e) => {
    S.connected = true;
    applySnapshot(JSON.parse(e.data));
    dirty = true;
  });
  es.addEventListener('update', (e) => {
    applyUpdate(JSON.parse(e.data));
    dirty = true;
  });
  es.addEventListener('voice', (e) => applyVoice(JSON.parse(e.data)));
  es.addEventListener('voicelevel', (e) => applyLevel(JSON.parse(e.data)));
  es.addEventListener('engineer', (e) => { applyEngineer(JSON.parse(e.data)); dirty = true; });
  es.addEventListener('coach', (e) => { S.coach = JSON.parse(e.data); dirty = true; });
  es.addEventListener('energy', (e) => { S.energy = JSON.parse(e.data); dirty = true; });
  es.addEventListener('strategy', (e) => { S.strategy = JSON.parse(e.data); dirty = true; });
  es.addEventListener('analysis', (e) => { S.analysis = JSON.parse(e.data); dirty = true; });
  es.addEventListener('debrief', (e) => { S.debrief = JSON.parse(e.data); dirty = true; });
  es.addEventListener('stats', (e) => {
    S.stats = JSON.parse(e.data);
    updateLink();
    updateRecordButton();
  });
  es.onerror = () => {
    S.connected = false;
    updateLink();
  };
  es.onopen = () => {
    S.connected = true;
    updateLink();
  };
}

async function loadInfo() {
  try {
    S.info = await (await fetch('/api/info')).json();
    $('#wPort').textContent = S.info.udpPort;
    $('#wPort2').textContent = S.info.udpPort;
    if (S.info.addresses?.length) {
      $('#wIp').textContent = S.info.addresses[0];
      if (S.info.addresses.length > 1) $('#wOther').textContent = t('Altri indirizzi di questo computer: {list}', { list: S.info.addresses.slice(1).join(', ') });
    }
    if (S.info.replay) $('#wHint').textContent = t('Riproduzione di {file} in corso.', { file: S.info.replay });
  } catch { /* il server risponderà più tardi */ }
}

// Lista di controllo nella schermata di attesa: cosa funziona già su questo computer e cosa si può aggiungere
async function loadSetup() {
  let st;
  try { st = await (await fetch('/api/setup')).json(); } catch { return; }
  const esc = (x) => String(x ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const row = (ok, label, help) => `<li class="${ok ? 'ok' : 'todo'}"><span class="mark">${ok ? '✓' : '○'}</span><span>${label}${!ok && help ? `<span class="muted"> · ${help}</span>` : ''}</span></li>`;
  const items = [
    row(true, t('Dashboard, strategia, coach delle curve e Storico')),
    row(st.gemini || st.groq, t('Risposte dell\'ingegnere alle domande'), t('la tua chiave gratuita Gemini o Groq (si crea in un minuto) in Radio → impostazioni')),
    row(st.claude || st.gemini || st.groq, t('Analisi di ogni giro e decisioni di strategia con l\'AI'), t('Claude Code, oppure una chiave Gemini o Groq')),
    row(st.ffmpeg.ok && st.groq, t('Domande a voce con un tasto del volante'), [!st.ffmpeg.ok && t('installa ffmpeg: {cmd}', { cmd: `<code>${esc(st.ffmpeg.hint)}</code>` }), !st.groq && t('chiave Groq per la trascrizione')].filter(Boolean).join(' · ')),
    row(!!st.tts.name, t('Voce dell\'ingegnere'), st.platform === 'linux' ? t('installa una sintesi vocale: {cmd}', { cmd: '<code>sudo apt install speech-dispatcher espeak-ng</code>' }) : ''),
    row(st.tracks, t('Nomi ufficiali delle curve'), t('si scaricano al prossimo avvio con internet')),
  ];
  if (st.aiVoice.supported) items.push(row(st.aiVoice.installed, t('Voce AI naturale (facoltativa)'), `<code>npm run ${getLang() === 'en' ? 'setup-voice' : 'setup-voce'}</code>`));
  const el = $('#wSetup');
  el.innerHTML = `<h2 style="margin:16px 0 6px">${t('Su questo computer')}</h2><ul class="setup-list">${items.join('')}</ul>`;
  el.hidden = false;
}

function updateLink() {
  const el = $('#linkStatus');
  const label = el.querySelector('.label');
  const st = S.stats;
  let cls = '', txt = '';
  if (!S.connected) { cls = 'down'; txt = t('Server non raggiungibile'); }
  else if (!st || !st.totalPackets) { cls = ''; txt = t('In attesa del gioco'); }
  else {
    const age = (Date.now() - st.lastPacketAt) / 1000;
    const rate = Object.values(st.byId).reduce((a, b) => a + (b.rate || 0), 0);
    if (age > 3) { cls = 'stale'; txt = t('Nessun dato da {t}', { t: age < 120 ? `${age.toFixed(0)} s` : `${Math.round(age / 60)} min` }); }
    else { cls = 'live'; txt = t('{mode} · formato {format} · {rate} pacchetti/s', { mode: st.replay ? 'Replay' : 'Live', format: st.format, rate: rate.toFixed(0) }); }
  }
  el.className = `link-status ${cls}`;
  label.textContent = txt;
  $('#waiting').hidden = !!S.p[2] || !S.connected;
  // lobby online: giocatori in attesa prima della sessione
  const lobby = S.p[9];
  const wl = $('#wLobby');
  wl.hidden = !lobby?.numPlayers || !!S.p[2];
  if (!wl.hidden) {
    const ready = { 0: t('non pronto'), 1: t('pronto'), 2: t('spettatore') };
    const esc = (x) => String(x ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    wl.innerHTML = `<h2 style="margin:14px 0 6px">${t('Lobby: {n} giocatori', { n: lobby.numPlayers })}</h2><ul class="lobby">${lobby.lobbyPlayers.slice(0, lobby.numPlayers).map((p) =>
      `<li><span>${esc(p.name || (p.aiControlled ? t('IA') : t('Giocatore')))}${p.carNumber ? ` #${p.carNumber}` : ''}</span><span class="muted">${esc(team(p.teamId).name)} · ${ready[p.readyStatus] ?? ''}</span></li>`).join('')}</ul>`;
  }
}

function updateRecordButton() {
  const b = $('#btnRecord');
  const rec = S.stats?.recording;
  b.setAttribute('aria-pressed', String(!!rec));
  b.textContent = rec ? t('Registrazione ({n})', { n: rec.packets.toLocaleString(getLang() === 'en' ? 'en-GB' : 'it-IT') }) : t('Registra');
  b.hidden = !!S.stats?.replay;
}

// ---------------------------------------------------------------- controlli
function selectCar(i) {
  S.focus = i === playerIdx() ? null : i;
  $('#btnFocusMe').hidden = S.focus == null;
  dirty = true;
}

function initControls() {
  initTiming(selectCar);
  initMap();
  initAnalysis(() => { dirty = true; });
  initVoice();
  initEngineer();
  initCorners(() => { dirty = true; });
  initLapReport(document.querySelector('[data-body="lapreport"]'), () => { dirty = true; });
  initLayout(() => { dirty = true; });
  $('#btnLayout').addEventListener('click', resetLayout);
  $('#btnFocusMe').addEventListener('click', () => selectCar(playerIdx()));
  $('#feedAll').addEventListener('change', () => { dirty = true; });
  initShortcuts({
    focusMe: () => selectCar(playerIdx()),
    stopEngineer: () => fetch('/api/engineer/stop', { method: 'POST' }).catch(() => {}),
  });

  $('#btnRecord').addEventListener('click', async () => {
    try {
      const r = await (await fetch('/api/record', { method: 'POST' })).json();
      $('#btnRecord').setAttribute('aria-pressed', String(r.recording));
      $('#btnRecord').title = r.recording ? t('Registrazione in recordings/{file}', { file: r.file }) : t('Salvata in recordings/{file}', { file: r.file });
    } catch { /* ignorato: lo stato si aggiorna con le statistiche */ }
  });

  window.addEventListener('resize', () => { dirty = true; });
}

// ---------------------------------------------------------------- energia
let energyOther = null, energyFetch = 0;
function renderEnergyTab() {
  const car = focusIdx();
  let snap = S.energy;
  if (car !== playerIdx()) {
    // vettura seguita diversa dal mio pilota: chiedo la sua analisi al server (al massimo ogni 2 s)
    if (Date.now() - energyFetch > 2000) {
      energyFetch = Date.now();
      fetch(`/api/energy?car=${car}`).then((r) => r.json()).then((d) => { energyOther = d; dirty = true; }).catch(() => {});
    }
    snap = energyOther?.car === car ? energyOther : null;
  }
  renderEnergy(document.querySelector('[data-body="energy"]'), snap);
}

// ---------------------------------------------------------------- rendering
let lastDom = 0, lastSlow = 0, lastAlerts = 0, lastCanvas = 0;
let alerts = [];

function frame(now) {
  requestAnimationFrame(frame);
  if (!S.p[2]) {
    if (dirty) { renderSessionBar(); dirty = false; }
    return;
  }
  // canvas: fino a ~30 fps
  if (now - lastCanvas > 33) {
    lastCanvas = now;
    drawMap();
    if (activeTab === 'trace') drawTraces();
  }
  if (!dirty) return;
  if (now - lastDom > 100) {
    lastDom = now;
    renderTiming();
    renderCar();
    renderTyres();
    renderSessionBar();
  }
  if (now - lastAlerts > 250) {
    lastAlerts = now;
    alerts = computeAlerts(focusIdx());
    renderAlerts(alerts);
  }
  if (now - lastSlow > 500) {
    lastSlow = now;
    renderDamage();
    renderFeed();
    renderStrategy();
    renderWeather();
    if (activeTab === 'corners') renderCorners();
    if (activeTab === 'energy') renderEnergyTab();
    if (activeTab === 'race') renderRace();
    if (activeTab === 'lapreport') renderLapReport(document.querySelector('[data-body="lapreport"]'));
    if (activeTab === 'laps') renderLaps();
    if (activeTab === 'chart') drawChart();
    if (activeTab === 'tyresets') renderTyreSets();
    if (activeTab === 'setup') renderSetup();
    if (activeTab === 'results') renderResults();
    if (activeTab === 'debug') renderDebug();
    dirty = false;
  }
}

// lingua: dizionari caricati e HTML statico tradotto prima del primo disegno
try {
  const info = await (await fetch('/api/info')).json();
  await loadLocale(info.lang || 'it');
} catch { /* server non ancora raggiungibile: italiano */ }
translateDom(document.body);
initLangSwitch();
initControls();
loadInfo();
loadSetup();
connect();
setInterval(updateLink, 1000);
requestAnimationFrame(frame);
