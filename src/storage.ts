// Uses node:sqlite (built-in, Node 22+). No native binding, no Visual Studio needed.
// Needs to be run with --experimental-sqlite on Node < 23; Node 24+ has it stable.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'messages.db');
const LOGS_DIR = path.join(DATA_DIR, 'logs');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(LOGS_DIR)) fs.mkdirSync(LOGS_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');

db.exec(`
CREATE TABLE IF NOT EXISTS contacts (
  jid TEXT PRIMARY KEY,
  name TEXT,
  push_name TEXT,
  kind TEXT NOT NULL DEFAULT 'dm',
  subject TEXT,
  parent_jid TEXT,
  description TEXT,
  last_msg_at INTEGER NOT NULL DEFAULT 0,
  last_msg_preview TEXT,
  unread INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  jid TEXT NOT NULL,
  from_me INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  participant TEXT,
  participant_name TEXT,
  body TEXT,
  media_kind TEXT,
  media_path TEXT,
  quoted_id TEXT,
  status TEXT
);

CREATE INDEX IF NOT EXISTS idx_messages_jid_ts ON messages(jid, ts DESC);
CREATE INDEX IF NOT EXISTS idx_contacts_lastmsg ON contacts(last_msg_at DESC);
CREATE INDEX IF NOT EXISTS idx_contacts_kind ON contacts(kind);

CREATE TABLE IF NOT EXISTS reactions (
  message_id TEXT NOT NULL,
  participant TEXT NOT NULL,
  emoji TEXT NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (message_id, participant)
);

CREATE INDEX IF NOT EXISTS idx_reactions_msg ON reactions(message_id);

CREATE TABLE IF NOT EXISTS lid_pn_map (
  lid TEXT PRIMARY KEY,
  pn TEXT NOT NULL,
  learned_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lid_pn_pn ON lid_pn_map(pn);

CREATE TABLE IF NOT EXISTS backfill_state (
  jid TEXT PRIMARY KEY,
  exhausted INTEGER NOT NULL DEFAULT 0,
  last_fetch_at INTEGER,
  pages_fetched INTEGER NOT NULL DEFAULT 0,
  last_oldest_id TEXT,
  last_oldest_ts INTEGER,
  last_sync_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_backfill_exhausted ON backfill_state(exhausted);

-- Onboarding : conversations choisies par l'utilisateur (groupes/communautes
-- a suivre) + mode d'historique choisi dans le popup (full | now).
CREATE TABLE IF NOT EXISTS watched_chats (
  jid TEXT PRIMARY KEY,
  name TEXT,
  kind TEXT NOT NULL DEFAULT 'group',
  history_mode TEXT NOT NULL DEFAULT 'now',
  history_status TEXT NOT NULL DEFAULT 'none',
  added_at INTEGER NOT NULL
);

-- Clés API (partie "Clés API" du dashboard)
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

-- Réglages clé/valeur (configuration IA, etc.)
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- Résumés IA par conversation (générés par le summarizer interne)
CREATE TABLE IF NOT EXISTS summaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  jid TEXT NOT NULL,
  from_ts INTEGER NOT NULL DEFAULT 0,
  to_ts INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL,
  model TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_summaries_jid ON summaries(jid, id DESC);
`);

// Soft migration from the earlier schema without the new columns.
// ALTER TABLE ... ADD COLUMN IF NOT EXISTS is not supported on node:sqlite,
// so we check PRAGMA table_info and ADD what is missing. Safe to run on a new DB.
function ensureColumn(table: string, column: string, type: string, def = ''): void {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!rows.some((r) => r.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type} ${def}`.trim());
  }
}
ensureColumn('contacts', 'kind', 'TEXT', "NOT NULL DEFAULT 'dm'");
ensureColumn('contacts', 'subject', 'TEXT');
ensureColumn('contacts', 'parent_jid', 'TEXT');
ensureColumn('contacts', 'description', 'TEXT');
ensureColumn('messages', 'participant', 'TEXT');
ensureColumn('messages', 'participant_name', 'TEXT');
ensureColumn('messages', 'edited_at', 'INTEGER');
ensureColumn('messages', 'deleted_at', 'INTEGER');
ensureColumn('messages', 'deleted_scope', 'TEXT');
ensureColumn('messages', 'starred', 'INTEGER', 'NOT NULL DEFAULT 0');
// Serialized Baileys WAMessage.message proto (JSON), kept for on-demand media
// re-download: holds mediaKey, directPath, fileEncSha256 etc that are required
// to fetch the encrypted payload from WhatsApp's media servers.
ensureColumn('messages', 'raw_message', 'TEXT');
ensureColumn('messages', 'media_mimetype', 'TEXT');
ensureColumn('messages', 'media_duration', 'INTEGER');
ensureColumn('messages', 'media_size', 'INTEGER');

export type ChatKind = 'dm' | 'group' | 'community' | 'newsletter';

export interface StoredMessage {
  id: string;
  jid: string;
  from_me: 0 | 1;
  ts: number;
  participant: string | null;
  participant_name: string | null;
  body: string | null;
  media_kind: string | null;
  media_path: string | null;
  quoted_id: string | null;
  status: string | null;
  edited_at: number | null;
  deleted_at: number | null;
  deleted_scope: 'everyone' | 'me' | null;
  starred: 0 | 1;
  raw_message: string | null;
  media_mimetype: string | null;
  media_duration: number | null;
  media_size: number | null;
}

export interface Contact {
  jid: string;
  name: string | null;
  push_name: string | null;
  kind: ChatKind;
  subject: string | null;
  parent_jid: string | null;
  description: string | null;
  last_msg_at: number;
  last_msg_preview: string | null;
  unread: number;
}

const insertMsg = db.prepare(`
  INSERT OR IGNORE INTO messages (id, jid, from_me, ts, participant, participant_name, body, media_kind, media_path, quoted_id, status, raw_message, media_mimetype, media_duration, media_size)
  VALUES (@id, @jid, @from_me, @ts, @participant, @participant_name, @body, @media_kind, @media_path, @quoted_id, @status, @raw_message, @media_mimetype, @media_duration, @media_size)
`);

const upsertContact = db.prepare(`
  INSERT INTO contacts (jid, name, push_name, kind, subject, parent_jid, description, last_msg_at, last_msg_preview, unread)
  VALUES (@jid, @name, @push_name, @kind, @subject, @parent_jid, @description, @last_msg_at, @preview, @unread_add)
  ON CONFLICT(jid) DO UPDATE SET
    push_name = COALESCE(excluded.push_name, push_name),
    kind = CASE WHEN excluded.kind != 'dm' THEN excluded.kind ELSE kind END,
    subject = COALESCE(excluded.subject, subject),
    parent_jid = COALESCE(excluded.parent_jid, parent_jid),
    description = COALESCE(excluded.description, description),
    last_msg_at = MAX(last_msg_at, excluded.last_msg_at),
    last_msg_preview = CASE WHEN excluded.last_msg_at >= last_msg_at THEN excluded.last_msg_preview ELSE last_msg_preview END,
    unread = unread + @unread_add
`);

export function kindOfJid(jid: string): ChatKind {
  if (jid.endsWith('@g.us')) return 'group';
  if (jid.endsWith('@newsletter')) return 'newsletter';
  // Communities use @g.us for the parent, same as groups. Caller should tag them separately.
  return 'dm';
}

function previewOf(body: string | null, mediaKind: string | null, chatKind?: ChatKind, participantName?: string | null): string {
  let base = '';
  if (body && body.trim()) base = body.trim().slice(0, 80);
  else if (mediaKind === 'image') base = '📷 Photo';
  else if (mediaKind === 'audio') base = '🎤 Note vocale';
  else if (mediaKind === 'document') base = '📎 Document';
  else if (mediaKind === 'video') base = '🎬 Vidéo';
  else if (mediaKind === 'sticker') base = 'Sticker';
  else base = '';
  // For groups / communities, prefix with the sender name so the row preview
  // shows "Alice: ...", matching WhatsApp's own display.
  if ((chatKind === 'group' || chatKind === 'community') && participantName) {
    return `${participantName}: ${base}`;
  }
  return base;
}

// Hierarchical file log: data/logs/<jid-safe>/YYYY-MM-DD.ndjson, one JSON per line.
// Easy to grep, tail, or archive by day. Works for DMs, groups, newsletters.
function appendFileLog(m: StoredMessage, pushName?: string | null): void {
  try {
    const safe = m.jid.replace(/[^a-zA-Z0-9._-]/g, '_');
    const d = new Date(m.ts);
    const day = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    const dir = path.join(LOGS_DIR, safe);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({
      id: m.id,
      ts: m.ts,
      iso: d.toISOString(),
      jid: m.jid,
      from_me: !!m.from_me,
      participant: m.participant,
      participant_name: m.participant_name,
      push_name: pushName ?? null,
      body: m.body,
      media_kind: m.media_kind,
      media_path: m.media_path,
      quoted_id: m.quoted_id,
    });
    fs.appendFileSync(path.join(dir, `${day}.ndjson`), line + '\n');
  } catch (e) {
    console.warn('[storage] file log failed:', (e as Error).message);
  }
}

export interface RecordInput {
  id: string;
  jid: string;
  from_me: 0 | 1;
  ts: number;
  participant?: string | null;
  participant_name?: string | null;
  body?: string | null;
  media_kind?: string | null;
  media_path?: string | null;
  quoted_id?: string | null;
  push_name?: string | null;
  kind?: ChatKind;
  subject?: string | null;
  raw_message?: string | null;
  media_mimetype?: string | null;
  media_duration?: number | null;
  media_size?: number | null;
}

export function recordMessage(m: RecordInput): StoredMessage {
  const kind: ChatKind = m.kind ?? kindOfJid(m.jid);
  const row: StoredMessage = {
    id: m.id,
    jid: m.jid,
    from_me: m.from_me,
    ts: m.ts,
    participant: m.participant ?? null,
    participant_name: m.participant_name ?? null,
    body: m.body ?? null,
    media_kind: m.media_kind ?? null,
    media_path: m.media_path ?? null,
    quoted_id: m.quoted_id ?? null,
    status: m.from_me ? 'sent' : 'received',
    edited_at: null,
    deleted_at: null,
    deleted_scope: null,
    starred: 0,
    raw_message: m.raw_message ?? null,
    media_mimetype: m.media_mimetype ?? null,
    media_duration: m.media_duration ?? null,
    media_size: m.media_size ?? null,
  };
  const info = insertMsg.run({
    id: row.id,
    jid: row.jid,
    from_me: row.from_me,
    ts: row.ts,
    participant: row.participant,
    participant_name: row.participant_name,
    body: row.body,
    media_kind: row.media_kind,
    media_path: row.media_path,
    quoted_id: row.quoted_id,
    status: row.status,
    raw_message: row.raw_message,
    media_mimetype: row.media_mimetype,
    media_duration: row.media_duration,
    media_size: row.media_size,
  } as any);
  if (info.changes === 0n || info.changes === 0) return row;
  upsertContact.run({
    jid: m.jid,
    name: null,
    push_name: m.push_name ?? null,
    kind,
    subject: m.subject ?? null,
    parent_jid: null,
    description: null,
    last_msg_at: m.ts,
    preview: previewOf(row.body, row.media_kind, kind, m.participant_name ?? null),
    unread_add: m.from_me ? 0 : 1,
  });
  appendFileLog(row, m.push_name ?? null);
  return row;
}

export function upsertGroup(jid: string, subject: string | null, description?: string | null, parentJid?: string | null): void {
  const kind: ChatKind = parentJid ? 'community' : 'group';
  db.prepare(`
    INSERT INTO contacts (jid, name, push_name, kind, subject, parent_jid, description, last_msg_at, last_msg_preview, unread)
    VALUES (?, NULL, NULL, ?, ?, ?, ?, 0, NULL, 0)
    ON CONFLICT(jid) DO UPDATE SET
      kind = excluded.kind,
      subject = COALESCE(excluded.subject, subject),
      parent_jid = COALESCE(excluded.parent_jid, parent_jid),
      description = COALESCE(excluded.description, description)
  `).run(jid, kind, subject ?? null, parentJid ?? null, description ?? null);
}

export function listContacts(limit = 200): Contact[] {
  return db
    .prepare('SELECT * FROM contacts ORDER BY last_msg_at DESC LIMIT ?')
    .all(limit) as unknown as Contact[];
}

export function getMessages(jid: string, limit = 50, beforeTs?: number): StoredMessage[] {
  // Tie-break on id so two messages with the same timestamp (common in groups
  // when WhatsApp rounds to the second) stay in a deterministic order.
  const rows = beforeTs
    ? db.prepare('SELECT * FROM messages WHERE jid = ? AND ts < ? ORDER BY ts DESC, id DESC LIMIT ?').all(jid, beforeTs, limit)
    : db.prepare('SELECT * FROM messages WHERE jid = ? ORDER BY ts DESC, id DESC LIMIT ?').all(jid, limit);
  return (rows as unknown as StoredMessage[]).reverse();
}

export function listGroupJids(): string[] {
  const rows = db
    .prepare("SELECT jid FROM contacts WHERE kind IN ('group','community') OR jid LIKE '%@g.us'")
    .all() as Array<{ jid: string }>;
  return rows.map((r) => r.jid);
}

// Pick the chats that likely have unread messages after a reconnect:
// those with at least one recorded message and that were active in the last
// N days (default 7). Ordered by recency so the fill walks the hot set first.
export function listRecentChatsForGapFill(
  sinceMs: number,
  limit = 50,
): Array<{ jid: string; last_msg_at: number; newest_id: string | null; newest_ts: number | null }> {
  const rows = db.prepare(`
    SELECT c.jid, c.last_msg_at,
      (SELECT id FROM messages WHERE jid = c.jid ORDER BY ts DESC, id DESC LIMIT 1) AS newest_id,
      (SELECT ts FROM messages WHERE jid = c.jid ORDER BY ts DESC, id DESC LIMIT 1) AS newest_ts
    FROM contacts c
    WHERE c.last_msg_at >= ?
    ORDER BY c.last_msg_at DESC
    LIMIT ?
  `).all(sinceMs, limit) as unknown as Array<{ jid: string; last_msg_at: number; newest_id: string | null; newest_ts: number | null }>;
  return rows;
}

// Append-only event log per day: reactions, edits, deletes, contact changes,
// gap-fill summaries - everything that mutates state but is not a plain
// message insert. Separate file so a corrupted DB can be rebuilt by replay.
export function appendEventLog(event: Record<string, unknown>): void {
  try {
    const d = new Date();
    const day = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    const dir = path.join(LOGS_DIR, '_events');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({ ts: Date.now(), iso: d.toISOString(), ...event });
    fs.appendFileSync(path.join(dir, `${day}.ndjson`), line + '\n');
  } catch (e) {
    console.warn('[storage] event log failed:', (e as Error).message);
  }
}

export function getMessageById(id: string): StoredMessage | null {
  const row = db.prepare('SELECT * FROM messages WHERE id = ? LIMIT 1').get(id);
  return (row as unknown as StoredMessage) ?? null;
}

export function getRawMessageById(id: string): string | null {
  const row = db.prepare('SELECT raw_message FROM messages WHERE id = ?').get(id) as any;
  return row?.raw_message ?? null;
}

export function getOldestMessage(jid: string): StoredMessage | null {
  const row = db.prepare('SELECT * FROM messages WHERE jid = ? ORDER BY ts ASC LIMIT 1').get(jid);
  return (row as unknown as StoredMessage) ?? null;
}

export function countMessagesForJid(jid: string): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE jid = ?').get(jid) as any;
  return Number(row?.n ?? 0);
}

export function listAllChatJids(): Array<{ jid: string; last_msg_at: number }> {
  return db
    .prepare('SELECT jid, last_msg_at FROM contacts ORDER BY last_msg_at DESC')
    .all() as unknown as Array<{ jid: string; last_msg_at: number }>;
}

export interface BackfillState {
  jid: string;
  exhausted: 0 | 1;
  last_fetch_at: number | null;
  pages_fetched: number;
  last_oldest_id: string | null;
  last_oldest_ts: number | null;
  last_sync_id: string | null;
}

export function getBackfillState(jid: string): BackfillState | null {
  const row = db.prepare('SELECT * FROM backfill_state WHERE jid = ?').get(jid);
  return (row as unknown as BackfillState) ?? null;
}

export function upsertBackfillState(
  jid: string,
  patch: Partial<Omit<BackfillState, 'jid'>>,
): void {
  const prev = getBackfillState(jid);
  const next: BackfillState = {
    jid,
    exhausted: (patch.exhausted ?? prev?.exhausted ?? 0) as 0 | 1,
    last_fetch_at: patch.last_fetch_at ?? prev?.last_fetch_at ?? null,
    pages_fetched: patch.pages_fetched ?? prev?.pages_fetched ?? 0,
    last_oldest_id: patch.last_oldest_id ?? prev?.last_oldest_id ?? null,
    last_oldest_ts: patch.last_oldest_ts ?? prev?.last_oldest_ts ?? null,
    last_sync_id: patch.last_sync_id ?? prev?.last_sync_id ?? null,
  };
  db.prepare(`
    INSERT INTO backfill_state (jid, exhausted, last_fetch_at, pages_fetched, last_oldest_id, last_oldest_ts, last_sync_id)
    VALUES (@jid, @exhausted, @last_fetch_at, @pages_fetched, @last_oldest_id, @last_oldest_ts, @last_sync_id)
    ON CONFLICT(jid) DO UPDATE SET
      exhausted = excluded.exhausted,
      last_fetch_at = excluded.last_fetch_at,
      pages_fetched = excluded.pages_fetched,
      last_oldest_id = excluded.last_oldest_id,
      last_oldest_ts = excluded.last_oldest_ts,
      last_sync_id = excluded.last_sync_id
  `).run(next as any);
}

export function listBackfillState(): BackfillState[] {
  return db
    .prepare('SELECT * FROM backfill_state')
    .all() as unknown as BackfillState[];
}

export function resetBackfillState(jid?: string): number {
  if (jid) {
    const r = db.prepare('DELETE FROM backfill_state WHERE jid = ?').run(jid);
    return Number(r.changes ?? 0);
  }
  const r = db.prepare('DELETE FROM backfill_state').run();
  return Number(r.changes ?? 0);
}

export function backfillStats(): {
  total: number;
  exhausted: number;
  in_progress: number;
  pages_total: number;
} {
  const row = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN exhausted = 1 THEN 1 ELSE 0 END) AS exhausted,
      SUM(CASE WHEN exhausted = 0 AND pages_fetched > 0 THEN 1 ELSE 0 END) AS in_progress,
      SUM(pages_fetched) AS pages_total
    FROM backfill_state
  `).get() as any;
  return {
    total: Number(row.total ?? 0),
    exhausted: Number(row.exhausted ?? 0),
    in_progress: Number(row.in_progress ?? 0),
    pages_total: Number(row.pages_total ?? 0),
  };
}

