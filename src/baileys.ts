import baileys, {
  DisconnectReason,
  useMultiFileAuthState,
  downloadMediaMessage,
  type WASocket,
  type UserFacingSocketConfig,
  type WAMessage,
  type AnyMessageContent,
} from '@whiskeysockets/baileys';
import type { Boom } from '@hapi/boom';
import { pino } from 'pino';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordMessage, upsertGroup, kindOfJid, type StoredMessage } from './storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const AUTH_DIR = path.resolve(__dirname, '..', 'data', 'wa-session');
const MEDIA_DIR = path.resolve(__dirname, '..', 'data', 'media');
if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });
if (!fs.existsSync(MEDIA_DIR)) fs.mkdirSync(MEDIA_DIR, { recursive: true });

const makeWASocket = ((baileys as unknown as { default?: unknown }).default ?? baileys) as (
  config: UserFacingSocketConfig,
) => WASocket;

type MediaKind = 'image' | 'audio' | 'video' | 'document' | 'sticker';

export interface WaEvents {
  onQr?: (qr: string) => void;
  onStatus?: (status: 'connecting' | 'connected' | 'disconnected' | 'logged_out') => void;
  onMessage?: (msg: StoredMessage, pushName?: string) => void;
  onPairingCode?: (code: string) => void;
}

export class WaClient {
  private sock?: WASocket;
  private events: WaEvents = {};
  private offlineTimer?: NodeJS.Timeout;
  private reconnectTries = 0;
  private readonly maxTries = 10;
  private stopped = false;
  private pairingPhone?: string;
  private pairingObtained = false;

  async start(events: WaEvents, pairingPhone?: string): Promise<void> {
    this.events = events;
    this.stopped = false;
    this.pairingPhone = pairingPhone;
    this.pairingObtained = false;
    await this.open();
  }

  private async open(): Promise<void> {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const sock = makeWASocket({
      auth: state,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      qrTimeout: 120_000,
      markOnlineOnConnect: false,
    });
    this.sock = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (u) => {
      if (u.qr && this.events.onQr) this.events.onQr(u.qr);
      if (u.connection === 'open') {
        this.reconnectTries = 0;
        this.pairingObtained = true;
        this.events.onStatus?.('connected');
        // Keep the account offline from WhatsApp's side: no 2nd grey tick ever.
        void sock.sendPresenceUpdate('unavailable').catch(() => {});
        if (this.offlineTimer) clearInterval(this.offlineTimer);
        this.offlineTimer = setInterval(() => {
          if (this.sock !== sock || this.stopped) {
            if (this.offlineTimer) clearInterval(this.offlineTimer);
            return;
          }
          void sock.sendPresenceUpdate('unavailable').catch(() => {});
        }, 30_000);
      }
      if (u.connection === 'connecting') this.events.onStatus?.('connecting');
      if (u.connection === 'close') {
        if (this.offlineTimer) {
          clearInterval(this.offlineTimer);
          this.offlineTimer = undefined;
        }
        const code = (u.lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          this.events.onStatus?.('logged_out');
          return;
        }
        if (code === DisconnectReason.restartRequired && !this.stopped) {
          console.log('[wa] restart required, reopening');
          void this.open().catch((e) => console.error('[wa] reopen err:', (e as Error).message));
          return;
        }
        if (this.reconnectTries < this.maxTries && !this.stopped) {
          this.reconnectTries += 1;
          const delay = Math.min(this.reconnectTries * 2000, 30_000);
          console.log(`[wa] transient close (code=${code}), reconnect #${this.reconnectTries} in ${delay}ms`);
          setTimeout(() => {
            void this.open().catch((e) => console.error('[wa] reopen err:', (e as Error).message));
          }, delay);
        } else {
          this.events.onStatus?.('disconnected');
        }
      }
    });

