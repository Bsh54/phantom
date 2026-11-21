// Uses node:sqlite (built-in, Node 22+). No native binding, no Visual Studio needed.
// Needs to be run with --experimental-sqlite on Node < 23; Node 24+ has it stable.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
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
  INSERT OR IGNORE INTO messages (id, jid, from_me, ts, participant, participant_name, body, media_kind, media_path, quoted_id, status)
  VALUES (@id, @jid, @from_me, @ts, @participant, @participant_name, @body, @media_kind, @media_path, @quoted_id, @status)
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
  };
  const info = insertMsg.run(row as any);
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
  const rows = beforeTs
    ? db.prepare('SELECT * FROM messages WHERE jid = ? AND ts < ? ORDER BY ts DESC LIMIT ?').all(jid, beforeTs, limit)
    : db.prepare('SELECT * FROM messages WHERE jid = ? ORDER BY ts DESC LIMIT ?').all(jid, limit);
  return (rows as unknown as StoredMessage[]).reverse();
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

export function updateStatus(id: string, status: string): void {
  db.prepare('UPDATE messages SET status = ? WHERE id = ?').run(status, id);
}

export function setMessageMediaPath(id: string, mediaPath: string): void {
  db.prepare('UPDATE messages SET media_path = ? WHERE id = ?').run(mediaPath, id);
}

export function totals(): { contacts: number; messages: number } {
  const c = db.prepare('SELECT COUNT(*) AS n FROM contacts').get() as unknown as { n: number };
  const m = db.prepare('SELECT COUNT(*) AS n FROM messages').get() as unknown as { n: number };
  return { contacts: c.n, messages: m.n };
}

export { DATA_DIR, LOGS_DIR };