export interface Reaction {
  message_id: string;
  participant: string;
  emoji: string;
  ts: number;
}

export function recordReaction(r: Reaction): void {
  if (!r.emoji) {
    db.prepare('DELETE FROM reactions WHERE message_id = ? AND participant = ?').run(r.message_id, r.participant);
    return;
  }
  db.prepare(`
    INSERT INTO reactions (message_id, participant, emoji, ts)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(message_id, participant) DO UPDATE SET
      emoji = excluded.emoji,
      ts = excluded.ts
  `).run(r.message_id, r.participant, r.emoji, r.ts);
}

const storeLidStmt = db.prepare(`
  INSERT INTO lid_pn_map (lid, pn, learned_at)
  VALUES (?, ?, ?)
  ON CONFLICT(lid) DO UPDATE SET
    pn = excluded.pn,
    learned_at = MAX(learned_at, excluded.learned_at)
`);
const resolveLidStmt = db.prepare('SELECT pn FROM lid_pn_map WHERE lid = ?');

export function storeLidMapping(lid: string, pn: string): void {
  if (!lid || !pn || !lid.endsWith('@lid') || !pn.endsWith('@s.whatsapp.net')) return;
  // Strip device suffix like "22997426540:0@s.whatsapp.net" -> "22997426540@s.whatsapp.net"
  const normalized = pn.replace(/:\d+@s\.whatsapp\.net$/, '@s.whatsapp.net');
  try { storeLidStmt.run(lid, normalized, Date.now()); } catch { /* ignore */ }
}