    // Pairing by phone number (alternative to QR)
    if (this.pairingPhone && !sock.authState.creds.registered) {
      void (async () => {
        for (let n = 0; n < 10 && !this.pairingObtained && !this.stopped; n++) {
          await new Promise((r) => setTimeout(r, n === 0 ? 800 : 1500));
          if (this.sock !== sock) break;
          try {
            const code = await sock.requestPairingCode(this.pairingPhone!.replace(/[^0-9]/g, ''));
            this.events.onPairingCode?.(code);
            this.pairingObtained = true;
            console.log('[wa] pairing code:', code);
            return;
          } catch (e) {
            // try again next tick
          }
        }
      })();
    }

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') return;
      for (const m of messages) {
        try {
          await this.handleIncoming(sock, m, type === 'append');
        } catch (e) {
          console.error('[wa] handleIncoming err:', (e as Error).message);
        }
      }
    });

    sock.ev.on('messaging-history.set', ({ messages, chats }) => {
      // Capture group subjects / parent JIDs from history sync when available.
      for (const c of chats ?? []) {
        if (c.id && c.id.endsWith('@g.us')) {
          upsertGroup(c.id, c.name ?? null, (c as any).description ?? null, (c as any).parentGroupId ?? null);
        }
      }
      for (const m of messages) {
        try {
          void this.handleIncoming(sock, m, true);
        } catch {
          /* skip */
        }
      }
    });

    // Group metadata events: subject / members / parent (community) changes.
    sock.ev.on('groups.upsert', (groups) => {
      for (const g of groups) {
        upsertGroup(
          g.id,
          g.subject ?? null,
          g.desc ?? null,
          (g as any).linkedParent ?? null,
        );
      }
    });
    sock.ev.on('groups.update', (updates) => {
      for (const u of updates) {
        if (!u.id) continue;
        upsertGroup(
          u.id,
          u.subject ?? null,
          (u as any).desc ?? null,
          (u as any).linkedParent ?? null,
        );
      }
    });
  }

  private async handleIncoming(sock: WASocket, m: WAMessage, historical: boolean): Promise<void> {
    const remoteJid = m.key.remoteJid ?? '';
    if (!remoteJid || remoteJid === 'status@broadcast') return;
    const kind = kindOfJid(remoteJid);
    const msg = m.message ?? {};
    const id = m.key.id ?? '';
    if (!id) return;
    const fromMe = Boolean(m.key.fromMe);
    const ts = Number(m.messageTimestamp ?? Date.now() / 1000) * 1000;
    // In groups and communities, the actual sender is on key.participant.
    const participant = kind === 'dm' ? null : (m.key.participant ?? null);
    const participantName = kind === 'dm' ? null : (m.pushName ?? null);
    // Lazy-fetch group subject the first time we see a group message, so the
    // sidebar shows a readable name instead of a raw JID.
    if (kind === 'group' && !historical) {
      try {
        const meta = await sock.groupMetadata(remoteJid);
        upsertGroup(remoteJid, meta.subject ?? null, meta.desc ?? null, (meta as any).linkedParent ?? null);
      } catch { /* non-fatal */ }
    }
    const doc = msg.documentMessage ?? msg.documentWithCaptionMessage?.message?.documentMessage;
    let mediaKind: MediaKind | undefined;
    if (msg.imageMessage) mediaKind = 'image';
    else if (msg.audioMessage) mediaKind = 'audio';
    else if (msg.videoMessage) mediaKind = 'video';
    else if (doc) mediaKind = 'document';
    else if (msg.stickerMessage) mediaKind = 'sticker';
    const body =
      msg.conversation ||
      msg.extendedTextMessage?.text ||
      msg.imageMessage?.caption ||
      msg.videoMessage?.caption ||
      doc?.caption ||
      '';
    const quotedId =
      msg.extendedTextMessage?.contextInfo?.stanzaId ??
      msg.imageMessage?.contextInfo?.stanzaId ??
      null;

    // Download media when fresh (not during history backfill, to save bandwidth).
    let mediaPath: string | null = null;
    if (mediaKind && !historical) {
      try {
        const buffer = await downloadMediaMessage(m, 'buffer', {});
        const ext = mediaKind === 'image' ? 'jpg' : mediaKind === 'audio' ? 'ogg' : mediaKind === 'video' ? 'mp4' : 'bin';
        const fname = `${id.replace(/[^a-zA-Z0-9]/g, '_')}.${ext}`;
        mediaPath = path.join('media', fname);
        fs.writeFileSync(path.join(MEDIA_DIR, fname), buffer as Buffer);
      } catch (e) {
        console.warn('[wa] media download failed:', (e as Error).message);
      }
    }

    const stored = recordMessage({
      id,
      jid: remoteJid,
      from_me: fromMe ? 1 : 0,
      ts,
      participant,
      participant_name: participantName,
      body: body || null,
      media_kind: mediaKind ?? null,
      media_path: mediaPath,
      quoted_id: quotedId,
      push_name: m.pushName ?? null,
      kind,
    });
    this.events.onMessage?.(stored, m.pushName ?? undefined);
  }

  async sendText(jid: string, text: string): Promise<string | null> {
    if (!this.sock) throw new Error('not connected');
    const res = await this.sock.sendMessage(jid, { text });
    return res?.key.id ?? null;
  }

  async sendMedia(jid: string, kind: 'image' | 'video' | 'document', buffer: Buffer, filename?: string, caption?: string): Promise<string | null> {
    if (!this.sock) throw new Error('not connected');
    const msg: AnyMessageContent =
      kind === 'image' ? { image: buffer, caption } :
      kind === 'video' ? { video: buffer, caption } :
      { document: buffer, fileName: filename ?? 'file', mimetype: 'application/octet-stream', caption };
    const res = await this.sock.sendMessage(jid, msg);
    return res?.key.id ?? null;
  }

  isConnected(): boolean {
    return Boolean(this.sock) && Boolean(this.sock?.authState.creds.registered);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.offlineTimer) clearInterval(this.offlineTimer);
    this.sock?.end(undefined);
  }
}
