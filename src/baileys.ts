import baileys, {
  Browsers,
  DisconnectReason,
  useMultiFileAuthState,
  downloadMediaMessage,
  fetchLatestWaWebVersion,
  fetchLatestBaileysVersion,
  type WASocket,
  type UserFacingSocketConfig,
  type WAMessage,
  type WAMessageKey,
  type AnyMessageContent,
} from '@whiskeysockets/baileys';
import type { Boom } from '@hapi/boom';
import { pino } from 'pino';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  recordMessage,
  recordReaction,
  updateMessageBody,
  markMessageDeleted,
  storeLidMapping,
  upsertGroup,
  upsertContactIdentity,
  kindOfJid,
  getMessageById,
  getRawMessageById,
  listRecentChatsForGapFill,
  appendEventLog,
  isWatchedChat,
  countWatchedChats,
  type StoredMessage,
  type RecordInput,
} from './storage.js';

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

// Map the WhatsApp message to a sensible file extension for on-disk storage.
// Stickers are webp, voice notes are ogg/opus, images are jpg unless the
// mimetype says otherwise. Documents keep their original filename extension
// when the server sends one, else fall back to the mimetype suffix.
function extForMessage(kind: MediaKind, msg: any): string {
  const guessFromMime = (mime?: string | null): string | null => {
    if (!mime || typeof mime !== 'string') return null;
    const slash = mime.indexOf('/');
    if (slash < 0) return null;
    let sub = mime.slice(slash + 1).toLowerCase();
    const semi = sub.indexOf(';');
    if (semi >= 0) sub = sub.slice(0, semi).trim();
    if (!sub) return null;
    const map: Record<string, string> = {
      jpeg: 'jpg', 'quicktime': 'mov', 'x-matroska': 'mkv',
      'mpeg': 'mp3', 'ogg': 'ogg', 'webm': 'webm',
      'x-ms-wmv': 'wmv', 'x-flv': 'flv',
      'vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
      'vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
      'vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
    };
    return map[sub] ?? sub;
  };
  if (kind === 'sticker') return 'webp';
  if (kind === 'image') return guessFromMime(msg?.imageMessage?.mimetype) ?? 'jpg';
  if (kind === 'audio') return guessFromMime(msg?.audioMessage?.mimetype) ?? 'ogg';
  if (kind === 'video') return guessFromMime(msg?.videoMessage?.mimetype) ?? 'mp4';
  if (kind === 'document') {
    const d = msg?.documentMessage ?? msg?.documentWithCaptionMessage?.message?.documentMessage;
    const fileName: string | undefined = d?.fileName;
    if (fileName) {
      const dot = fileName.lastIndexOf('.');
      if (dot > 0) return fileName.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
    }
    return guessFromMime(d?.mimetype) ?? 'bin';
  }
  return 'bin';
}

// Last-known presence state for a chat, as reported by WhatsApp. Values are
// best-effort: WhatsApp applies a reciprocity rule that may suppress these
// when our side does not broadcast its own online status (stealth mode).
export interface PresenceState {
  jid: string;
  lastKnownPresence: 'available' | 'unavailable' | 'composing' | 'paused' | 'recording' | null;
  lastSeen: number | null; // unix seconds, when available
  updatedAt: number;       // local ms when we received the update
}

export interface WaEvents {
  onQr?: (qr: string) => void;
  onStatus?: (status: 'connecting' | 'connected' | 'disconnected' | 'logged_out') => void;
  onMessage?: (msg: StoredMessage, pushName?: string, historical?: boolean) => void;
  onPairingCode?: (code: string) => void;
  onReaction?: (reaction: { message_id: string; participant: string; emoji: string; ts: number; jid: string }) => void;
  onEdit?: (edit: { message_id: string; jid: string; body: string; ts: number }) => void;
  onDelete?: (del: { message_id: string; jid: string; scope: 'everyone' }) => void;
  onHistoryProgress?: (p: { syncType: number; chunk: number; chats: number; messages: number; progress: number | null; isLatest: boolean }) => void;
  onPresence?: (p: PresenceState) => void;
}

// Last-known-good WA Web client revision, used only when both live lookups
// return stale/error results. Bump when you observe a working version.
const PINNED_WA_VERSION: [number, number, number] = [2, 3000, 1056616254];

