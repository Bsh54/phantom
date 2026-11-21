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
  markRead,
  setContactName,
  recordMessage,
  totals,
  DATA_DIR,
  LOGS_DIR,
} from './storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const MEDIA_DIR = path.resolve(__dirname, '..', 'data', 'media');

const PORT = Number(process.env.PORT ?? 3300);
const HOST = process.env.HOST ?? '127.0.0.1';

const app = Fastify({ logger: false });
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
  | { type: 'message'; message: any; pushName?: string | null };

const wsClients = new Set<any>();
function broadcast(payload: WsPayload): void {
  const s = JSON.stringify(payload);
  for (const c of wsClients) {
    try { c.send(s); } catch { /* drop */ }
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
    if (status === 'connected') { currentQr = null; currentQrDataUrl = null; currentCode = null; }
    broadcast({ type: 'status', status });
    console.log('[wa] status:', status);
  },
  onMessage: (message, pushName) => {
    broadcast({ type: 'message', message, pushName: pushName ?? null });
  },
}, process.env.WA_PAIRING_PHONE);

app.get('/api/health', async () => ({ ok: true, status: currentStatus, ...totals() }));

app.get('/api/connect', async () => ({ status: currentStatus, qr: currentQrDataUrl, code: currentCode }));

app.get('/api/chats', async () => listContacts(500));

app.get<{ Params: { jid: string }; Querystring: { before?: string; limit?: string } }>(
  '/api/chats/:jid/messages',
  async (req) => {
    const { jid } = req.params;
    const limit = Math.min(Number(req.query.limit ?? 50), 200);
    const before = req.query.before ? Number(req.query.before) : undefined;
    return getMessages(jid, limit, before);
  },
);

app.post<{ Params: { jid: string } }>('/api/chats/:jid/read', async (req) => {
  markRead(req.params.jid);
  return { ok: true };
});

app.post<{ Params: { jid: string }; Body: { name: string } }>('/api/chats/:jid/name', async (req) => {
  setContactName(req.params.jid, req.body.name);
  return { ok: true };
});

app.post<{ Params: { jid: string }; Body: { text: string } }>(
  '/api/chats/:jid/send',
  async (req, reply) => {
    const { jid } = req.params;
    const { text } = req.body;
    if (!text || !text.trim()) return reply.code(400).send({ error: 'text required' });
    if (!wa.isConnected()) return reply.code(503).send({ error: 'not connected' });
    try {
      const id = await wa.sendText(jid, text.trim());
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
          quoted_id: null,
        });
        broadcast({ type: 'message', message: stored });
      }
      return { ok: true, id };
    } catch (e) {
      return reply.code(500).send({ error: (e as Error).message });
    }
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
    try {
      sock.send(JSON.stringify({ type: 'status', status: currentStatus }));
      if (currentQr) sock.send(JSON.stringify({ type: 'qr', qr: currentQr }));
      if (currentCode) sock.send(JSON.stringify({ type: 'code', code: currentCode }));
    } catch { /* ignore */ }
    sock.on('close', () => wsClients.delete(sock));
    sock.on('error', () => wsClients.delete(sock));
  });
});

await app.listen({ host: HOST, port: PORT });
console.log(`WhatsApp perso: http://${HOST}:${PORT}`);
console.log(`Data dir: ${DATA_DIR}`);
