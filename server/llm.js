// Client minimale per API compatibili OpenAI (Groq di default): trascrizione audio e chat.
// Usa fetch nativo di Node, nessuna dipendenza.

import fs from 'node:fs';
import path from 'node:path';

export const GROQ_BASE = 'https://api.groq.com/openai/v1';
export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai';

export class LlmError extends Error {
  // kind: 'nokey' | 'auth' | 'rate' | 'network' | 'timeout' | 'server' | 'bad'
  constructor(kind, message, extra = {}) {
    super(message);
    this.kind = kind;
    Object.assign(this, extra);
  }
}

async function request(url, { apiKey, body, headers = {}, timeoutMs, signal = null }) {
  if (!apiKey) throw new LlmError('nokey', 'Chiave API non configurata');
  let res;
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, ...headers },
      body,
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
  } catch (err) {
    if (signal?.aborted) throw new LlmError('aborted', 'Richiesta interrotta');
    if (err.name === 'TimeoutError') throw new LlmError('timeout', `Nessuna risposta entro ${Math.round(timeoutMs / 1000)} s`);
    throw new LlmError('network', `Rete non raggiungibile (${err.cause?.code || err.message})`);
  }
  const limits = {
    remainingRequests: Number(res.headers.get('x-ratelimit-remaining-requests')) || null,
    remainingTokens: Number(res.headers.get('x-ratelimit-remaining-tokens')) || null,
  };
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json())?.error?.message || ''; } catch { /* corpo non JSON */ }
    if (res.status === 401 || res.status === 403) throw new LlmError('auth', 'Chiave API non valida', { status: res.status, detail });
    if (res.status === 429) {
      throw new LlmError('rate', 'Limite del piano gratuito raggiunto', { status: 429, retryAfter: Number(res.headers.get('retry-after')) || null, detail });
    }
    if (res.status >= 500) throw new LlmError('server', `Servizio non disponibile (${res.status})`, { status: res.status, detail });
    throw new LlmError('bad', `Richiesta rifiutata (${res.status}): ${detail}`, { status: res.status, detail });
  }
  return { json: await res.json(), limits };
}

// Trascrive un file WAV. `prompt` aiuta con nomi propri e gergo (max 224 token su Groq).
export async function transcribe({ baseUrl = GROQ_BASE, apiKey, model, file, language = 'it', prompt = '', timeoutMs = 15000 }) {
  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(file)], { type: 'audio/wav' }), path.basename(file));
  form.append('model', model);
  form.append('language', language);
  form.append('response_format', 'json');
  form.append('temperature', '0');
  if (prompt) form.append('prompt', prompt);
  const { json, limits } = await request(`${baseUrl}/audio/transcriptions`, { apiKey, body: form, timeoutMs });
  return { text: String(json.text || '').trim(), limits };
}

// Elenco dei modelli disponibili per la chiave (id senza il prefisso "models/")
export async function listModels({ baseUrl, apiKey, timeoutMs = 10000 }) {
  if (!apiKey) throw new LlmError('nokey', 'Chiave API non configurata');
  let res;
  try {
    res = await fetch(`${baseUrl}/models`, { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new LlmError(err.name === 'TimeoutError' ? 'timeout' : 'network', err.message);
  }
  if (res.status === 401 || res.status === 403) throw new LlmError('auth', 'Chiave API non valida', { status: res.status });
  if (!res.ok) throw new LlmError('bad', `Elenco modelli non disponibile (${res.status})`, { status: res.status });
  const json = await res.json();
  return (json.data || []).map((m) => String(m.id || '').replace(/^models\//, '')).filter(Boolean);
}

// Modelli che ragionano "ad alta voce" (Qwen3, DeepSeek…): il ragionamento tra <think> e </think> non fa parte della risposta
export function stripThinking(content) {
  return String(content || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^[\s\S]*?<\/think>/i, '') // tag di apertura mancante
    .replace(/<think>[\s\S]*$/i, '') // ragionamento troncato senza chiusura
    .trim();
}

// Chat: restituisce il testo della risposta (senza ragionamento interno)
// reasoningEffort: 'low' | 'medium' | 'high' (gpt-oss e Gemini con ragionamento; ignorato dagli altri)
// json: chiede una risposta in JSON (response_format); se il servizio non lo accetta, riprova senza
export async function chat({ baseUrl = GROQ_BASE, apiKey, model, messages, maxTokens = 700, timeoutMs = 20000, reasoningEffort = null, json = false, temperature = 0.4, signal = null }) {
  const gemini = /generativelanguage\.googleapis\.com|gemini/i.test(baseUrl) || /^gemini/.test(model);

  // Gemini (endpoint compatibile OpenAI) usa il nome classico max_tokens
  const body = { model, messages, temperature, [gemini ? 'max_tokens' : 'max_completion_tokens']: maxTokens };
  if (/gpt-oss/.test(model)) {
    body.reasoning_effort = reasoningEffort || 'low'; // di default poca attesa: le domande da radio sono semplici
    body.include_reasoning = false;
  } else if (gemini && reasoningEffort && reasoningEffort !== 'none') {
    body.reasoning_effort = reasoningEffort;
  }
  if (json) body.response_format = { type: 'json_object' };
  const send = (b) => request(`${baseUrl}/chat/completions`, {
    apiKey, body: JSON.stringify(b), headers: { 'content-type': 'application/json' }, timeoutMs, signal,
  });
  let res;
  try {
    res = await send(body);
  } catch (err) {
    // servizio che non accetta response_format o reasoning_effort: riprova con la richiesta essenziale
    if (err.kind !== 'bad' || !(json || body.reasoning_effort)) throw err;
    const plain = { ...body };
    delete plain.response_format;
    if (!/gpt-oss/.test(model)) delete plain.reasoning_effort;
    res = await send(plain);
  }
  const { json: out, limits } = res;
  const jsonBody = out;
  const choice = jsonBody.choices?.[0];
  const text = stripThinking(choice?.message?.content);
  if (!text) throw new LlmError('bad', `Risposta vuota dal modello${choice?.finish_reason ? ` (${choice.finish_reason})` : ''}`);
  return { text, usage: jsonBody.usage || null, limits };
}