export function resolveLidToPn(jid: string | null | undefined): string | null {
  if (!jid) return null;
  if (!jid.endsWith('@lid')) return jid; // already a PN or other
  const row = resolveLidStmt.get(jid) as unknown as { pn: string } | undefined;
  return row?.pn ?? null;
}

export function listLidMappings(limit = 5000): Array<{ lid: string; pn: string; learned_at: number }> {
  return db
    .prepare('SELECT * FROM lid_pn_map ORDER BY learned_at DESC LIMIT ?')
    .all(limit) as unknown as Array<{ lid: string; pn: string; learned_at: number }>;
}

export function getReactionsByMessage(messageIds: string[]): Record<string, Reaction[]> {
  if (messageIds.length === 0) return {};
  const placeholders = messageIds.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT * FROM reactions WHERE message_id IN (${placeholders})`)
    .all(...messageIds) as unknown as Reaction[];
  const out: Record<string, Reaction[]> = {};
  for (const r of rows) {
    (out[r.message_id] ??= []).push(r);
  }
  return out;
}

export function markRead(jid: string): void {
  db.prepare('UPDATE contacts SET unread = 0 WHERE jid = ?').run(jid);
}

export function setContactName(jid: string, name: string): void {
  db.prepare(`
    INSERT INTO contacts (jid, name, push_name, last_msg_at, last_msg_preview, unread)
    VALUES (?, ?, NULL, 0, NULL, 0)
    ON CONFLICT(jid) DO UPDATE SET name = excluded.name
  `).run(jid, name);
}

// Lightweight upsert used when learning a contact from WhatsApp's own
// contacts.upsert / contacts.update events: a notify name (pushName) or the
// phonebook display name, without changing last_msg_at or unread.
export function upsertContactIdentity(
  jid: string,
  fields: { pushName?: string | null; verifiedName?: string | null; notify?: string | null; name?: string | null },
): void {
  const push = fields.pushName ?? fields.notify ?? null;
  const name = fields.name ?? fields.verifiedName ?? null;
  db.prepare(`
    INSERT INTO contacts (jid, name, push_name, last_msg_at, last_msg_preview, unread)
    VALUES (?, ?, ?, 0, NULL, 0)
    ON CONFLICT(jid) DO UPDATE SET
      name = COALESCE(excluded.name, name),
      push_name = COALESCE(excluded.push_name, push_name)
  `).run(jid, name, push);
}

export function updateStatus(id: string, status: string): void {
  db.prepare('UPDATE messages SET status = ? WHERE id = ?').run(status, id);
}

export function updateMessageBody(id: string, newBody: string, editedAt: number): void {
  db.prepare('UPDATE messages SET body = ?, edited_at = ? WHERE id = ?').run(newBody, editedAt, id);
}

export function markMessageDeleted(id: string, scope: 'everyone' | 'me', ts: number): void {
  db.prepare('UPDATE messages SET deleted_at = ?, deleted_scope = ? WHERE id = ?').run(ts, scope, id);
}

export function setMessageStarred(id: string, starred: boolean): void {
  db.prepare('UPDATE messages SET starred = ? WHERE id = ?').run(starred ? 1 : 0, id);
}

export function listStarred(limit = 200): StoredMessage[] {
  return db
    .prepare('SELECT * FROM messages WHERE starred = 1 ORDER BY ts DESC LIMIT ?')
    .all(limit) as unknown as StoredMessage[];
}

export function setMessageMediaPath(id: string, mediaPath: string): void {
  db.prepare('UPDATE messages SET media_path = ? WHERE id = ?').run(mediaPath, id);
}

export function listMessagesMissingMedia(limit = 500): StoredMessage[] {
  return db
    .prepare(`
      SELECT * FROM messages
      WHERE media_kind IS NOT NULL
        AND (media_path IS NULL OR media_path = '')
        AND raw_message IS NOT NULL
      ORDER BY ts DESC
      LIMIT ?
    `)
    .all(limit) as unknown as StoredMessage[];
}

export function listMessagesByKindForJid(
  jid: string,
  kinds: string[],
  limit = 200,
): StoredMessage[] {
  if (!kinds.length) return [];
  const placeholders = kinds.map(() => '?').join(',');
  const rows = db
    .prepare(`
      SELECT * FROM messages
      WHERE jid = ? AND media_kind IN (${placeholders})
      ORDER BY ts DESC
      LIMIT ?
    `)
    .all(jid, ...kinds, limit) as unknown as StoredMessage[];
  return rows;
}

export function countMessagesMissingMedia(): number {
  const r = db.prepare(`
    SELECT COUNT(*) AS n FROM messages
    WHERE media_kind IS NOT NULL
      AND (media_path IS NULL OR media_path = '')
  `).get() as any;
  return Number(r?.n ?? 0);
}

export function totals(): { contacts: number; messages: number } {
  const c = db.prepare('SELECT COUNT(*) AS n FROM contacts').get() as unknown as { n: number };
  const m = db.prepare('SELECT COUNT(*) AS n FROM messages').get() as unknown as { n: number };
  return { contacts: c.n, messages: m.n };
}

// ==================== Watched chats (onboarding) ====================

export interface WatchedChat {
  jid: string;
  name: string | null;
  kind: string;
  history_mode: 'full' | 'now';
  history_status: 'none' | 'pending' | 'running' | 'done';
  added_at: number;
}

export function addWatchedChat(w: {
  jid: string;
  name?: string | null;
  kind?: string;
  history_mode?: 'full' | 'now';
}): void {
  const mode: 'full' | 'now' = w.history_mode === 'full' ? 'full' : 'now';
  db.prepare(`
    INSERT INTO watched_chats (jid, name, kind, history_mode, history_status, added_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(jid) DO UPDATE SET
      name = COALESCE(excluded.name, name),
      kind = excluded.kind,
      history_mode = excluded.history_mode,
      history_status = CASE WHEN excluded.history_mode = 'full' THEN 'pending' ELSE 'none' END
  `).run(w.jid, w.name ?? null, w.kind ?? 'group', mode, mode === 'full' ? 'pending' : 'none', Date.now());
}

export function listWatchedChats(): WatchedChat[] {
  return db.prepare('SELECT * FROM watched_chats ORDER BY added_at ASC').all() as unknown as WatchedChat[];
}

export function listWatchedJids(): string[] {
  return (db.prepare('SELECT jid FROM watched_chats').all() as unknown as Array<{ jid: string }>).map((r) => r.jid);
}

export function isWatchedChat(jid: string): boolean {
  return Boolean(db.prepare('SELECT 1 AS x FROM watched_chats WHERE jid = ? LIMIT 1').get(jid));
}

export function countWatchedChats(): number {
  const r = db.prepare('SELECT COUNT(*) AS n FROM watched_chats').get() as unknown as { n: number };
  return Number(r?.n ?? 0);
}

export function setWatchedHistoryStatus(jid: string, status: WatchedChat['history_status']): void {
  db.prepare('UPDATE watched_chats SET history_status = ? WHERE jid = ?').run(status, jid);
}

export function removeWatchedChat(jid: string): void {
  db.prepare('DELETE FROM watched_chats WHERE jid = ?').run(jid);
}

// ==================== Clés API ====================

export interface ApiKeyRow {
  id: number;
  name: string;
  key: string;
  created_at: number;
  last_used_at: number | null;
}

export function listApiKeys(): ApiKeyRow[] {
  return db.prepare('SELECT id, name, key, created_at, last_used_at FROM api_keys ORDER BY created_at DESC').all() as unknown as ApiKeyRow[];
}

export function createApiKey(name: string): ApiKeyRow {
  const key = 'ph_' + randomBytes(24).toString('hex');
  const now = Date.now();
  const res = db.prepare('INSERT INTO api_keys (name, key, created_at) VALUES (?, ?, ?)').run(name, key, now);
  return { id: Number(res.lastInsertRowid), name, key, created_at: now, last_used_at: null };
}

export function deleteApiKey(id: number): boolean {
  const res = db.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function findApiKeyByKey(key: string): ApiKeyRow | null {
  const row = db.prepare('SELECT id, name, key, created_at, last_used_at FROM api_keys WHERE key = ?').get(key) as unknown as ApiKeyRow | undefined;
  return row ?? null;
}

export function touchApiKey(id: number): void {
  db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(Date.now(), id);
}

// ==================== Réglages / Configuration IA ====================

export function getSetting(key: string): string | null {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as unknown as { value: string } | undefined;
  return row ? row.value : null;
}

export function setSetting(key: string, value: string): void {
  db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export interface AiConfig {
  provider: string;
  endpoint: string;
  model: string;
  api_key: string;
  updated_at: number | null;
}

export function getAiConfig(): AiConfig {
  const raw = getSetting('ai_config');
  if (!raw) return { provider: 'openai_responses', endpoint: '', model: '', api_key: '', updated_at: null };
  try {
    const p = JSON.parse(raw);
    return {
      provider: String(p.provider || 'openai_responses'),
      endpoint: String(p.endpoint ?? ''),
      model: String(p.model ?? ''),
      api_key: String(p.api_key ?? ''),
      updated_at: typeof p.updated_at === 'number' ? p.updated_at : null,
    };
  } catch {
    return { provider: 'openai_responses', endpoint: '', model: '', api_key: '', updated_at: null };
  }
}

export function setAiConfig(patch: Partial<Omit<AiConfig, 'updated_at'>>): AiConfig {
  const cur = getAiConfig();
  const next: AiConfig = {
    provider: patch.provider !== undefined ? String(patch.provider).trim() : cur.provider,
    endpoint: patch.endpoint !== undefined ? String(patch.endpoint).trim() : cur.endpoint,
    model: patch.model !== undefined ? String(patch.model).trim() : cur.model,
    api_key: patch.api_key !== undefined ? String(patch.api_key).trim() : cur.api_key,
    updated_at: Date.now(),
  };
  setSetting('ai_config', JSON.stringify(next));
  return next;
}

// ==================== Résumés IA par conversation ====================

export interface SummaryRow {
  id: number;
  jid: string;
  from_ts: number;
  to_ts: number;
  summary: string;
  model: string | null;
  created_at: number;
}

// Messages plus récents que `afterTs` (ts en secondes), ordre chronologique.
export function getMessagesAfter(jid: string, afterTs: number, limit = 250): StoredMessage[] {
  const rows = db
    .prepare('SELECT * FROM messages WHERE jid = ? AND ts > ? ORDER BY ts ASC, id ASC LIMIT ?')
    .all(jid, afterTs, limit);
  return rows as unknown as StoredMessage[];
}

export function addSummary(s: { jid: string; from_ts: number; to_ts: number; summary: string; model?: string | null }): SummaryRow {
  const info = db
    .prepare('INSERT INTO summaries (jid, from_ts, to_ts, summary, model, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(s.jid, s.from_ts, s.to_ts, s.summary, s.model ?? null, Date.now());
  const id = Number(info.lastInsertRowid);
  return db.prepare('SELECT * FROM summaries WHERE id = ?').get(id) as unknown as SummaryRow;
}

export function listSummaries(jid: string, limit = 10): SummaryRow[] {
  return db
    .prepare('SELECT * FROM summaries WHERE jid = ? ORDER BY id DESC LIMIT ?')
    .all(jid, limit) as unknown as SummaryRow[];
}

export function getLatestSummary(jid: string): SummaryRow | null {
  const row = db.prepare('SELECT * FROM summaries WHERE jid = ? ORDER BY id DESC LIMIT 1').get(jid);
  return (row as unknown as SummaryRow) ?? null;
}

// Dernier timestamp couvert par un résumé (curseur pour ne résumer que le nouveau).
export function getLastSummaryToTs(jid: string): number | null {
  const row = db.prepare('SELECT MAX(to_ts) AS v FROM summaries WHERE jid = ?').get(jid) as unknown as { v: number | null } | undefined;
  return row && row.v !== null && row.v !== undefined ? Number(row.v) : null;
}

// Dernier résumé de chaque conversation suivie (pour badges / listes).
export function listLatestSummaries(): SummaryRow[] {
  const rows = db
    .prepare(
      'SELECT s.* FROM summaries s JOIN (SELECT jid, MAX(id) AS mid FROM summaries GROUP BY jid) t ON t.mid = s.id ORDER BY s.id DESC',
    )
    .all();
  return rows as unknown as SummaryRow[];
}

export { DATA_DIR, LOGS_DIR };