async function resolveWaVersion(): Promise<[number, number, number]> {
  try {
    const live = await fetchLatestWaWebVersion({});
    if (live.isLatest && !live.error) {
      console.log('[wa] using live WA Web version', live.version.join('.'));
      return live.version as [number, number, number];
    }
  } catch { /* helper never throws, but keep the guard */ }
  try {
    const repo = await fetchLatestBaileysVersion();
    if (repo.isLatest && !repo.error) {
      console.log('[wa] using Baileys-repo WA version', repo.version.join('.'));
      return repo.version as [number, number, number];
    }
  } catch { /* same */ }
  console.warn('[wa] live/repo WA version lookup stale, pinning', PINNED_WA_VERSION.join('.'));
  return PINNED_WA_VERSION;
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
  private connectionOpen = false;
  private presenceSubscribed = new Set<string>();
  private presenceCache = new Map<string, PresenceState>();
  // Onboarding : messages reçus avant que l'utilisateur ait choisi ses
  // conversations (buffer en mémoire, non téléchargés, non persistés).
  private pendingHistory = new Map<string, Array<{ input: RecordInput; historical: boolean }>>();
  private pendingHistoryCount = 0;

  async start(events: WaEvents, pairingPhone?: string): Promise<void> {
    this.events = events;
    this.stopped = false;
    this.pairingPhone = pairingPhone;
    this.pairingObtained = false;
    await this.open();
  }

  private async open(): Promise<void> {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    // WhatsApp enforces a minimum WA Web client revision and cuts off stale
    // ones with a 405 (client_too_old) before the QR stage. The version
    // bundled in Baileys rc14 and even fetchLatestBaileysVersion() lag the
    // cutoff (e.g. incident 2026-12-01 ~00:12 UTC, Baileys#2943), so prefer
    // fetchLatestWaWebVersion() which reads the live client_revision from
    // web.whatsapp.com/sw.js. These helpers never throw: they swallow the
    // error and return the stale bundled version, so isLatest+error must be
    // checked explicitly.
    const version = await resolveWaVersion();
    const sock = makeWASocket({
      auth: state,
      version,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      qrTimeout: 120_000,
      markOnlineOnConnect: false,
      // Full-history unlock: macOS Desktop browser is the preset that makes
      // WhatsApp push the maximum history to a linked device. Chrome default
      // ships only a light recent slice.
      browser: Browsers.macOS('Phantom'),
      // Onboarding : on ne veut PLUS que WhatsApp déverse tout l'historique
      // automatiquement. syncFullHistory=false + FULL (syncType 2) rejeté :
      // seuls le bootstrap léger / RECENT / PUSH_NAME (métadonnées + quelques
      // messages récents servant d'ancre) et ON_DEMAND (demandé à la carte
      // après le choix de l'utilisateur) sont acceptés.
      syncFullHistory: false,
      shouldSyncHistoryMessage: (n: any) => {
        const t = n?.syncType;
        // FULL = 2 (gros historique global). Tout le reste est léger : accepté.
        return t !== 2;
      },
      // Required for retry receipts and poll-vote decryption. We back it with
      // the SQLite store so even old messages can be re-sent on demand.
      getMessage: async (key: WAMessageKey) => {
        if (!key.id) return undefined;
        const stored = getMessageById(key.id);
        if (!stored) return undefined;
        return { conversation: stored.body ?? '' };
      },
      generateHighQualityLinkPreview: false,
    });
    this.sock = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (u) => {
      if (u.connection || u.qr || u.lastDisconnect) {
        console.log('[wa-conn]', JSON.stringify({ connection: u.connection, hasQr: !!u.qr, err: (u.lastDisconnect?.error as any)?.message }));
      }
      if (u.qr) {
        // The qr event fires in pairing-code mode too: it is the signal the
        // socket is ready. Use it to trigger requestPairingCode when a phone
        // is set, instead of a time-based retry loop.
        if (this.pairingPhone && !sock.authState.creds.registered && !this.pairingObtained) {
          void (async () => {
            try {
              const code = await sock.requestPairingCode(this.pairingPhone!.replace(/[^0-9]/g, ''));
              this.events.onPairingCode?.(code);
              this.pairingObtained = true;
              console.log('[wa] pairing code:', code);
            } catch (e) {
              console.warn('[wa] pairing code err:', (e as Error).message);
            }
          })();
        } else if (this.events.onQr) {
          this.events.onQr(u.qr);
        }
      }
      if (u.connection === 'open') {
        this.reconnectTries = 0;
        this.pairingObtained = true;
        this.connectionOpen = true;
        this.events.onStatus?.('connected');
        // Gap-fill auto désactivé (onboarding) : l'historique n'est récupéré
        // que pour les conversations choisies avec le mode "historique complet".
        if (process.env.AUTO_GAP_FILL === 'true') {
          setTimeout(() => {
            void this.runGapFill().catch((e) => console.warn('[gap-fill] err:', (e as Error).message));
          }, 15_000);
        }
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
        this.connectionOpen = false;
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

    sock.ev.on('messages.reaction', (reactions) => {
      for (const r of reactions) {
        const targetId = r.key?.id;
        if (!targetId) continue;
        const participant = r.key?.participant || r.key?.remoteJid || 'me';
        const emoji = r.reaction?.text ?? '';
        const ts = Number(r.reaction?.senderTimestampMs ?? Date.now());
        const jid = r.key?.remoteJid ?? '';
        try {
          recordReaction({ message_id: targetId, participant, emoji, ts });
          appendEventLog({ kind: 'reaction', message_id: targetId, participant, emoji, ts, jid });
          this.events.onReaction?.({ message_id: targetId, participant, emoji, ts, jid });
        } catch (e) {
          console.warn('[wa] reaction err:', (e as Error).message);
        }
      }
    });

    sock.ev.on('messages.update', (updates) => {
      for (const u of updates) {
        const id = u.key?.id;
        const jid = u.key?.remoteJid;
        if (!id || !jid) continue;
        const proto = (u.update as any)?.message?.protocolMessage;
        const editedBody =
          proto?.editedMessage?.conversation ||
          proto?.editedMessage?.extendedTextMessage?.text;
        if (editedBody) {
          const ts = Date.now();
          try {
            updateMessageBody(id, editedBody, ts);
            appendEventLog({ kind: 'edit', message_id: id, jid, body: editedBody, ts });
            this.events.onEdit?.({ message_id: id, jid, body: editedBody, ts });
          } catch (e) {
            console.warn('[wa] edit err:', (e as Error).message);
          }
        }
      }
    });

    sock.ev.on('messages.delete', (del: any) => {
      const keys: Array<{ id?: string; remoteJid?: string }> =
        'keys' in del && Array.isArray(del.keys) ? del.keys : [];
      for (const k of keys) {
        if (!k.id || !k.remoteJid) continue;
        try {
          markMessageDeleted(k.id, 'everyone', Date.now());
          appendEventLog({ kind: 'delete', message_id: k.id, jid: k.remoteJid, scope: 'everyone' });
          this.events.onDelete?.({ message_id: k.id, jid: k.remoteJid, scope: 'everyone' });
        } catch (e) {
          console.warn('[wa] delete err:', (e as Error).message);
        }
      }
    });

    let historyChunk = 0;
    sock.ev.on('messaging-history.set', (ev: any) => {
      historyChunk += 1;
      const { messages = [], chats = [], contacts = [], syncType, progress, isLatest } = ev;
      // Capture group subjects / parent JIDs from history sync when available.
      for (const c of chats) {
        if (c.id && c.id.endsWith('@g.us')) {
          upsertGroup(c.id, c.name ?? null, c.description ?? null, c.parentGroupId ?? null);
        }
      }
      // Capture any identity info pushed with the history (name, notify).
      for (const c of contacts) {
        if (!c?.id) continue;
        upsertContactIdentity(c.id, {
          name: c.name ?? null,
          pushName: c.notify ?? null,
          verifiedName: c.verifiedName ?? null,
          notify: c.notify ?? null,
        });
      }
      for (const m of messages) {
        try {
          void this.handleIncoming(sock, m, true);
        } catch {
          /* skip */
        }
      }
      console.log(`[wa] history chunk #${historyChunk}: syncType=${syncType ?? '?'} chats=${chats.length} contacts=${contacts.length} msgs=${messages.length} progress=${progress ?? '?'}% latest=${isLatest ?? false}`);
      this.events.onHistoryProgress?.({
        syncType: typeof syncType === 'number' ? syncType : -1,
        chunk: historyChunk,
        chats: chats.length,
        messages: messages.length,
        progress: typeof progress === 'number' ? progress : null,
        isLatest: Boolean(isLatest),
      });
    });

    // Group metadata events: subject / members / parent (community) changes.
    // Presence updates. WhatsApp pushes { id: <chat>, presences: { <jid>: { lastKnownPresence, lastSeen } } }.
    // Cached per-chat (DM: outer jid). For a group, we flatten to the chat JID too.
    sock.ev.on('presence.update', (ev: any) => {
      try {
        if (!ev || !ev.presences) return;
        const chatJid = ev.id || Object.keys(ev.presences)[0];
        // DIAG: log every presence event raw so we can tell what WA actually pushes.
        console.log('[presence-raw]', JSON.stringify({ chatJid, presences: ev.presences }));
        for (const [jid, p] of Object.entries<any>(ev.presences)) {
          const state: PresenceState = {
            jid,
            lastKnownPresence: p?.lastKnownPresence ?? null,
            lastSeen: typeof p?.lastSeen === 'number' ? p.lastSeen : null,
            updatedAt: Date.now(),
          };
          this.presenceCache.set(jid, state);
          // Alias on the chat JID so the frontend can query by chat.
          if (chatJid && chatJid !== jid) this.presenceCache.set(chatJid, state);
          this.events.onPresence?.(state);
        }
      } catch { /* ignore malformed */ }
    });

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

    // Learn identities as WhatsApp pushes the phonebook/notify names. These
    // events carry the display name (phonebook) and/or the notify name
    // (push name) for jids we may only know by @lid or raw number.
    sock.ev.on('contacts.upsert', (contacts) => {
      for (const c of contacts as any[]) {
        if (!c?.id) continue;
        upsertContactIdentity(c.id, {
          name: c.name ?? null,
          pushName: c.notify ?? null,
          verifiedName: c.verifiedName ?? null,
          notify: c.notify ?? null,
        });
        appendEventLog({ kind: 'contact-upsert', jid: c.id, name: c.name ?? null, notify: c.notify ?? null, verifiedName: c.verifiedName ?? null });
      }
    });
    sock.ev.on('contacts.update', (updates) => {
      for (const c of updates as any[]) {
        if (!c?.id) continue;
        upsertContactIdentity(c.id, {
          name: c.name ?? null,
          pushName: c.notify ?? null,
          verifiedName: c.verifiedName ?? null,
          notify: c.notify ?? null,
        });
        appendEventLog({ kind: 'contact-update', jid: c.id, name: c.name ?? null, notify: c.notify ?? null, verifiedName: c.verifiedName ?? null });
      }
    });
  }

  private async handleIncoming(sock: WASocket, m: WAMessage, historical: boolean): Promise<void> {
    const remoteJid = m.key.remoteJid ?? '';
    if (!remoteJid || remoteJid === 'status@broadcast') return;

    if (!historical) {
      const id = m.key.id ?? '?';
      const from = m.key.fromMe ? 'me' : (m.key.participant ?? remoteJid);
      let bodyPreview = m.message?.conversation
        ?? m.message?.extendedTextMessage?.text
        ?? '';
      if (!bodyPreview) {
        if (m.message?.imageMessage) bodyPreview = '[image]';
        else if (m.message?.videoMessage) bodyPreview = '[video]';
        else if (m.message?.audioMessage) bodyPreview = '[audio]';
        else if (m.message?.stickerMessage) bodyPreview = '[sticker]';
        else if (m.message?.documentMessage) bodyPreview = '[document]';
        else bodyPreview = '[other]';
      }
      bodyPreview = bodyPreview.slice(0, 60);
      console.log(`[wa] live msg ${id} from ${from} in ${remoteJid}: ${bodyPreview}`);
    }

    // Learn LID -> PN mappings from message key metadata (Baileys 7.x).
    // The lid-mapping.update event is broken upstream (Issue #2263), so we
    // harvest mappings passively from senderPn, participantAlt, remoteJidAlt.
    const k: any = m.key;
    if (k.senderPn && typeof k.senderPn === 'string' && k.senderPn.endsWith('@s.whatsapp.net')) {
      const lidCandidate = k.participant || k.remoteJid;
      if (lidCandidate && typeof lidCandidate === 'string' && lidCandidate.endsWith('@lid')) {
        storeLidMapping(lidCandidate, k.senderPn);
      }
    }
    if (k.participant && typeof k.participant === 'string' && k.participant.endsWith('@lid')
        && k.participantAlt && typeof k.participantAlt === 'string' && k.participantAlt.endsWith('@s.whatsapp.net')) {
      storeLidMapping(k.participant, k.participantAlt);
    }
    if (k.remoteJid && typeof k.remoteJid === 'string' && k.remoteJid.endsWith('@lid')
        && k.remoteJidAlt && typeof k.remoteJidAlt === 'string' && k.remoteJidAlt.endsWith('@s.whatsapp.net')) {
      storeLidMapping(k.remoteJid, k.remoteJidAlt);
    }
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

    // Pull media metadata (mimetype, duration, size) for nicer UI rendering.
    // (calculé avant le buffer d'onboarding pour pouvoir mettre en attente
    //  un message sans télécharger son média)
    const mediaMeta = (() => {
      const node = mediaKind === 'image' ? msg.imageMessage
        : mediaKind === 'audio' ? msg.audioMessage
        : mediaKind === 'video' ? msg.videoMessage
        : mediaKind === 'document' ? doc
        : mediaKind === 'sticker' ? msg.stickerMessage
        : null;
      if (!node) return { mime: null as string | null, duration: null as number | null, size: null as number | null };
      return {
        mime: (node as any).mimetype ?? null,
        duration: (node as any).seconds ? Number((node as any).seconds) : null,
        size: (node as any).fileLength ? Number((node as any).fileLength) : null,
      };
    })();

    // Serialize the proto for on-demand media re-download later. We only keep
    // the message body (not the key, which is cheap to rebuild) to limit size.
    const rawMessageJson = m.message ? JSON.stringify(m.message, (_k, v) => {
      // Buffers / Uint8Arrays become {type:"Buffer",data:[...]} by default,
      // which is already fine for restore. Dates become ISO strings.
      return v;
    }) : null;

    // Onboarding : tant que l'utilisateur n'a pas choisi ses conversations
    // (aucune conversation suivie), les messages sont mis en mémoire (sans
    // télécharger ni persister) pour ne rien perdre si la conversation est
    // choisie ensuite. Une fois le choix fait, seules les conversations
    // suivies sont enregistrées.
    if (!isWatchedChat(remoteJid)) {
      if (countWatchedChats() === 0) {
        this.bufferPending({
          id,
          jid: remoteJid,
          from_me: fromMe ? 1 : 0,
          ts,
          participant,
          participant_name: participantName,
          body: body || null,
          media_kind: mediaKind ?? null,
          media_path: null,
          quoted_id: quotedId,
          push_name: fromMe ? null : (m.pushName ?? null),
          kind,
          raw_message: rawMessageJson,
          media_mimetype: mediaMeta.mime,
          media_duration: mediaMeta.duration,
          media_size: mediaMeta.size,
        }, historical);
      }
      return;
    }

    // Always download media when available: live, history sync, and backfill.
    // Shadrak wants a full archive (no loss when migrating to a server later).
    // The download is best-effort: a missed one can be retried via the
    // /api/messages/:id/download-media endpoint without blocking persistence.
    let mediaPath: string | null = null;
    if (mediaKind) {
      try {
        const buffer = await downloadMediaMessage(m, 'buffer', {});
        const ext = extForMessage(mediaKind, msg);
        const fname = `${id.replace(/[^a-zA-Z0-9]/g, '_')}.${ext}`;
        mediaPath = path.join('media', fname);
        fs.writeFileSync(path.join(MEDIA_DIR, fname), buffer as Buffer);
      } catch (e) {
        if (!historical) {
          console.warn('[wa] media download failed:', (e as Error).message);
        }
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
      // IMPORTANT: m.pushName is the SENDER's push name. Only propagate it to
      // the contact row when the sender is the remote party (not us), otherwise
      // every chat we write into would end up labelled with our own name.
      push_name: fromMe ? null : (m.pushName ?? null),
      kind,
      raw_message: rawMessageJson,
      media_mimetype: mediaMeta.mime,
      media_duration: mediaMeta.duration,
      media_size: mediaMeta.size,
    });
    this.events.onMessage?.(stored, m.pushName ?? undefined, historical);
  }

  // ==================== Onboarding ====================

  private bufferPending(input: RecordInput, historical: boolean): void {
    let arr = this.pendingHistory.get(input.jid);
    if (!arr) {
      arr = [];
      this.pendingHistory.set(input.jid, arr);
    }
    arr.push({ input, historical });
    this.pendingHistoryCount += 1;
    const MAX_PENDING = 30_000;
    if (this.pendingHistoryCount > MAX_PENDING) {
      // Cap mémoire : on jette le plus vieux message du plus gros chat.
      let bigJid = '';
      let bigLen = 0;
      for (const [j, a] of this.pendingHistory) {
        if (a.length > bigLen) { bigLen = a.length; bigJid = j; }
      }
      const a = this.pendingHistory.get(bigJid);
      if (a && a.length) {
        a.shift();
        this.pendingHistoryCount -= 1;
      }
    }
  }

  // Persiste les messages mis en attente pour les conversations choisies
  // (dans l'ordre chronologique).
  // - mode 'full' : on garde tout (historique + live), ça sert d'ancre pour
  //   remonter l'historique complet via fetchMessageHistory.
  // - mode 'now'  : on ne garde que les messages live reçus depuis la connexion
  //   (l'historique antérieur est ignoré).
  flushPendingHistory(modes: Record<string, 'full' | 'now'>): number {
    let n = 0;
    for (const [jid, mode] of Object.entries(modes)) {
      const arr = this.pendingHistory.get(jid);
      if (!arr || !arr.length) continue;
      arr.sort((a, b) => a.input.ts - b.input.ts);
      for (const p of arr) {
        if (mode === 'now' && p.historical) continue;
        try {
          recordMessage(p.input);
          n += 1;
        } catch { /* skip bad row */ }
      }
      this.pendingHistoryCount = Math.max(0, this.pendingHistoryCount - arr.length);
      this.pendingHistory.delete(jid);
    }
    return n;
  }

  pendingHistoryStats(): { chats: number; messages: number } {
    return { chats: this.pendingHistory.size, messages: this.pendingHistoryCount };
  }

  clearPendingHistory(): void {
    this.pendingHistory.clear();
    this.pendingHistoryCount = 0;
  }

  // Liste de tous les groupes / communautés dont le compte est membre.
  async listAllGroups(): Promise<Array<{
    id: string;
    subject?: string | null;
    desc?: string | null;
    size?: number;
    linkedParent?: string | null;
    isCommunity?: boolean;
    isCommunityAnnounce?: boolean;
  }>> {
    if (!this.sock) return [];
    const map = await (this.sock as any).groupFetchAllParticipating();
    return Object.values(map || {}) as any[];
  }

  // Re-download the media for a stored message (any id). Reads the raw_message
  // JSON back, rebuilds a WAMessage minimal enough for downloadMediaMessage,
  // writes the file to data/media, and returns the relative path on success.
  async downloadMediaForStoredId(
    id: string,
    hints: { jid: string; from_me: number; participant: string | null },
  ): Promise<string | null> {
    const raw = getRawMessageById(id);
    if (!raw) return null;
    let msg: any;
    try { msg = JSON.parse(raw); } catch { return null; }
    const mediaKind: MediaKind | null =
      msg.imageMessage ? 'image' :
      msg.audioMessage ? 'audio' :
      msg.videoMessage ? 'video' :
      (msg.documentMessage || msg.documentWithCaptionMessage?.message?.documentMessage) ? 'document' :
      msg.stickerMessage ? 'sticker' : null;
    if (!mediaKind) return null;
    const waMsg = {
      key: {
        id,
        remoteJid: hints.jid,
        fromMe: Boolean(hints.from_me),
        participant: hints.participant ?? undefined,
      },
      message: msg,
    } as WAMessage;
    try {
      const buffer = await downloadMediaMessage(waMsg, 'buffer', {});
      const ext = extForMessage(mediaKind, msg);
      const fname = `${id.replace(/[^a-zA-Z0-9]/g, '_')}.${ext}`;
      const abs = path.join(MEDIA_DIR, fname);
      fs.writeFileSync(abs, buffer as Buffer);
      return path.join('media', fname);
    } catch (e) {
      console.warn('[wa] re-download failed:', id, (e as Error).message);
      return null;
    }
  }

  async sendText(
    jid: string,
    text: string,
    options?: { quoted?: WAMessage; mentions?: string[] },
  ): Promise<string | null> {
    if (!this.sock) throw new Error('not connected');
    const content: AnyMessageContent = { text, mentions: options?.mentions };
    const res = await this.sock.sendMessage(jid, content, options?.quoted ? { quoted: options.quoted } : undefined);
    return res?.key.id ?? null;
  }

  async forwardMessage(jid: string, message: WAMessage): Promise<string | null> {
    if (!this.sock) throw new Error('not connected');
    const res = await this.sock.sendMessage(jid, { forward: message });
    return res?.key.id ?? null;
  }

  async sendReaction(
    jid: string,
    targetKey: { id: string; fromMe: boolean; participant?: string },
    emoji: string,
  ): Promise<string | null> {
    if (!this.sock) throw new Error('not connected');
    const res = await this.sock.sendMessage(jid, {
      react: {
        text: emoji,
        key: {
          id: targetKey.id,
          remoteJid: jid,
          fromMe: targetKey.fromMe,
          participant: targetKey.participant,
        },
      },
    });
    return res?.key.id ?? null;
  }

  async editMessage(
    jid: string,
    targetKey: { id: string; fromMe: boolean; participant?: string },
    newText: string,
  ): Promise<string | null> {
    if (!this.sock) throw new Error('not connected');
    const res = await this.sock.sendMessage(jid, {
      text: newText,
      edit: {
        id: targetKey.id,
        remoteJid: jid,
        fromMe: targetKey.fromMe,
        participant: targetKey.participant,
      },
    } as AnyMessageContent);
    return res?.key.id ?? null;
  }

  async deleteForEveryone(
    jid: string,
    targetKey: { id: string; fromMe: boolean; participant?: string },
  ): Promise<string | null> {
    if (!this.sock) throw new Error('not connected');
    const res = await this.sock.sendMessage(jid, {
      delete: {
        id: targetKey.id,
        remoteJid: jid,
        fromMe: targetKey.fromMe,
        participant: targetKey.participant,
      },
    });
    return res?.key.id ?? null;
  }

  async deleteForMe(
    jid: string,
    targetKey: { id: string; fromMe: boolean },
    timestampSeconds: number,
  ): Promise<void> {
    if (!this.sock) throw new Error('not connected');
    await this.sock.chatModify(
      {
        clear: {
          messages: [
            { id: targetKey.id, fromMe: targetKey.fromMe, timestamp: String(timestampSeconds) as any },
          ],
        },
      } as any,
      jid,
    );
  }

  async starMessage(
    jid: string,
    targetKey: { id: string; fromMe: boolean },
    star: boolean,
  ): Promise<void> {
    if (!this.sock) throw new Error('not connected');
    await this.sock.chatModify(
      { star: { messages: [{ id: targetKey.id, fromMe: targetKey.fromMe }], star } } as any,
      jid,
    );
  }

  async pinMessage(
    jid: string,
    targetKey: { id: string; fromMe: boolean; participant?: string },
    seconds: 86400 | 604800 | 2592000,
  ): Promise<string | null> {
    if (!this.sock) throw new Error('not connected');
    const res = await this.sock.sendMessage(jid, {
      pin: {
        id: targetKey.id,
        remoteJid: jid,
        fromMe: targetKey.fromMe,
        participant: targetKey.participant,
      },
      type: 1,
      time: seconds,
    } as unknown as AnyMessageContent);
    return res?.key.id ?? null;
  }

  async unpinMessage(
    jid: string,
    targetKey: { id: string; fromMe: boolean; participant?: string },
  ): Promise<string | null> {
    if (!this.sock) throw new Error('not connected');
    const res = await this.sock.sendMessage(jid, {
      pin: {
        id: targetKey.id,
        remoteJid: jid,
        fromMe: targetKey.fromMe,
        participant: targetKey.participant,
      },
      type: 2,
    } as unknown as AnyMessageContent);
    return res?.key.id ?? null;
  }

  async sendMedia(
    jid: string,
    kind: 'image' | 'video' | 'document' | 'audio',
    buffer: Buffer,
    filename?: string,
    caption?: string,
    mimetype?: string,
  ): Promise<string | null> {
    if (!this.sock) throw new Error('not connected');
    const msg: AnyMessageContent =
      kind === 'image' ? { image: buffer, caption } :
      kind === 'video' ? { video: buffer, caption } :
      kind === 'audio' ? { audio: buffer, mimetype: mimetype ?? 'audio/ogg; codecs=opus', ptt: true } :
      { document: buffer, fileName: filename ?? 'file', mimetype: mimetype ?? 'application/octet-stream', caption };
    const res = await this.sock.sendMessage(jid, msg);
    return res?.key.id ?? null;
  }

  isConnected(): boolean {
    // Baileys 7.0.0-rc14 can leave creds.registered at false even after a
    // successful pair + open. Rely on the connection.update event we tracked
    // ourselves, which flips to true on 'open' and back to false on 'close'.
    // The sock.user presence is a second, authoritative signal.
    return Boolean(this.sock) && (this.connectionOpen || Boolean(this.sock?.user));
  }

  async resolveLid(lid: string): Promise<string | null> {
    if (!this.sock || !lid.endsWith('@lid')) return null;
    try {
      const repo = (this.sock as any).signalRepository;
      if (!repo?.lidMapping?.getPNForLID) return null;
      const pn: string | null = await repo.lidMapping.getPNForLID(lid);
      if (pn && pn.endsWith('@s.whatsapp.net')) {
        storeLidMapping(lid, pn);
        return pn;
      }
      return null;
    } catch {
      return null;
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.offlineTimer) clearInterval(this.offlineTimer);
    this.sock?.end(undefined);
  }

  // Wipe the on-disk auth folder so Baileys starts a fresh registration flow
  // on the next open(). Contents only, so a mounted volume is kept intact.
  private wipeAuth(): void {
    if (!fs.existsSync(AUTH_DIR)) return;
    for (const entry of fs.readdirSync(AUTH_DIR)) {
      try {
        fs.rmSync(path.join(AUTH_DIR, entry), { recursive: true, force: true });
      } catch (e) {
        console.warn('[wa] wipe entry failed:', entry, (e as Error).message);
      }
    }
    console.log('[wa] auth wiped');
  }

  // After a reconnect, step through the recently-active chats and ask the
  // phone for one page of history older than our newest local message. This
  // is a safety net on top of the automatic messaging-history.set RECENT
  // sync: if any message was missed during the downtime, it should land
  // here via the same event. The gap-fill is budget-bounded so it cannot
  // monopolize the socket on huge accounts.
  private async runGapFill(): Promise<void> {
    if (!this.sock || !this.connectionOpen) return;
    const since = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const targets = listRecentChatsForGapFill(since, 50);
    if (targets.length === 0) return;
    console.log(`[gap-fill] scanning ${targets.length} recently active chats`);
    appendEventLog({ kind: 'gap-fill-start', targets: targets.length });
    let fired = 0;
    for (const t of targets) {
      if (!this.sock || !this.connectionOpen) break;
      if (!t.newest_id || !t.newest_ts) continue;
      try {
        const sid = await (this.sock as any).fetchMessageHistory(
          50,
          {
            id: t.newest_id,
            remoteJid: t.jid,
            fromMe: false,
          },
          Math.floor(t.newest_ts / 1000),
        );
        if (sid) fired += 1;
      } catch (e) {
        // ignore per-chat errors, continue the scan
      }
      // light rate limit so we do not look like a scraper
      await new Promise((r) => setTimeout(r, 400));
    }
    console.log(`[gap-fill] fired ${fired} on-demand requests`);
    appendEventLog({ kind: 'gap-fill-done', fired, targets: targets.length });
  }

  // Pull fresh group metadata (subject, description, parent community) and
  // persist it so the sidebar labels communities correctly. Best-effort:
  // missing group or transient error returns false, never throws.
  // Rich group info for the right-hand panel: subject, description,
  // participants (with admin role), optional invite code (best-effort).
  // Fetch the URL of a profile picture from WhatsApp. Returns undefined when
  // the contact has hidden their picture or is not reachable. 'preview' is a
  // small thumbnail (~96px); 'image' is the high-res original.
  async fetchProfilePicUrl(jid: string, type: 'preview' | 'image' = 'preview'): Promise<string | undefined> {
    if (!this.sock) return undefined;
    try {
      return await this.sock.profilePictureUrl(jid, type, 8000);
    } catch {
      return undefined;
    }
  }

  // Subscribe to presence updates for a specific JID. Idempotent per session.
  // Does NOT broadcast our own presence (stealth preserved): we only ask the
  // server to push us updates, which is a pull operation on WhatsApp.
  async subscribePresence(jid: string): Promise<void> {
    if (!this.sock) return;
    if (this.presenceSubscribed.has(jid)) return;
    try {
      await this.sock.presenceSubscribe(jid);
      this.presenceSubscribed.add(jid);
    } catch { /* ignore */ }
  }

  // Last known presence for a chat (null if we never heard back from WA).
  getPresence(jid: string): PresenceState | null {
    return this.presenceCache.get(jid) ?? null;
  }

  async getGroupInfo(jid: string): Promise<{
    subject: string | null;
    description: string | null;
    owner: string | null;
    creation: number | null;
    participants: Array<{ jid: string; admin: 'super' | 'admin' | null }>;
    inviteCode: string | null;
  } | null> {
    if (!this.sock) return null;
    if (!jid.endsWith('@g.us')) return null;
    try {
      const meta = await this.sock.groupMetadata(jid);
      const participants = (meta.participants || []).map((p: any) => ({
        jid: p.id,
        admin: p.admin === 'superadmin' ? 'super' as const
          : p.admin === 'admin' ? 'admin' as const
          : null,
      }));
      let inviteCode: string | null = null;
      try {
        inviteCode = await (this.sock as any).groupInviteCode(jid);
      } catch { /* non-admin or endpoint unavailable */ }
      return {
        subject: meta.subject ?? null,
        description: meta.desc ?? null,
        owner: (meta as any).owner ?? null,
        creation: typeof meta.creation === 'number' ? meta.creation : null,
        participants,
        inviteCode,
      };
    } catch {
      return null;
    }
  }

  async refreshGroupMetadata(jid: string): Promise<boolean> {
    if (!this.sock) return false;
    if (!jid.endsWith('@g.us')) return false;
    try {
      const meta = await this.sock.groupMetadata(jid);
      upsertGroup(
        jid,
        meta.subject ?? null,
        meta.desc ?? null,
        (meta as any).linkedParent ?? null,
      );
      return true;
    } catch {
      return false;
    }
  }

  // Ask WhatsApp to push 50 messages older than the given key/ts for one chat.
  // The response arrives via the messaging-history.set event, not here.
  async fetchOlderHistory(
    oldestKey: WAMessageKey,
    oldestTsSeconds: number,
    count = 50,
  ): Promise<string | null> {
    if (!this.sock) throw new Error('not connected');
    try {
      const res: unknown = await (this.sock as any).fetchMessageHistory(count, oldestKey, oldestTsSeconds);
      return typeof res === 'string' ? res : null;
    } catch (e) {
      console.warn('[wa] fetchOlderHistory err:', (e as Error).message);
      return null;
    }
  }

  // Force a fresh authentication: close the current socket, wipe auth, and
  // reopen. If a phone is supplied, the next open() uses pairing-code mode.
  async relink(phone?: string): Promise<void> {
    console.log('[wa] relink requested', phone ? `(pairing ${phone})` : '(qr)');
    this.pairingObtained = false;
    this.pairingPhone = phone && phone.trim() ? phone.replace(/[^0-9]/g, '') : undefined;
    this.reconnectTries = 0;
    try { this.sock?.end(undefined); } catch { /* ignore */ }
    if (this.offlineTimer) { clearInterval(this.offlineTimer); this.offlineTimer = undefined; }
    this.sock = undefined;
    // Give Baileys a tick to flush any in-flight write before we delete files.
    await new Promise((r) => setTimeout(r, 200));
    this.wipeAuth();
    this.clearPendingHistory();
    await this.open();
  }
}
