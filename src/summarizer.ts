// Summarizer interne à Phantom.
// Pour chaque conversation suivie (watched_chats), récupère les nouveaux
// messages depuis le dernier résumé, appelle le modèle IA configuré
// (OpenAI Responses / Chat Completions / Anthropic / custom) et stocke le
// résumé en base.

import {
  listWatchedChats,
  getMessagesAfter,
  getMessages,
  getLastSummaryToTs,
  addSummary,
  getAiConfig,
} from './storage.js';
import type { StoredMessage, WatchedChat } from './storage.js';

const MAX_BATCH = 250;

export interface SummaryRunItem {
  jid: string;
  name: string | null;
  ok: boolean;
  skipped?: boolean;
  messages?: number;
  summary?: string;
  error?: string;
}

export interface SummaryRunResult {
  ok: boolean;
  busy?: boolean;
  error?: string;
  results: SummaryRunItem[];
}

let running = false;

export function isSummarizerRunning(): boolean {
  return running;
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

function fmtTs(ts: number): string {
  // Les timestamps WA sont stockés en millisecondes.
  const d = new Date(ts > 1e12 ? ts : ts * 1000);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function authorOf(m: StoredMessage): string {
  if (m.from_me) return 'Moi';
  return (m.participant_name || '').trim() || m.participant || 'Participant';
}

function bodyOf(m: StoredMessage): string {
  const b = (m.body || '').trim();
  if (b) return b;
  if (m.media_kind) return `[${m.media_kind}]`;
  return '[message vide]';
}

export function buildSummaryPrompt(chatName: string, msgs: StoredMessage[]): { system: string; user: string } {
  const system = [
    "Tu es l'assistant d'analyse de Phantom, un outil qui suit des groupes et communautés WhatsApp.",
    "On te donne les nouveaux messages d'une conversation. Tu écris un résumé clair, concis et utile, en français.",
    "Ne répète pas les messages un par un : synthétise. Si un point est incertain, dis-le.",
    "Structure ta réponse avec ces rubriques (laisse une rubrique vide si rien ne s'y rattache) :",
    "**Points clés**",
    "**Décisions**",
    "**Questions ouvertes**",
    "**Actions / sujets à suivre**",
  ].join('\n');
  const lines = msgs.map((m) => `[${fmtTs(m.ts)}] ${authorOf(m)}: ${bodyOf(m)}`);
  const user =
    `Groupe : ${chatName}\n` +
    `Nouveaux messages : ${msgs.length}\n\n` +
    lines.join('\n');
  return { system, user };
}

async function callAi(system: string, user: string): Promise<{ text: string; model: string }> {
  const cfg = getAiConfig();
  if (!cfg.endpoint) throw new Error('Endpoint IA non configuré');
  if (!cfg.model) throw new Error('Modèle IA non configuré');
  if (!cfg.api_key) throw new Error('Clé API du fournisseur manquante');

  const provider = cfg.provider || 'openai_responses';
  let text = '';

  if (provider === 'anthropic') {
    const r = await fetch(cfg.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.api_key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: 1500,
        system,
        messages: [{ role: 'user', content: user }],
      }),
    });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`IA ${r.status}: ${data?.error?.message || JSON.stringify(data).slice(0, 200)}`);
    text = Array.isArray(data.content) ? data.content.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join('').trim() : '';
  } else if (provider === 'openai_chat' || provider === 'custom') {
    const r = await fetch(cfg.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.api_key}` },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`IA ${r.status}: ${data?.error?.message || JSON.stringify(data).slice(0, 200)}`);
    text = typeof data?.choices?.[0]?.message?.content === 'string' ? data.choices[0].message.content.trim() : '';
  } else {
    // OpenAI Responses API (/v1/responses)
    const r = await fetch(cfg.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.api_key}` },
      body: JSON.stringify({
        model: cfg.model,
        input: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`IA ${r.status}: ${data?.error?.message || JSON.stringify(data).slice(0, 200)}`);
    if (typeof data.output_text === 'string' && data.output_text.trim()) {
      text = data.output_text.trim();
    } else if (Array.isArray(data.output)) {
      text = data.output
        .flatMap((o: any) => (Array.isArray(o?.content) ? o.content : []))
        .map((c: any) => (typeof c?.text === 'string' ? c.text : ''))
        .join('')
        .trim();
    }
  }

  if (!text) throw new Error('Réponse IA vide');
  return { text, model: cfg.model };
}

async function summarizeOne(w: { jid: string; name: string | null }): Promise<SummaryRunItem> {
  const last = getLastSummaryToTs(w.jid);
  let msgs: StoredMessage[];
  if (last !== null) {
    msgs = getMessagesAfter(w.jid, last, MAX_BATCH);
  } else {
    // Premier résumé : les 200 derniers messages (évite de tout résumer d'un coup).
    msgs = getMessages(w.jid, 200);
  }
  if (!msgs.length) {
    return { jid: w.jid, name: w.name, ok: true, skipped: true, messages: 0 };
  }
  const { system, user } = buildSummaryPrompt(w.name || 'Groupe', msgs);
  const { text, model } = await callAi(system, user);
  const from_ts = msgs[0].ts;
  const to_ts = msgs[msgs.length - 1].ts;
  addSummary({ jid: w.jid, from_ts, to_ts, summary: text, model });
  return { jid: w.jid, name: w.name, ok: true, messages: msgs.length, summary: text };
}

export async function summarizeAll(opts: { jid?: string } = {}): Promise<SummaryRunResult> {
  if (running) return { ok: false, busy: true, results: [], error: 'Résumé déjà en cours' };
  running = true;
  try {
    const cfg = getAiConfig();
    if (!cfg.endpoint || !cfg.model || !cfg.api_key) {
      throw new Error('Configuration IA incomplète : renseigne endpoint, modèle et clé API dans « Clés API & IA ».');
    }
    const watched: WatchedChat[] = listWatchedChats();
    const targets: Array<{ jid: string; name: string | null }> = opts.jid
      ? (watched.filter((w) => w.jid === opts.jid) as any as Array<{ jid: string; name: string | null }>)
      : watched.map((w) => ({ jid: w.jid, name: w.name }));
    if (opts.jid && targets.length === 0) targets.push({ jid: opts.jid, name: null });

    const results: SummaryRunItem[] = [];
    for (const t of targets) {
      try {
        results.push(await summarizeOne(t));
      } catch (e) {
        results.push({ jid: t.jid, name: t.name, ok: false, error: (e as Error).message });
      }
    }
    return { ok: true, results };
  } catch (e) {
    return { ok: false, results: [], error: (e as Error).message };
  } finally {
    running = false;
  }
}
