import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWs from '@fastify/websocket';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { WaClient } from './baileys.js';
import {
  listContacts,
  getMessages,
  getMessageById,
  getOldestMessage,
  listAllChatJids,
  getReactionsByMessage,
  recordReaction,
  updateMessageBody,
  markMessageDeleted,
  setMessageStarred,
  listStarred,
  resolveLidToPn,
  markRead,
  setContactName,
  recordMessage,
  totals,
  getBackfillState,
  upsertBackfillState,
  resetBackfillState,
  backfillStats,
  listBackfillState,
  countMessagesForJid,
  listGroupJids,
  listMessagesMissingMedia,
  listMessagesByKindForJid,
  countMessagesMissingMedia,
  setMessageMediaPath,
  upsertGroup,
  addWatchedChat,
  listWatchedChats,
  isWatchedChat,
  countWatchedChats,
  setWatchedHistoryStatus,
  removeWatchedChat,
  listApiKeys,
  createApiKey,
  deleteApiKey,
  getAiConfig,
  setAiConfig,
  getMessagesAfter,
  addSummary,
  listSummaries,
  listLatestSummaries,
  getLatestSummary,
  DATA_DIR,
  LOGS_DIR,
} from './storage.js';
import { summarizeAll, isSummarizerRunning } from './summarizer.js';
import type { WAMessage } from '@whiskeysockets/baileys';
import {
  SESSION_COOKIE,
  loadAuth,
  saveAuth,
  verifyPassword,
  createSession,
  verifySession,
  deleteSession,
  parseCookies,
  isIpBlocked,
  recordFailedLogin,
  clearFailedLogins,
} from './auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const MEDIA_DIR = path.resolve(__dirname, '..', 'data', 'media');
const AVATAR_DIR = path.resolve(__dirname, '..', 'data', 'avatars');
if (!fs.existsSync(AVATAR_DIR)) fs.mkdirSync(AVATAR_DIR, { recursive: true });
// Negative cache: JIDs for which WA said "no picture" — we skip for 1h so we
// don't hammer WhatsApp on every chat-row render.
const avatarNegativeCache = new Map<string, number>();
const AVATAR_NEGATIVE_TTL_MS = 60 * 60 * 1000;
function avatarFilePath(jid: string): string {
  // Replace @ and . and : so the filename is safe on all filesystems.
  const safe = jid.replace(/[^a-zA-Z0-9]/g, '_');
  return path.join(AVATAR_DIR, `${safe}.jpg`);
}

const PORT = Number(process.env.PORT ?? 3300);
const HOST = process.env.HOST ?? '127.0.0.1';

const app = Fastify({ logger: false, bodyLimit: 60 * 1024 * 1024 }); // 60MB for media uploads (base64 adds ~33% overhead)
await app.register(fastifyWs);
await app.register(fastifyStatic, { root: PUBLIC_DIR, prefix: '/', decorateReply: false });
await app.register(fastifyStatic, { root: MEDIA_DIR, prefix: '/media/', decorateReply: false });

const wa = new WaClient();
let currentQr: string | null = null;
let currentQrDataUrl: string | null = null;
let currentCode: string | null = null;
type WaStatus = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'logged_out';
let currentStatus: WaStatus = 'idle';

async function qrToDataUrl(qr: string): Promise<string> {
  return QRCode.toDataURL(qr, { margin: 1, width: 260, color: { dark: '#000000', light: '#ffffff' } });
}

// WebSocket broadcast
type WsPayload =
  | { type: 'status'; status: WaStatus }
  | { type: 'qr'; qr: string; dataUrl: string }
  | { type: 'code'; code: string }
  | { type: 'message'; message: any; pushName?: string | null }
  | { type: 'reaction'; message_id: string; participant: string; emoji: string; ts: number; jid: string }
  | { type: 'edit'; message_id: string; jid: string; body: string; ts: number }
  | { type: 'delete'; message_id: string; jid: string; scope: 'everyone' | 'me' }
  | { type: 'star'; message_id: string; starred: boolean }
  | { type: 'history'; chunk: number; chats: number; messages: number; progress: number | null; syncType: number; isLatest: boolean }
  | { type: 'backfill'; phase: 'start' | 'progress' | 'done'; total: number; done: number; jid?: string; requested?: number }
  | { type: 'backfill-snapshot'; snapshot: BackfillSnapshot }
  | { type: 'media-ready'; message_id: string; media_path: string }
  | { type: 'media-backfill'; done: number; total: number; ok: number; finished?: boolean }
  | { type: 'presence'; jid: string; lastKnownPresence: string | null; lastSeen: number | null; updatedAt: number }
  | { type: 'onboarding'; phase: 'done'; watched: any[] }
  | { type: 'summary'; jid: string; summary?: any };

const wsClients = new Set<any>();
function broadcast(payload: WsPayload): void {
  const s = JSON.stringify(payload);
  let sent = 0;
  let dropped = 0;
  for (const c of wsClients) {
    try { c.send(s); sent += 1; } catch { dropped += 1; }
  }
  if (payload.type === 'message' || payload.type === 'reaction' || payload.type === 'edit' || payload.type === 'delete') {
    console.log(`[ws] broadcast ${payload.type} -> ${sent} client(s)${dropped ? ', dropped ' + dropped : ''}`);
  }
}

await wa.start({
  onQr: async (qr) => {
    currentQr = qr;
    currentCode = null;
    currentQrDataUrl = await qrToDataUrl(qr);
    broadcast({ type: 'qr', qr, dataUrl: currentQrDataUrl });
  },
  onPairingCode: (code) => { currentCode = code; currentQr = null; currentQrDataUrl = null; broadcast({ type: 'code', code }); },
  onStatus: (status) => {
    currentStatus = status;
    if (status === 'connected') {
      currentQr = null;
      currentQrDataUrl = null;
      currentCode = null;
      // Fire-and-forget: resolve all unknown LIDs via Baileys' lidMapping store.
      setTimeout(() => { void batchResolveLids().catch((e) => console.warn('[wa] batch lid resolve err:', e?.message)); }, 4000);
    }
    broadcast({ type: 'status', status });
    console.log('[wa] status:', status);
  },
  onMessage: (message, pushName, historical) => {
    if (historical) return; // skip history-sync spam; UI reads them via GET /api/chats/:jid/messages
    broadcast({ type: 'message', message, pushName: pushName ?? null });
  },
  onReaction: (r) => {
    broadcast({ type: 'reaction', ...r });
  },
  onEdit: (e) => {
    broadcast({ type: 'edit', ...e });
  },
  onDelete: (d) => {
    broadcast({ type: 'delete', ...d });
  },
  onHistoryProgress: (p) => {
    broadcast({ type: 'history', ...p });
  },
  onPresence: (p) => {
    broadcast({ type: 'presence', ...p });
  },
}, process.env.WA_PAIRING_PHONE);

// ==================== AUTH MIDDLEWARE + ENDPOINTS ====================
// Routes that are reachable without a session cookie. Everything else requires
// a valid session. On a browser request to a protected HTML page we redirect
// to /login.html; on an API request we return 401 so the fetch() in the SPA
// can detect it and reload the login screen.
const PUBLIC_PATHS = new Set([
  '/login.html',
  '/favicon.ico',
  '/api/login',
  '/api/logout',
]);

function isPublicPath(url: string): boolean {
  const q = url.indexOf('?');
  const path = q >= 0 ? url.slice(0, q) : url;
  return PUBLIC_PATHS.has(path);
}

app.addHook('preHandler', async (req, reply) => {
  // Login désactivé par défaut : accès direct à Phantom.
  // Mettre AUTH_ENABLED=true dans l'environnement pour réactiver le login.
  if (process.env.AUTH_ENABLED !== 'true') return;

  const url = req.url || '/';
  if (isPublicPath(url)) return;
  const cookie = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const user = verifySession(cookie);
  if (user) return;
  if (url.startsWith('/api/')) {
    return reply.code(401).send({ error: 'unauthorized' });
  }
  // HTML / asset request without session -> send to login page.
  return reply.redirect('/login.html');
});

// Cookie flags: only add Secure over HTTPS (so login works on http://localhost / LAN IP too).
function cookieFlags(req: { headers: Record<string, unknown>; protocol?: string }): string {
  const https = req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https';
  return `HttpOnly; SameSite=Lax; Path=/${https ? '; Secure' : ''}`;
}

app.post<{ Body: { username?: string; password?: string } }>(
  '/api/login',
  async (req, reply) => {
    const ip = (req.headers['x-real-ip'] as string) || req.ip || 'unknown';
    if (isIpBlocked(ip)) {
      return reply.code(429).send({ error: 'Trop de tentatives. Reessaye dans 1h.' });
    }
    const { username, password } = req.body || {};
    if (!username || !password) {
      return reply.code(400).send({ error: 'Identifiant et mot de passe requis' });
    }
    const auth = loadAuth();
    if (!auth) {
      // First-run bootstrap: no account exists yet -> the first login creates it.
      saveAuth(username, password);
      const created = loadAuth();
      if (!created) {
        return reply.code(500).send({ error: 'Authentification non configuree cote serveur' });
      }
      const sid = createSession(username);
      reply.header(
        'Set-Cookie',
        `${SESSION_COOKIE}=${sid}; ${cookieFlags(req)}; Max-Age=${7 * 24 * 60 * 60}`,
      );
      return reply.send({ ok: true, username, created: true });
    }
    if (auth.username !== username || !verifyPassword(password, auth.salt, auth.hash)) {
      recordFailedLogin(ip);
      return reply.code(401).send({ error: 'Identifiants invalides' });
    }
    clearFailedLogins(ip);
    const sid = createSession(username);
    // Cookie: HttpOnly (no JS access), SameSite=Lax, Secure only over HTTPS.
    reply.header(
      'Set-Cookie',
      `${SESSION_COOKIE}=${sid}; ${cookieFlags(req)}; Max-Age=${7 * 24 * 60 * 60}`,
    );
    return { ok: true, username };
  },
);

app.post('/api/logout', async (req, reply) => {
  const cookie = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (cookie) deleteSession(cookie);
  reply.header('Set-Cookie', `${SESSION_COOKIE}=; ${cookieFlags(req)}; Max-Age=0`);
  return { ok: true };
});

app.get('/api/me', async (req, reply) => {
  const cookie = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const user = verifySession(cookie);
  if (!user) return reply.code(401).send({ error: 'unauthorized' });
  return { username: user };
});

app.get('/api/health', async () => ({ ok: true, status: currentStatus, ...totals() }));

app.get('/api/debug', async () => ({
  status: currentStatus,
  ws_clients: wsClients.size,
  wa_connected: wa.isConnected(),
  has_qr: !!currentQrDataUrl,
  has_code: !!currentCode,
  ...totals(),
}));

app.get('/api/connect', async () => ({ status: currentStatus, qr: currentQrDataUrl, code: currentCode }));

app.get<{ Querystring: { watched?: string } }>('/api/chats', async (req) => {
  const onlyWatched = req.query.watched === '1';
  let rows = listContacts(onlyWatched ? 10_000 : 500);
  if (onlyWatched) {
    const w = new Set(listWatchedChats().map((c) => c.jid));
    rows = rows.filter((c) => w.has(c.jid));
  }
  return rows.map(c => ({
    ...c,
    resolved_pn: c.jid.endsWith('@lid') ? resolveLidToPn(c.jid) : null,
  }));
});

// ==================== Onboarding ====================
// Apres la connexion : on charge la liste des communautes/groupes du compte,
// l'utilisateur choisit ceux qu'il veut suivre, puis choisit pour chacun
// entre "historique complet" et "commencer maintenant".

app.get('/api/onboarding/state', async () => ({
  connected: wa.isConnected(),
  completed: countWatchedChats() > 0,
  watched: listWatchedChats(),
}));

app.get('/api/onboarding/catalog', async (req, reply) => {
  if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
  let metas: Awaited<ReturnType<typeof wa.listAllGroups>>;
  try {
    metas = await wa.listAllGroups();
  } catch (e) {
    return reply.code(502).send({ error: 'fetch groups failed: ' + (e as Error).message });
  }
  interface ObGroup { jid: string; name: string; kind: string; size: number | null; announce?: boolean; }
  interface ObCommunity { jid: string; name: string; groups: ObGroup[]; }
  const communities = new Map<string, ObCommunity>();
  const standalone: ObGroup[] = [];
  const isCommunityRoot = (g: any) => Boolean(g.isCommunity) && !g.isCommunityAnnounce;
  // 1) racines de communautes
  for (const g of metas) {
    if (isCommunityRoot(g)) {
      communities.set(g.id, { jid: g.id, name: g.subject || 'Communaute', groups: [] });
    }
  }
  // 2) groupes (rattaches a une communaute ou autonomes)
  for (const g of metas) {
    const parent = (g as any).linkedParent ? String((g as any).linkedParent) : null;
    if (parent) {
      if (!communities.has(parent)) communities.set(parent, { jid: parent, name: 'Communaute', groups: [] });
      communities.get(parent)!.groups.push({
        jid: g.id, name: g.subject || g.id, kind: 'community', size: g.size ?? null, announce: Boolean(g.isCommunityAnnounce),
      });
      upsertGroup(g.id, g.subject ?? null, g.desc ?? null, parent);
    } else if (!isCommunityRoot(g)) {
      standalone.push({ jid: g.id, name: g.subject || g.id, kind: 'group', size: g.size ?? null });
      upsertGroup(g.id, g.subject ?? null, g.desc ?? null, null);
    } else {
      upsertGroup(g.id, g.subject ?? null, g.desc ?? null, null);
    }
  }
  const comms = [...communities.values()]
    .map((c) => ({ ...c, groups: c.groups.sort((a, b) => a.name.localeCompare(b.name)) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    communities: comms,
    groups: standalone.sort((a, b) => a.name.localeCompare(b.name)),
    total: comms.reduce((n, c) => n + c.groups.length, 0) + standalone.length,
  };
});

app.post<{ Body: { chats?: Array<{ jid?: string; name?: string; kind?: string; historyMode?: string }> } }>(
  '/api/onboarding/complete',
  async (req, reply) => {
    const raw = Array.isArray(req.body?.chats) ? req.body!.chats! : [];
    const chats = raw
      .filter((c) => typeof c?.jid === 'string' && c.jid!.endsWith('@g.us'))
      .map((c) => ({
        jid: c.jid!,
        name: typeof c.name === 'string' ? c.name : null,
        kind: c.kind === 'community' ? 'community' : 'group',
        historyMode: c.historyMode === 'full' ? ('full' as const) : ('now' as const),
      }));
    if (!chats.length) return reply.code(400).send({ error: 'aucune conversation selectionnee' });
    // Persiste les messages mis en attente pendant l'onboarding :
    // - 'full' : tout (historique + live) pour servir d'ancre au backfill
    // - 'now'  : seulement les messages live reçus depuis la connexion
    const flushed = wa.flushPendingHistory(Object.fromEntries(chats.map((c) => [c.jid, c.historyMode])));
    for (const c of chats) {
      addWatchedChat({ jid: c.jid, name: c.name, kind: c.kind, history_mode: c.historyMode });
    }
    const fullJids = chats.filter((c) => c.historyMode === 'full').map((c) => c.jid);
    let backfillStarted = false;
    if (fullJids.length) {
      const r = startBackfill({
        jids: fullJids,
        maxPages: 30,
        delayMs: 1200,
        force: true,
        onChatDone: (jid) => setWatchedHistoryStatus(jid, 'done'),
      });
      backfillStarted = r.ok;
    }
    broadcast({ type: 'onboarding', phase: 'done', watched: listWatchedChats() });
    return { ok: true, watched: chats.length, flushed, backfillStarted, backfillJids: fullJids };
  },
);

app.post('/api/onboarding/reset', async () => {
  const rows = listWatchedChats();
  for (const r of rows) removeWatchedChat(r.jid);
  wa.clearPendingHistory();
  return { ok: true, removed: rows.length };
});

// ==================== Clés API ====================

app.get('/api/keys', async () => listApiKeys());

app.post<{ Body: { name?: string } }>('/api/keys', async (req, reply) => {
  const name = String(req.body?.name ?? '').trim().slice(0, 60) || 'Cle API';
  const row = createApiKey(name);
  return reply.code(201).send(row);
});

app.delete<{ Params: { id: string } }>('/api/keys/:id', async (req, reply) => {
  const ok = deleteApiKey(Number(req.params.id));
  if (!ok) return reply.code(404).send({ error: 'not found' });
  return { ok: true };
});

// ==================== Configuration IA (endpoint / modèle / clé fournisseur) ====================

app.get('/api/ai-config', async () => getAiConfig());

app.post<{ Body: { provider?: string; endpoint?: string; model?: string; api_key?: string } }>('/api/ai-config', async (req) => {
  const b = req.body || {};
  const patch: { provider?: string; endpoint?: string; model?: string; api_key?: string } = {};
  if (b.provider !== undefined) patch.provider = String(b.provider).slice(0, 40);
  if (b.endpoint !== undefined) patch.endpoint = String(b.endpoint).slice(0, 300);
  if (b.model !== undefined) patch.model = String(b.model).slice(0, 120);
  if (b.api_key !== undefined) patch.api_key = String(b.api_key).slice(0, 300);
  return setAiConfig(patch);
});

// ==================== Résumés IA par conversation ====================
// Le summarizer interne (src/summarizer.ts) lit les nouveaux messages avec le
// curseur du dernier résumé, appelle l'IA configurée et stocke le résultat ici.

// Intervalle du résumé automatique en minutes (0 = manuel uniquement).
const SUMMARY_INTERVAL_MIN = Number(process.env.SUMMARY_INTERVAL_MIN ?? 15);

// Derniers résumés : ?jid=... → historique de ce chat ; sinon 1 dernier par chat.
app.get<{ Querystring: { jid?: string; limit?: string } }>('/api/summaries', async (req) => {
  if (req.query.jid) {
    const limit = Math.min(Number(req.query.limit ?? 10), 50);
    return { jid: req.query.jid, latest: getLatestSummary(req.query.jid), items: listSummaries(req.query.jid, limit) };
  }
  return listLatestSummaries();
});

// Enregistrement manuel d'un résumé (utile aussi pour un agent externe).
app.post<{ Body: { jid?: string; summary?: string; from_ts?: number; to_ts?: number; model?: string } }>(
  '/api/summaries',
  async (req, reply) => {
    const b = req.body || {};
    if (!b.jid || !b.summary) return reply.code(400).send({ error: 'jid et summary requis' });
    const now = Math.floor(Date.now() / 1000);
    const row = addSummary({
      jid: String(b.jid),
      summary: String(b.summary),
      from_ts: Number(b.from_ts ?? 0),
      to_ts: Number(b.to_ts ?? now),
      model: b.model ? String(b.model) : null,
    });
    broadcast({ type: 'summary', jid: row.jid, summary: row });
    return row;
  },
);

// Lance le summarizer tout de suite (un chat ou tous les chats suivis).
app.post<{ Body: { jid?: string } }>('/api/summaries/run', async (req, reply) => {
  const jid = req.body?.jid ? String(req.body.jid) : undefined;
  const res = await summarizeAll({ jid });
  if (!res.ok) return reply.code(res.busy ? 409 : 400).send(res);
  for (const it of res.results) {
    if (it.ok && it.summary) {
      const row = getLatestSummary(it.jid);
      broadcast({ type: 'summary', jid: it.jid, summary: row });
    }
  }
  return res;
});

// État du summarizer (configuré ou non, en cours ou non, intervalle auto).
app.get('/api/summaries/status', async () => {
  const cfg = getAiConfig();
  return {
    configured: !!(cfg.endpoint && cfg.model && cfg.api_key),
    running: isSummarizerRunning(),
    intervalMin: SUMMARY_INTERVAL_MIN,
  };
});

async function batchResolveLids(): Promise<{ attempted: number; resolved: number }> {
  if (!wa.isConnected()) return { attempted: 0, resolved: 0 };
  const rows = listContacts(5000);
  const lids = new Set<string>();
  for (const c of rows) {
    if (c.jid.endsWith('@lid') && !resolveLidToPn(c.jid)) lids.add(c.jid);
  }
  let resolved = 0;
  let attempted = 0;
  for (const lid of lids) {
    attempted += 1;
    const pn = await wa.resolveLid(lid);
    if (pn) resolved += 1;
    if (attempted % 25 === 0) await new Promise((r) => setTimeout(r, 50));
  }
  if (attempted > 0) {
    console.log(`[wa] batch LID resolve: ${resolved}/${attempted} mapped`);
  }
  return { attempted, resolved };
}

app.post('/api/admin/resolve-lids', async () => batchResolveLids());

let refreshGroupsRunning = false;
app.post<{ Body: { delayMs?: number } }>(
  '/api/admin/refresh-groups',
  async (req, reply) => {
    if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
    if (refreshGroupsRunning) return reply.code(409).send({ error: 'already running' });
    const delayMs = Math.max(200, Math.min(Number(req.body?.delayMs ?? 400), 5000));
    refreshGroupsRunning = true;
    void (async () => {
      const jids = listGroupJids();
      let ok = 0;
      let fail = 0;
      console.log(`[refresh-groups] starting on ${jids.length} groups, delayMs=${delayMs}`);
      for (const jid of jids) {
        if (!wa.isConnected()) break;
        const r = await wa.refreshGroupMetadata(jid);
        if (r) ok += 1; else fail += 1;
        await new Promise((res) => setTimeout(res, delayMs));
      }
      refreshGroupsRunning = false;
      console.log(`[refresh-groups] done: ${ok} refreshed, ${fail} failed`);
    })();
    return { ok: true, started: true, total: listGroupJids().length };
  },
);

app.get('/api/admin/refresh-groups-status', async () => ({ running: refreshGroupsRunning }));

// Force-fetch media for one stored message. Works when we persisted the raw
// proto with its media keys. Returns the new media_path on success.
app.post<{ Params: { id: string } }>('/api/messages/:id/download-media', async (req, reply) => {
  const { id } = req.params;
  if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
  const stored = getMessageById(id);
  if (!stored) return reply.code(404).send({ error: 'message not found' });
  if (!stored.media_kind) return reply.code(400).send({ error: 'not a media message' });
  if (stored.media_path) return { ok: true, media_path: stored.media_path, cached: true };
  const path = await wa.downloadMediaForStoredId(id, {
    jid: stored.jid,
    from_me: stored.from_me,
    participant: stored.participant,
  });
  if (!path) return reply.code(422).send({ error: 'download failed (likely no raw_message stored)' });
  setMessageMediaPath(id, path);
  broadcast({ type: 'media-ready', message_id: id, media_path: path });
  return { ok: true, media_path: path };
});

let mediaBackfillRunning = false;
app.post<{ Body: { limit?: number; delayMs?: number } }>(
  '/api/admin/download-missing-media',
  async (req, reply) => {
    if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
    if (mediaBackfillRunning) return reply.code(409).send({ error: 'already running' });
    const limit = Math.max(1, Math.min(Number(req.body?.limit ?? 500), 5000));
    const delayMs = Math.max(100, Math.min(Number(req.body?.delayMs ?? 300), 5000));
    mediaBackfillRunning = true;
    void (async () => {
      try {
        const rows = listMessagesMissingMedia(limit);
        let done = 0;
        let ok = 0;
        console.log(`[media-backfill] starting on ${rows.length} rows with raw_message`);
        for (const r of rows) {
          if (!wa.isConnected()) break;
          const p = await wa.downloadMediaForStoredId(r.id, {
            jid: r.jid,
            from_me: r.from_me,
            participant: r.participant,
          });
          if (p) {
            setMessageMediaPath(r.id, p);
            broadcast({ type: 'media-ready', message_id: r.id, media_path: p });
            ok += 1;
          }
          done += 1;
          if (done % 20 === 0) {
            broadcast({ type: 'media-backfill', done, total: rows.length, ok });
          }
          await new Promise((res) => setTimeout(res, delayMs));
        }
        broadcast({ type: 'media-backfill', done, total: rows.length, ok, finished: true });
        console.log(`[media-backfill] done ${done}/${rows.length}, ${ok} fetched`);
      } catch (e) {
        console.error('[media-backfill] err:', (e as Error).message);
      } finally {
        mediaBackfillRunning = false;
      }
    })();
    return { ok: true, started: true };
  },
);

app.get('/api/admin/media-missing', async () => ({
  missing: countMessagesMissingMedia(),
  running: mediaBackfillRunning,
}));

// Lazy single-chat metadata refresh, called when the UI opens a group chat.
app.post<{ Params: { jid: string } }>('/api/chats/:jid/refresh-meta', async (req, reply) => {
  const { jid } = req.params;
  if (!jid.endsWith('@g.us')) return { ok: true, skipped: true };
  if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
  const ok = await wa.refreshGroupMetadata(jid);
  return { ok };
});

app.post<{ Params: { jid: string }; Body: { count?: number } }>(
  '/api/chats/:jid/fetch-older',
  async (req, reply) => {
    const { jid } = req.params;
    const count = Math.max(1, Math.min(Number(req.body?.count ?? 50), 50));
    if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
    const oldest = getOldestMessage(jid);
    if (!oldest) return reply.code(404).send({ error: 'no local messages for this chat' });
    const key = {
      id: oldest.id,
      remoteJid: oldest.jid,
      fromMe: !!oldest.from_me,
      participant: oldest.participant ?? undefined,
    };
    const tsSec = Math.floor(oldest.ts / 1000);
    const sessionId = await wa.fetchOlderHistory(key, tsSec, count);
    return { ok: true, sessionId, oldestLocal: { id: oldest.id, ts: oldest.ts } };
  },
);

interface BackfillSnapshot {
  running: boolean;
  aborting: boolean;
  started_at: number | null;
  total: number;
  done: number;
  requested: number;
  new_messages: number;
  current_jid: string | null;
  max_pages: number;
  delay_ms: number;
  force: boolean;
}
const backfillRun: BackfillSnapshot = {
  running: false,
  aborting: false,
  started_at: null,
  total: 0,
  done: 0,
  requested: 0,
  new_messages: 0,
  current_jid: null,
  max_pages: 0,
  delay_ms: 0,
  force: false,
};
let backfillRunning = false;
let backfillAbort = false;
interface BackfillOpts {
  maxPages?: number;
  delayMs?: number;
  onlyKinds?: string[] | null;
  jids?: string[] | null;
  force?: boolean;
  resumeOnly?: boolean;
  onChatDone?: (jid: string, exhausted: 0 | 1) => void;
}

function startBackfill(opts: BackfillOpts): { ok: boolean; error?: string } {
    if (!wa.isConnected()) return { ok: false, error: 'not connected' };
    if (backfillRunning) return { ok: false, error: 'backfill already running' };
    const maxPages = Math.max(1, Math.min(Number(opts.maxPages ?? 10), 50));
    const delayMs = Math.max(400, Math.min(Number(opts.delayMs ?? 1200), 10_000));
    const onlyKinds = Array.isArray(opts.onlyKinds) ? opts.onlyKinds : null;
    const onlyJids = Array.isArray(opts.jids) && opts.jids.length ? new Set(opts.jids) : null;
    const force = Boolean(opts.force);
    const resumeOnly = Boolean(opts.resumeOnly);
    backfillRunning = true;
    backfillAbort = false;
    // Reset the live snapshot before we know the final target count. Everything
    // else fills in once we compute the list below.
    backfillRun.running = true;
    backfillRun.aborting = false;
    backfillRun.started_at = Date.now();
    backfillRun.total = 0;
    backfillRun.done = 0;
    backfillRun.requested = 0;
    backfillRun.new_messages = 0;
    backfillRun.current_jid = null;
    backfillRun.max_pages = maxPages;
    backfillRun.delay_ms = delayMs;
    backfillRun.force = force;
    void (async () => {
      try {
        const all = listAllChatJids();
        const contactsMap = new Map(listContacts(10_000).map((c) => [c.jid, c]));
        let targets = onlyJids
          ? all.filter((c) => onlyJids.has(c.jid))
          : onlyKinds
            ? all.filter((c) => onlyKinds.includes(contactsMap.get(c.jid)?.kind ?? 'dm'))
            : all;
        // Default mode: skip chats already marked exhausted (we proved the
        // phone has no older history for them). force=true re-tries them.
        // resumeOnly is the same as default here, kept for explicit intent.
        let skipped = 0;
        targets = targets.filter(({ jid }) => {
          const st = getBackfillState(jid);
          if (!st) return true;
          if (st.exhausted === 1 && !force) { skipped += 1; return false; }
          if (resumeOnly && st.exhausted === 1) { skipped += 1; return false; }
          return true;
        });
        backfillRun.total = targets.length;
        broadcast({ type: 'backfill', phase: 'start', total: targets.length, done: 0 });
        console.log(`[backfill] starting: ${targets.length} target chats (skipped ${skipped} exhausted), maxPages=${maxPages}, delayMs=${delayMs}${force ? ', force=true' : ''}`);
        for (const { jid } of targets) {
          if (backfillAbort) break;
          if (!wa.isConnected()) break;
          backfillRun.current_jid = jid;
          let oldestBefore = getOldestMessage(jid);
          if (!oldestBefore) {
            // Chat ajouté plus tard (mode "Ajouter des groupes") : aucune ancre
            // locale. On tente une demande ON_DEMAND depuis "maintenant" pour
            // amorcer l'historique ; le reste suit dans la boucle classique.
            const w = listWatchedChats().find((x) => x.jid === jid);
            if (w && w.history_mode === 'full') {
              try {
                await wa.fetchOlderHistory(
                  { id: '', remoteJid: jid, fromMe: false } as any,
                  Math.floor(Date.now() / 1000),
                  50,
                );
                await new Promise((r) => setTimeout(r, Math.max(delayMs, 1500)));
                oldestBefore = getOldestMessage(jid);
              } catch { /* ignore */ }
            }
          }
          if (!oldestBefore) { backfillRun.done += 1; opts.onChatDone?.(jid, 1); continue; }
          let localPages = 0;
          let localNewMsgs = 0;
          let exhausted = 0 as 0 | 1;
          let currentOldestId = oldestBefore.id;
          let currentOldestTs = oldestBefore.ts;
          for (let page = 0; page < maxPages; page++) {
            if (backfillAbort) break;
            const beforeCount = countMessagesForJid(jid);
            const key = {
              id: currentOldestId,
              remoteJid: jid,
              fromMe: !!oldestBefore.from_me,
              participant: oldestBefore.participant ?? undefined,
            };
            const sid = await wa.fetchOlderHistory(key, Math.floor(currentOldestTs / 1000), 50);
            if (!sid) { exhausted = 1; break; }
            backfillRun.requested += 1;
            localPages += 1;
            await new Promise((r) => setTimeout(r, delayMs));
            const after = getOldestMessage(jid);
            const afterCount = countMessagesForJid(jid);
            localNewMsgs += Math.max(0, afterCount - beforeCount);
            if (!after || after.id === currentOldestId) {
              exhausted = 1;
              break;
            }
            currentOldestId = after.id;
            currentOldestTs = after.ts;
          }
          // Persist what we learned about this chat so a crash/reload resumes
          // from here instead of refetching the same window.
          upsertBackfillState(jid, {
            exhausted,
            last_fetch_at: Date.now(),
            pages_fetched: (getBackfillState(jid)?.pages_fetched ?? 0) + localPages,
            last_oldest_id: currentOldestId,
            last_oldest_ts: currentOldestTs,
          });
          backfillRun.new_messages += localNewMsgs;
          opts.onChatDone?.(jid, exhausted);
          backfillRun.done += 1;
          if (backfillRun.done % 5 === 0 || backfillRun.done === targets.length) {
            broadcast({
              type: 'backfill',
              phase: 'progress',
              total: targets.length,
              done: backfillRun.done,
              jid,
              requested: backfillRun.requested,
            });
          }
        }
        broadcast({
          type: 'backfill',
          phase: 'done',
          total: targets.length,
          done: backfillRun.done,
          requested: backfillRun.requested,
        });
        console.log(`[backfill] done ${backfillRun.done}/${targets.length} chats, ${backfillRun.requested} requests, +${backfillRun.new_messages} new messages persisted`);
        // After pulling potentially thousands of old messages, many new @lid
        // identities will have been persisted. Kick a resolve pass so their
        // phone numbers land in lid_pn_map and the UI can show real labels.
        setTimeout(() => {
          void batchResolveLids().catch((e) => console.warn('[wa] post-backfill lid resolve err:', e?.message));
        }, 2000);
      } catch (e) {
        console.error('[backfill] err:', (e as Error).message);
      } finally {
        backfillRunning = false;
        backfillAbort = false;
        backfillRun.running = false;
        backfillRun.aborting = false;
      }
    })();
    return { ok: true };
}

app.post<{
  Body: {
    maxPages?: number;
    delayMs?: number;
    onlyKinds?: string[];
    jids?: string[];
    force?: boolean;
    resumeOnly?: boolean;
  };
}>(
  '/api/admin/backfill-all',
  async (req, reply) => {
    const r = startBackfill({
      maxPages: req.body?.maxPages,
      delayMs: req.body?.delayMs,
      onlyKinds: Array.isArray(req.body?.onlyKinds) ? req.body!.onlyKinds! : null,
      jids: Array.isArray(req.body?.jids) ? req.body!.jids! : null,
      force: Boolean(req.body?.force),
      resumeOnly: Boolean(req.body?.resumeOnly),
      onChatDone: (jid) => { if (isWatchedChat(jid)) setWatchedHistoryStatus(jid, 'done'); },
    });
    if (!r.ok) return reply.code(r.error === 'not connected' ? 503 : 409).send({ error: r.error });
    return { ok: true, started: true, total_estimate: 'computing' };
  },
);

app.post('/api/admin/backfill-abort', async () => {
  if (!backfillRunning) return { ok: true, running: false };
  backfillAbort = true;
  return { ok: true, running: true, aborting: true };
});

app.get('/api/admin/backfill-status', async () => ({
  ...backfillRun,
  stats: {
    ...backfillStats(),
    chats_total: listAllChatJids().length,
  },
}));

app.get('/api/admin/backfill-report', async () => {
  const stats = backfillStats();
  const all = listAllChatJids();
  const known = new Set<string>(listBackfillState().map((s) => s.jid));
  const untouched = all.filter((c) => !known.has(c.jid)).length;
  return { ...stats, chats_total: all.length, untouched };
});

app.post<{ Body: { jid?: string } }>(
  '/api/admin/backfill-reset',
  async (req) => {
    const removed = resetBackfillState(req.body?.jid);
    return { ok: true, removed };
  },
);

app.post<{ Body: { phone?: string } }>('/api/admin/relink', async (req, reply) => {
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  // Clear cached auth artefacts so the client UI forgets the previous session.
  currentQr = null;
  currentQrDataUrl = null;
  currentCode = null;
  currentStatus = 'connecting';
  broadcast({ type: 'status', status: currentStatus });
  try {
    await wa.relink(phone || undefined);
    return { ok: true, mode: phone ? 'pairing' : 'qr' };
  } catch (e) {
    return reply.code(500).send({ error: (e as Error).message });
  }
});

app.get<{ Params: { jid: string }; Querystring: { before?: string; after?: string; limit?: string } }>(
  '/api/chats/:jid/messages',
  async (req) => {
    const { jid } = req.params;
    const limit = Math.min(Number(req.query.limit ?? 50), 200);
    const before = req.query.before ? Number(req.query.before) : undefined;
    const after = req.query.after ? Number(req.query.after) : undefined;
    const rows = after !== undefined ? getMessagesAfter(jid, after, limit) : getMessages(jid, limit, before);
    const reactions = getReactionsByMessage(rows.map(r => r.id));
    return rows.map(r => ({
      ...r,
      reactions: reactions[r.id] ?? [],
      participant_pn: r.participant && r.participant.endsWith('@lid') ? resolveLidToPn(r.participant) : null,
    }));
  },
);

// Avatar of a chat/contact. Served from local cache; downloaded from WA on
// first request. Returns 404 when WA refused (privacy or no picture). The
// frontend falls back to the deterministic gradient+initials avatar in that
// case. Honors a negative cache to avoid hammering WA for JIDs that have no
// picture.
app.get<{ Params: { jid: string }; Querystring: { refresh?: string } }>(
  '/api/chats/:jid/avatar',
  async (req, reply) => {
    const { jid } = req.params;
    const refresh = req.query.refresh === '1';
    const fp = avatarFilePath(jid);
    const serveFile = () => {
      const buf = fs.readFileSync(fp);
      reply.header('Content-Type', 'image/jpeg');
      reply.header('Cache-Control', 'public, max-age=86400'); // 1 day browser cache
      return reply.send(buf);
    };
    if (!refresh && fs.existsSync(fp)) {
      return serveFile();
    }
    // Negative cache: skip if we recently got "no picture" for this JID.
    const negAt = avatarNegativeCache.get(jid);
    if (!refresh && negAt && (Date.now() - negAt) < AVATAR_NEGATIVE_TTL_MS) {
      return reply.code(404).send({ error: 'no picture' });
    }
    if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
    try {
      const url = await wa.fetchProfilePicUrl(jid, 'preview');
      if (!url) {
        avatarNegativeCache.set(jid, Date.now());
        return reply.code(404).send({ error: 'no picture' });
      }
      const resp = await fetch(url);
      if (!resp.ok) {
        avatarNegativeCache.set(jid, Date.now());
        return reply.code(404).send({ error: 'fetch failed' });
      }
      const arr = new Uint8Array(await resp.arrayBuffer());
      fs.writeFileSync(fp, Buffer.from(arr));
      avatarNegativeCache.delete(jid); // positive hit, clear negative
      return serveFile();
    } catch (e) {
      avatarNegativeCache.set(jid, Date.now());
      return reply.code(404).send({ error: (e as Error).message });
    }
  },
);

// Media gallery for a single chat. Kinds is a comma-separated list, defaults to
// 'image,video'. Returns stored messages (with media_path) sorted ts DESC.
app.get<{ Params: { jid: string }; Querystring: { kinds?: string; limit?: string } }>(
  '/api/chats/:jid/media',
  async (req) => {
    const kinds = (req.query.kinds ?? 'image,video').split(',').map((k) => k.trim()).filter(Boolean);
    const limit = Math.min(Number(req.query.limit ?? 200), 500);
    const rows = listMessagesByKindForJid(req.params.jid, kinds, limit);
    return rows;
  },
);

// DIAG: subscribe to presence on the N most recently active chats and return
// the count. Use with a short wait, then tail phantom.log for '[presence-raw]'.
app.post<{ Body: { limit?: number } }>('/api/admin/presence-probe', async (req, reply) => {
  if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
  const limit = Math.max(1, Math.min(Number(req.body?.limit ?? 10), 50));
  const chats = listAllChatJids().slice(0, limit);
  for (const c of chats) {
    wa.subscribePresence(c.jid).catch(() => {});
  }
  return { subscribed: chats.length, jids: chats.map((c) => c.jid) };
});

// Presence of a chat (online / lastSeen / typing). Returns the last known state
// from the cache and triggers a subscription so future updates are pushed via
// WS as { type: 'presence', jid, lastKnownPresence, lastSeen }. WhatsApp may
// return nothing due to its reciprocity rule (stealth mode): we expose what we
// get, honestly.
app.get<{ Params: { jid: string } }>('/api/chats/:jid/presence', async (req, reply) => {
  const { jid } = req.params;
  if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
  // Fire subscription (non-blocking). The result (if any) will come via WS.
  wa.subscribePresence(jid).catch(() => {});
  const cached = wa.getPresence(jid);
  return cached ?? { jid, lastKnownPresence: null, lastSeen: null, updatedAt: null };
});

// Rich group info: subject, description, participants with admin role, invite
// code when accessible. 404 for non-group, 503 when Baileys is not connected.
app.get<{ Params: { jid: string } }>('/api/chats/:jid/group-info', async (req, reply) => {
  const { jid } = req.params;
  if (!jid.endsWith('@g.us')) return reply.code(404).send({ error: 'not a group' });
  if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
  const info = await wa.getGroupInfo(jid);
  if (!info) return reply.code(404).send({ error: 'group not found' });
  // Resolve @lid participants to phone numbers when known, for display.
  const participantsResolved = info.participants.map((p) => ({
    ...p,
    pn: p.jid.endsWith('@lid') ? resolveLidToPn(p.jid) : null,
  }));
  return { ...info, participants: participantsResolved };
});

app.post<{ Params: { jid: string } }>('/api/chats/:jid/read', async (req) => {
  markRead(req.params.jid);
  return { ok: true };
});

app.post<{ Params: { jid: string }; Body: { name: string } }>('/api/chats/:jid/name', async (req) => {
  setContactName(req.params.jid, req.body.name);
  return { ok: true };
});

function buildQuotedFromStored(id: string): WAMessage | null {
  const stored = getMessageById(id);
  if (!stored) return null;
  return {
    key: {
      id: stored.id,
      remoteJid: stored.jid,
      fromMe: !!stored.from_me,
      participant: stored.participant ?? undefined,
    },
    message: {
      conversation: stored.body ?? '',
    },
    messageTimestamp: Math.floor(stored.ts / 1000),
  } as unknown as WAMessage;
}

app.post<{
  Params: { jid: string };
  Body: { text: string; quotedId?: string; mentions?: string[] };
}>(
  '/api/chats/:jid/send',
  async (req, reply) => {
    const { jid } = req.params;
    const { text, quotedId, mentions } = req.body;
    if (!text || !text.trim()) return reply.code(400).send({ error: 'text required' });
    if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
    try {
      const quoted = quotedId ? buildQuotedFromStored(quotedId) ?? undefined : undefined;
      const id = await wa.sendText(jid, text.trim(), { quoted, mentions });
      if (id) {
        const stored = recordMessage({
          id,
          jid,
          from_me: 1,
          ts: Date.now(),
          body: text.trim(),
          participant: null,
          participant_name: null,
          media_kind: null,
          media_path: null,
          quoted_id: quotedId ?? null,
        });
        broadcast({ type: 'message', message: stored });
      }
      return { ok: true, id };
    } catch (e) {
      return reply.code(500).send({ error: (e as Error).message });
    }
  },
);

// Send media (image / video / audio / document). Body is JSON with base64 data
// to avoid depending on @fastify/multipart. Overhead is ~33% but keeps the
// server-side code dep-free.
app.post<{
  Params: { jid: string };
  Body: {
    kind: 'image' | 'video' | 'audio' | 'document';
    filename?: string;
    mimetype?: string;
    dataBase64: string;
    caption?: string;
  };
}>(
  '/api/chats/:jid/send-media',
  async (req, reply) => {
    const { jid } = req.params;
    const { kind, filename, mimetype, dataBase64, caption } = req.body;
    if (!['image', 'video', 'audio', 'document'].includes(kind)) {
      return reply.code(400).send({ error: 'bad kind' });
    }
    if (!dataBase64) return reply.code(400).send({ error: 'missing data' });
    if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
    try {
      const buffer = Buffer.from(dataBase64, 'base64');
      const id = await wa.sendMedia(jid, kind, buffer, filename, caption, mimetype);
      if (!id) return reply.code(500).send({ error: 'send failed' });
      // Save a local copy so the bubble shows the media immediately.
      const extGuess = (() => {
        if (filename && filename.includes('.')) return filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
        if (kind === 'image') return 'jpg';
        if (kind === 'video') return 'mp4';
        if (kind === 'audio') return 'ogg';
        return 'bin';
      })();
      const fname = `${id.replace(/[^a-zA-Z0-9]/g, '_')}.${extGuess}`;
      const diskPath = path.join(MEDIA_DIR, fname);
      try {
        fs.writeFileSync(diskPath, buffer);
      } catch (e) {
        console.warn('[send-media] local copy failed:', (e as Error).message);
      }
      const stored = recordMessage({
        id,
        jid,
        from_me: 1,
        ts: Date.now(),
        body: caption ?? null,
        participant: null,
        participant_name: null,
        media_kind: kind,
        media_path: path.join('media', fname),
        media_mimetype: mimetype ?? null,
        media_size: buffer.length,
      });
      broadcast({ type: 'message', message: stored });
      return { ok: true, id };
    } catch (e) {
      return reply.code(500).send({ error: (e as Error).message });
    }
  },
);

app.post<{ Params: { id: string }; Body: { text: string } }>(
  '/api/messages/:id/edit',
  async (req, reply) => {
    const { id } = req.params;
    const { text } = req.body;
    if (!text || !text.trim()) return reply.code(400).send({ error: 'text required' });
    if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
    const stored = getMessageById(id);
    if (!stored) return reply.code(404).send({ error: 'message not found' });
    if (!stored.from_me) return reply.code(403).send({ error: 'can only edit own messages' });
    try {
      await wa.editMessage(
        stored.jid,
        { id: stored.id, fromMe: !!stored.from_me, participant: stored.participant ?? undefined },
        text.trim(),
      );
      const ts = Date.now();
      updateMessageBody(id, text.trim(), ts);
      broadcast({ type: 'edit', message_id: id, jid: stored.jid, body: text.trim(), ts });
      return { ok: true };
    } catch (e) {
      return reply.code(500).send({ error: (e as Error).message });
    }
  },
);

app.post<{ Params: { id: string }; Body: { scope?: 'everyone' | 'me' } }>(
  '/api/messages/:id/delete',
  async (req, reply) => {
    const { id } = req.params;
    const scope = req.body.scope ?? 'everyone';
    if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
    const stored = getMessageById(id);
    if (!stored) return reply.code(404).send({ error: 'message not found' });
    try {
      if (scope === 'everyone') {
        if (!stored.from_me) return reply.code(403).send({ error: 'can only delete-for-everyone own messages' });
        await wa.deleteForEveryone(
          stored.jid,
          { id: stored.id, fromMe: !!stored.from_me, participant: stored.participant ?? undefined },
        );
      } else {
        await wa.deleteForMe(stored.jid, { id: stored.id, fromMe: !!stored.from_me }, Math.floor(stored.ts / 1000));
      }
      markMessageDeleted(id, scope, Date.now());
      broadcast({ type: 'delete', message_id: id, jid: stored.jid, scope });
      return { ok: true };
    } catch (e) {
      return reply.code(500).send({ error: (e as Error).message });
    }
  },
);

app.post<{ Params: { id: string }; Body: { starred: boolean } }>(
  '/api/messages/:id/star',
  async (req, reply) => {
    const { id } = req.params;
    const starred = !!req.body.starred;
    const stored = getMessageById(id);
    if (!stored) return reply.code(404).send({ error: 'message not found' });
    try {
      setMessageStarred(id, starred);
      if (wa.isConnected()) {
        await wa.starMessage(
          stored.jid,
          { id: stored.id, fromMe: !!stored.from_me },
          starred,
        );
      }
      broadcast({ type: 'star', message_id: id, starred });
      return { ok: true };
    } catch (e) {
      return reply.code(500).send({ error: (e as Error).message });
    }
  },
);

app.get('/api/starred', async () => listStarred(500));

app.post<{ Params: { id: string }; Body: { seconds?: 86400 | 604800 | 2592000; unpin?: boolean } }>(
  '/api/messages/:id/pin',
  async (req, reply) => {
    const { id } = req.params;
    const stored = getMessageById(id);
    if (!stored) return reply.code(404).send({ error: 'message not found' });
    if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
    try {
      if (req.body.unpin) {
        await wa.unpinMessage(
          stored.jid,
          { id: stored.id, fromMe: !!stored.from_me, participant: stored.participant ?? undefined },
        );
      } else {
        const seconds = req.body.seconds ?? 86400;
        await wa.pinMessage(
          stored.jid,
          { id: stored.id, fromMe: !!stored.from_me, participant: stored.participant ?? undefined },
          seconds,
        );
      }
      return { ok: true };
    } catch (e) {
      return reply.code(500).send({ error: (e as Error).message });
    }
  },
);

app.post<{ Params: { id: string }; Body: { emoji: string } }>(
  '/api/messages/:id/react',
  async (req, reply) => {
    const { id } = req.params;
    const { emoji } = req.body;
    if (typeof emoji !== 'string') return reply.code(400).send({ error: 'emoji required' });
    if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
    const stored = getMessageById(id);
    if (!stored) return reply.code(404).send({ error: 'message not found' });
    try {
      await wa.sendReaction(
        stored.jid,
        { id: stored.id, fromMe: !!stored.from_me, participant: stored.participant ?? undefined },
        emoji,
      );
      const ts = Date.now();
      const self = 'me';
      recordReaction({ message_id: id, participant: self, emoji, ts });
      broadcast({ type: 'reaction', message_id: id, participant: self, emoji, ts, jid: stored.jid });
      return { ok: true };
    } catch (e) {
      return reply.code(500).send({ error: (e as Error).message });
    }
  },
);

app.post<{ Body: { targets: string[]; sourceId: string } }>(
  '/api/messages/forward',
  async (req, reply) => {
    const { targets, sourceId } = req.body;
    if (!Array.isArray(targets) || targets.length === 0 || !sourceId) {
      return reply.code(400).send({ error: 'targets[] and sourceId required' });
    }
    if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
    const source = buildQuotedFromStored(sourceId);
    if (!source) return reply.code(404).send({ error: 'source message not found' });
    const results: Array<{ jid: string; id: string | null; error?: string }> = [];
    for (const targetJid of targets) {
      try {
        const id = await wa.forwardMessage(targetJid, source);
        results.push({ jid: targetJid, id });
        if (id) {
          const stored = recordMessage({
            id,
            jid: targetJid,
            from_me: 1,
            ts: Date.now(),
            body: source.message?.conversation ?? null,
            participant: null,
            participant_name: null,
            media_kind: null,
            media_path: null,
            quoted_id: null,
          });
          broadcast({ type: 'message', message: stored });
        }
      } catch (e) {
        results.push({ jid: targetJid, id: null, error: (e as Error).message });
      }
    }
    return { ok: true, results };
  },
);

app.get('/api/logs', async () => {
  // Expose the hierarchical file log index (by contact, by day).
  if (!fs.existsSync(LOGS_DIR)) return { root: LOGS_DIR, contacts: [] };
  const contacts = fs.readdirSync(LOGS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const dir = path.join(LOGS_DIR, d.name);
      const days = fs.readdirSync(dir).filter((f) => f.endsWith('.ndjson')).sort().reverse();
      return { jid: d.name.replace(/_/g, ':'), days };
    });
  return { root: LOGS_DIR, contacts };
});

// WebSocket live feed: new messages, status changes, QR/code.
app.register(async (ff) => {
  ff.get('/api/stream', { websocket: true }, (sock) => {
    wsClients.add(sock);
    console.log(`[ws] client connected (total: ${wsClients.size})`);
    try {
      sock.send(JSON.stringify({ type: 'status', status: currentStatus }));
      if (currentQr) sock.send(JSON.stringify({ type: 'qr', qr: currentQr, dataUrl: currentQrDataUrl }));
      if (currentCode) sock.send(JSON.stringify({ type: 'code', code: currentCode }));
      // Resume any in-flight backfill display for a client that just (re)connected.
      if (backfillRun.running) {
        const snap = {
          ...backfillRun,
          stats: { ...backfillStats(), chats_total: listAllChatJids().length },
        };
        sock.send(JSON.stringify({ type: 'backfill-snapshot', snapshot: snap }));
      }
    } catch { /* ignore */ }
    sock.on('close', () => {
      wsClients.delete(sock);
      console.log(`[ws] client disconnected (total: ${wsClients.size})`);
    });
    sock.on('error', () => wsClients.delete(sock));
  });
});

await app.listen({ host: HOST, port: PORT });
console.log(`WhatsApp perso: http://${HOST}:${PORT}`);
console.log(`Data dir: ${DATA_DIR}`);

// ==================== Summarizer automatique (interne) ====================
async function autoSummarize(): Promise<void> {
  const cfg = getAiConfig();
  if (!cfg.endpoint || !cfg.model || !cfg.api_key) return; // pas configuré → on ne fait rien
  if (isSummarizerRunning()) return;
  const res = await summarizeAll();
  if (!res.ok) { console.warn('[summarizer] skip:', res.error); return; }
  for (const it of res.results) {
    if (it.ok && it.summary) {
      broadcast({ type: 'summary', jid: it.jid, summary: getLatestSummary(it.jid) });
      console.log(`[summarizer] ${it.name || it.jid}: ${it.messages} msg(s) résumés`);
    } else if (!it.ok) {
      console.warn(`[summarizer] ${it.name || it.jid}: ${it.error}`);
    }
  }
}
if (SUMMARY_INTERVAL_MIN > 0) {
  const timer = setInterval(() => { void autoSummarize().catch((e) => console.warn('[summarizer] err:', e?.message)); }, SUMMARY_INTERVAL_MIN * 60_000);
  if (typeof (timer as any).unref === 'function') (timer as any).unref();
  // Premier passage peu après le démarrage.
  const first = setTimeout(() => { void autoSummarize().catch((e) => console.warn('[summarizer] err:', e?.message)); }, 30_000);
  if (typeof (first as any).unref === 'function') (first as any).unref();
  console.log(`[summarizer] auto toutes les ${SUMMARY_INTERVAL_MIN} min`);
}
