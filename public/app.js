// Phantom front-end. Plain JS, no framework. Talks to /api + /api/stream.

const els = {
  status: document.getElementById('status-text'),
  statusPill: document.getElementById('status-pill'),
  statusWrap: document.getElementById('status-pill'),
  search: document.getElementById('search'),
  chatList: document.getElementById('chat-list'),
  tabs: document.getElementById('tabs'),
  empty: document.getElementById('empty'),
  pair: document.getElementById('pair'),
  qr: document.getElementById('qr'),
  code: document.getElementById('code'),
  chat: document.getElementById('chat'),
  chatName: document.getElementById('chat-name'),
  chatJid: document.getElementById('chat-jid'),
  chatAvatar: document.getElementById('chat-avatar'),
  messages: document.getElementById('messages'),
  composer: document.getElementById('composer'),
  composerInput: document.getElementById('composer-input'),
  btnSend: document.getElementById('btn-send'),
  back: document.getElementById('back'),
  rename: document.getElementById('rename'),
  meAvatar: document.getElementById('me-avatar'),
  railNav: document.getElementById('rail-nav'),
};

let state = {
  status: 'idle',
  contacts: [],
  activeJid: null,
  messages: [],
  filter: '',
  kindFilter: 'all',
  view: 'chats', // chats | starred | archive
  replyTo: null,
  forwardSource: null,
  loadingOlder: false,
  hasMoreOlder: true,
  unreadMarkerId: undefined, // id of message where '--- N non lus ---' is inserted
  unreadMarkerCount: 0,
  newMessageCount: 0, // badge for scroll-to-bottom when user is scrolled up
};

// ==================== Avatar generator (local, deterministic) ====================
const AVATAR_GRADIENTS = [
  ['#00a884', '#59dcb5'],
  ['#1e7eaa', '#70d2ff'],
  ['#8b5cf6', '#c084fc'],
  ['#ea5a84', '#f2c948'],
  ['#d97706', '#f59e0b'],
  ['#065f46', '#10b981'],
  ['#1e40af', '#3b82f6'],
  ['#be185d', '#ec4899'],
  ['#7c2d12', '#ea580c'],
  ['#4338ca', '#818cf8'],
  ['#0f766e', '#2dd4bf'],
  ['#b91c1c', '#ef4444'],
];
function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}
function initials(name) {
  if (!name) return '?';
  return name.trim().split(/\s+/).slice(0, 2).map(s => s[0]?.toUpperCase() ?? '').join('') || '?';
}
function avatarHtml(jid, label, kind) {
  // Generate the fallback gradient+initials/icon FIRST (visible instantly,
  // never flickers). Then overlay an <img> that loads the real WhatsApp
  // profile picture from our backend cache. On 404 (contact has no picture
  // or privacy blocks us) the <img> hides itself and the fallback stays.
  const seed = kind === 'community' ? jid + 'c'
    : kind === 'newsletter' ? jid + 'n'
    : jid;
  const g = AVATAR_GRADIENTS[hashString(seed) % AVATAR_GRADIENTS.length];
  let inside;
  if (kind === 'group') inside = icon('groups', 22);
  else if (kind === 'community') inside = icon('diversity_3', 22);
  else if (kind === 'newsletter') inside = icon('campaign', 22);
  else inside = escapeHtml(initials(label));
  const avatarUrl = `/api/chats/${encodeURIComponent(jid)}/avatar`;
  return `<div class="avatar" style="background:linear-gradient(135deg,${g[0]},${g[1]});color:#fff;"><span class="avatar-fallback">${inside}</span><img class="avatar-img" src="${avatarUrl}" alt="" loading="lazy" onerror="this.remove()"></div>`;
}

function headerAvatarInline(jid, label, kind) {
  const seed = kind === 'community' ? jid + 'c'
    : kind === 'newsletter' ? jid + 'n'
    : jid;
  const g = AVATAR_GRADIENTS[hashString(seed) % AVATAR_GRADIENTS.length];
  els.chatAvatar.style.background = `linear-gradient(135deg,${g[0]},${g[1]})`;
  let inside;
  if (kind === 'group') inside = icon('groups', 20);
  else if (kind === 'community') inside = icon('diversity_3', 20);
  else if (kind === 'newsletter') inside = icon('campaign', 20);
  else { els.chatAvatar.style.color = '#fff'; inside = escapeHtml(initials(label)); }
  if (kind === 'group' || kind === 'community' || kind === 'newsletter') els.chatAvatar.style.color = '#fff';
  const avatarUrl = `/api/chats/${encodeURIComponent(jid)}/avatar`;
  els.chatAvatar.innerHTML = `<span class="avatar-fallback">${inside}</span><img class="avatar-img" src="${avatarUrl}" alt="" onerror="this.remove()">`;
}

// ==================== API ====================
async function api(path, opts = {}) {
  const r = await fetch(path, {
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'same-origin',
    ...opts,
  });
  if (r.status === 401) {
    // Session expired or unauthenticated -> bounce to login page
    window.location.href = '/login.html';
    throw new Error('unauthorized');
  }
  if (!r.ok) throw new Error(`${path} -> ${r.status}`);
  return r.json();
}

async function loadContacts() {
  state.contacts = await api('/api/chats');
  renderList();
}

function showView(view) {
  // Mutually-exclusive main-area views: 'empty' | 'pair' | 'chat'.
  // Each one has its own display rule via its class; we just toggle .hidden.
  const map = {
    empty: els.empty,
    pair: els.pair,
    chat: els.chat,
  };
  for (const [k, node] of Object.entries(map)) {
    if (!node) continue;
    if (k === view) node.classList.remove('hidden');
    else node.classList.add('hidden');
  }
}

async function openChat(jid) {
  state.activeJid = jid;
  state.hasMoreOlder = true;
  state.loadingOlder = false;
  state.unreadMarkerId = undefined;  // force recomputation on next render
  state.unreadMarkerCount = 0;
  state.newMessageCount = 0;         // for scroll-to-bottom badge
  document.body.classList.add('chat-open');
  const contact = state.contacts.find(c => c.jid === jid);
  const label = labelForContact(contact) || formatJid(jid);
  const kind = contact?.kind || 'dm';
  els.chatName.innerHTML = escapeHtml(label) + (kind !== 'dm' ? ` <span class="kind-badge ${kind}">${kindLabel(kind)}</span>` : '');
  // FIX: never show a raw @g.us / @lid / @newsletter JID in the header.
  // - DM: resolved phone number if we have it, else the digits of the JID
  // - Group / community: load participant count in the background
  // - Newsletter / channel: a human label
  if (kind === 'group' || kind === 'community') {
    els.chatJid.textContent = kind === 'community' ? 'Communaute' : 'Groupe';
    api(`/api/chats/${encodeURIComponent(jid)}/group-info`).then((info) => {
      if (state.activeJid !== jid) return;
      if (info && Array.isArray(info.participants)) {
        els.chatJid.textContent = `${info.participants.length} participant${info.participants.length > 1 ? 's' : ''}`;
      }
    }).catch(() => {});
  } else if (kind === 'newsletter') {
    els.chatJid.textContent = 'Chaine';
  } else {
    // DM: show the real phone number, not the raw @s.whatsapp.net JID.
    const pn = contact?.resolved_pn || (jid.endsWith('@s.whatsapp.net') ? jid : '');
    els.chatJid.textContent = pn ? formatJid(pn) : '';
  }
  headerAvatarInline(jid, label, kind);
  showView('chat');
  state.messages = await api(`/api/chats/${encodeURIComponent(jid)}/messages?limit=60`);
  if (state.messages.length < 60) state.hasMoreOlder = false;
  renderMessages();
  await api(`/api/chats/${encodeURIComponent(jid)}/read`, { method: 'POST' }).catch(() => {});
  // Fire a presence subscription (non-blocking). WA may respond, or not (reciprocity).
  api(`/api/chats/${encodeURIComponent(jid)}/presence`).then((p) => applyPresence(p)).catch(() => {});
  // For a group, pull fresh metadata (subject + parent community) so the
  // sidebar flips to 'community' when applicable and the display name is current.
  if (jid.endsWith('@g.us')) {
    api(`/api/chats/${encodeURIComponent(jid)}/refresh-meta`, { method: 'POST' })
      .then(() => loadContacts())
      .catch(() => {});
  }
  // Local sidebar patch: reset unread for this contact.
  if (contact) { contact.unread = 0; renderList(); }
  els.composerInput.focus();
}

async function loadOlderMessages() {
  if (!state.activeJid || state.loadingOlder || !state.hasMoreOlder) return;
  if (state.messages.length === 0) return;
  state.loadingOlder = true;
  const oldestTs = state.messages[0].ts;
  const beforeScrollHeight = els.messages.scrollHeight;
  try {
    const older = await api(`/api/chats/${encodeURIComponent(state.activeJid)}/messages?limit=60&before=${oldestTs}`);
    if (older.length === 0) {
      state.hasMoreOlder = false;
      return;
    }
    if (older.length < 60) state.hasMoreOlder = false;
    state.messages = older.concat(state.messages);
    renderMessages(/*preserveScroll*/ true);
    // Preserve scroll position after prepending.
    const afterScrollHeight = els.messages.scrollHeight;
    els.messages.scrollTop = afterScrollHeight - beforeScrollHeight;
  } catch (e) {
    toast('Impossible de charger plus de messages: ' + e.message, 'error');
  } finally {
    state.loadingOlder = false;
  }
}

async function sendMessage(text) {
  if (!state.activeJid || !text.trim()) return;
  const mentions = extractMentions(text);
  const body = { text, mentions };
  if (state.replyTo) body.quotedId = state.replyTo.id;
  try {
    await api(`/api/chats/${encodeURIComponent(state.activeJid)}/send`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    clearReply();
  } catch (e) {
    alert('Envoi echoue: ' + e.message);
  }
}

function extractMentions(text) {
  const mentions = [];
  const re = /@(\d{8,})/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    mentions.push(`${m[1]}@s.whatsapp.net`);
  }
  return mentions;
}

async function forwardTo(targets, sourceId) {
  try {
    await api('/api/messages/forward', {
      method: 'POST',
      body: JSON.stringify({ targets, sourceId }),
    });
  } catch (e) {
    alert('Transfert echoue: ' + e.message);
  }
}
async function reactToMessage(messageId, emoji) {
  try {
    await api(`/api/messages/${encodeURIComponent(messageId)}/react`, {
      method: 'POST', body: JSON.stringify({ emoji }),
    });
  } catch (e) { alert('Reaction echouee: ' + e.message); }
}
async function editMessage(messageId, newText) {
  try {
    await api(`/api/messages/${encodeURIComponent(messageId)}/edit`, {
      method: 'POST', body: JSON.stringify({ text: newText }),
    });
  } catch (e) { alert('Edition echouee: ' + e.message); }
}
async function deleteMessage(messageId, scope) {
  try {
    await api(`/api/messages/${encodeURIComponent(messageId)}/delete`, {
      method: 'POST', body: JSON.stringify({ scope }),
    });
  } catch (e) { alert('Suppression echouee: ' + e.message); }
}
async function starMessage(messageId, starred) {
  try {
    await api(`/api/messages/${encodeURIComponent(messageId)}/star`, {
      method: 'POST', body: JSON.stringify({ starred }),
    });
  } catch (e) { alert('Favori echoue: ' + e.message); }
}
async function pinMessage(messageId, seconds, unpin) {
  try {
    await api(`/api/messages/${encodeURIComponent(messageId)}/pin`, {
      method: 'POST', body: JSON.stringify(unpin ? { unpin: true } : { seconds }),
    });
  } catch (e) { alert('Epinglage echoue: ' + e.message); }
}

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

// ==================== Rendering ====================
function kindLabel(k) {
  if (k === 'group') return 'Groupe';
  if (k === 'community') return 'Communaute';
  if (k === 'newsletter') return 'Chaine';
  return '';
}

function formatJid(jid) {
  if (!jid) return '';
  const [user, domain] = jid.split('@');
  if (domain === 'lid') return 'anonyme'; // LID without resolved PN
  if (/^\d{8,}$/.test(user)) return '+' + user;
  return user;
}

// Pretty-format a contact label using resolved PN when available.
function labelForContact(c) {
  if (!c) return '';
  if (c.subject) return c.subject;
  if (c.name) return c.name;
  if (c.push_name) return c.push_name;
  if (c.resolved_pn) return formatJid(c.resolved_pn);
  return formatJid(c.jid);
}

// Same for a message participant (groups).
function labelForParticipant(m) {
  if (m.participant_name) return m.participant_name;
  if (m.participant_pn) return formatJid(m.participant_pn);
  if (m.participant) return formatJid(m.participant);
  return 'Inconnu';
}

function formatTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Hier';
  return d.toLocaleDateString([], { day: '2-digit', month: '2-digit' });
}

function formatDateSep(ts) {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "Aujourd'hui";
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Hier';
  return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

function renderList() {
  const f = state.filter.trim().toLowerCase();
  const rows = state.contacts.filter(c => {
    if (state.kindFilter !== 'all' && c.kind !== state.kindFilter) return false;
    if (!f) return true;
    const haystack = (labelForContact(c) + ' ' + (c.resolved_pn || '') + ' ' + c.jid).toLowerCase();
    return haystack.includes(f);
  });
  els.chatList.innerHTML = rows.map(c => {
    const label = labelForContact(c);
    const active = c.jid === state.activeJid ? ' active' : '';
    const unread = c.unread > 0 ? ' unread' : '';
    const badge = c.unread > 0 ? `<div class="row-badge">${c.unread}</div>` : '';
    const kindBadge = c.kind && c.kind !== 'dm' ? `<span class="kind-badge ${c.kind}">${kindLabel(c.kind)}</span>` : '';
    return `
      <div class="chat-row${active}${unread}" data-jid="${c.jid}">
        ${avatarHtml(c.jid, label, c.kind)}
        <div class="row-main">
          <div class="row-top">
            <span class="row-name">${escapeHtml(label)}${kindBadge}</span>
            <span class="row-time">${c.last_msg_at ? formatTime(c.last_msg_at) : ''}</span>
          </div>
          <div class="row-preview">${escapeHtml(c.last_msg_preview || '')}</div>
        </div>
        ${badge}
      </div>
    `;
  }).join('') || '<div class="row-preview" style="padding:14px;color:#86948d;text-align:center;">Aucune conversation.</div>';
  for (const el of els.chatList.querySelectorAll('.chat-row')) {
    el.addEventListener('click', () => openChat(el.dataset.jid));
  }
}

// ==================== Presence display (chat header subline) ====================
function applyPresence(p) {
  // Render a presence hint in the chat header below the name.
  // Honest about reciprocity: if we received nothing (null/null), we clear the
  // line so we don't lie with a stale value.
  const jidEl = els.chatJid;
  if (!jidEl) return;
  if (!p || (p.lastKnownPresence === null && p.lastSeen === null)) {
    // Leave the jid label alone; no presence info to show.
    return;
  }
  const label = formatPresence(p);
  if (!label) return;
  // Save base jid once so we can restore it on no-presence rendering.
  if (!jidEl.dataset.jidFallback) jidEl.dataset.jidFallback = jidEl.textContent;
  jidEl.textContent = label;
  jidEl.classList.add('presence-live');
  // Auto-clear 'composing' state after 10 s of no update, back to lastSeen/online state.
  if (p.lastKnownPresence === 'composing' || p.lastKnownPresence === 'recording') {
    clearTimeout(window.__composingTimer);
    window.__composingTimer = setTimeout(() => {
      jidEl.textContent = jidEl.dataset.jidFallback || '';
      jidEl.classList.remove('presence-live');
    }, 10000);
  }
}

function formatPresence(p) {
  if (p.lastKnownPresence === 'composing') return 'en train d ecrire...';
  if (p.lastKnownPresence === 'recording') return 'enregistre un message vocal...';
  if (p.lastKnownPresence === 'available') return 'en ligne';
  if (p.lastSeen && p.lastSeen > 0) {
    const d = new Date(p.lastSeen * 1000);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    const y = new Date(now); y.setDate(y.getDate() - 1);
    const timeStr = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    if (sameDay) return `vu a ${timeStr}`;
    if (d.toDateString() === y.toDateString()) return `vu hier a ${timeStr}`;
    return `vu le ${d.toLocaleDateString('fr-FR')} a ${timeStr}`;
  }
  return '';
}

function statusIconHtml(status) {
  // Phantom message delivery status (from_me only).
  // Mapping: null/sending -> clock, sent -> single check, delivered -> double check gray, read -> double check cyan.
  const s = status || 'sent';
  if (s === 'sending' || s === 'pending') return `<span class="check-clock">${icon('schedule', 13)}</span>`;
  if (s === 'read') return `<span class="check-read">${icon('done_all', 15)}</span>`;
  if (s === 'delivered') return `<span class="check-delivered">${icon('done_all', 15)}</span>`;
  return `<span class="check-sent">${icon('check', 15)}</span>`;
}

function renderMessages(preserveScroll) {
  const active = state.contacts.find(c => c.jid === state.activeJid);
  const isGroup = active && (active.kind === 'group' || active.kind === 'community');
  const msgById = new Map(state.messages.map(m => [m.id, m]));

  // Determine unread marker position: inserted ONCE when entering a chat with
  // unread messages, before the (len - unread)th message. Stored on state so
  // it doesn't move when new live messages arrive.
  if (state.unreadMarkerId === undefined) {
    if (active && active.unread > 0 && state.messages.length >= active.unread) {
      const idx = state.messages.length - active.unread;
      state.unreadMarkerId = state.messages[idx]?.id || null;
      state.unreadMarkerCount = active.unread;
    } else {
      state.unreadMarkerId = null;
      state.unreadMarkerCount = 0;
    }
  }

  const items = [];
  let lastDay = null;
  let lastAuthorKey = null;  // 'me' or participant jid
  let lastTs = 0;
  for (let i = 0; i < state.messages.length; i++) {
    const m = state.messages[i];
    // Mark "ghost" messages (no body, no media, no quote, no deletion, no
    // reactions). These are typically WA protocol messages Baileys could not
    // decrypt. We DO render them with a discreet "Message non pris en charge"
    // placeholder, so a chat where every recent message is unsupported does
    // not look empty.
    const hasReactions = Array.isArray(m.reactions) && m.reactions.length > 0;
    const hasContent = m.body || m.media_kind || m.media_path || m.quoted_id || m.deleted_at || hasReactions;
    if (!hasContent) m._unsupported = true;
    const day = new Date(m.ts).toDateString();
    if (day !== lastDay) {
      items.push({ type: 'sep', ts: m.ts });
      lastDay = day;
      lastAuthorKey = null; // reset grouping on day boundary
    }
    if (state.unreadMarkerId && m.id === state.unreadMarkerId) {
      items.push({ type: 'unread', count: state.unreadMarkerCount });
      lastAuthorKey = null; // reset grouping at the unread boundary
    }
    const authorKey = m.from_me ? 'me' : (m.participant || m.jid);
    const sameAuthor = authorKey === lastAuthorKey;
    const closeInTime = (m.ts - lastTs) < 2 * 60 * 1000;
    const grouped = sameAuthor && closeInTime;
    items.push({ type: 'msg', m, grouped });
    lastAuthorKey = authorKey;
    lastTs = m.ts;
  }

  els.messages.innerHTML = items.map((g, idx) => {
    if (g.type === 'sep') return `<div class="date-sep"><span>${formatDateSep(g.ts)}</span></div>`;
    if (g.type === 'unread') return `<div class="unread-sep"><span>${g.count} message${g.count > 1 ? 's' : ''} non lu${g.count > 1 ? 's' : ''}</span></div>`;
    const m = g.m;
    const grouped = g.grouped;
    // Does the next item continue the same author group? Needed to decide whether
    // this bubble is the LAST of its group (shows timestamp + check) or in between.
    const next = items[idx + 1];
    const nextGrouped = next && next.type === 'msg' && next.grouped;
    const isLastOfGroup = !nextGrouped;
    const side = m.from_me ? 'me' : 'them';
    let media = '';
    if (m.media_path && m.media_kind === 'image') {
      media = `<img src="/${m.media_path.replace(/\\/g, '/')}" alt="" loading="lazy">`;
    } else if (m.media_path && m.media_kind === 'audio') {
      media = audioPlayerHtml(m);
    } else if (m.media_path && m.media_kind === 'video') {
      media = `<video src="/${m.media_path.replace(/\\/g, '/')}" controls preload="metadata"></video>`;
    } else if (m.media_path && m.media_kind === 'sticker') {
      media = `<img class="sticker" src="/${m.media_path.replace(/\\/g, '/')}" alt="sticker" loading="lazy">`;
    } else if (m.media_path && m.media_kind === 'document') {
      media = documentChipHtml(m);
    } else if (m.media_kind) {
      media = missingMediaHtml(m);
    }
    const body = m.body ? `<div class="caption">${formatWaText(escapeHtml(m.body))}</div>` : '';
    const time = new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    let senderLine = '';
    // Participant line only on the FIRST of an author group, in a group chat.
    if (isGroup && !m.from_me && !grouped) {
      const sender = labelForParticipant(m);
      const colorIdx = hashString(m.participant || m.jid || sender) % 10;
      senderLine = `<div class="participant p-c${colorIdx}">${escapeHtml(sender)}</div>`;
    }
    let quotedBlock = '';
    if (m.quoted_id) {
      const q = msgById.get(m.quoted_id);
      if (q) {
        const qSender = q.from_me ? 'Vous' : labelForParticipant(q);
        const qPreview = q.body ? q.body.slice(0, 120) : (q.media_kind ? `[${q.media_kind}]` : '');
        quotedBlock = `<div class="quoted" data-quoted-id="${escapeHtml(m.quoted_id)}" title="Aller au message cite"><div class="quoted-sender">${escapeHtml(qSender)}</div><div class="quoted-body">${formatWaText(escapeHtml(qPreview))}</div></div>`;
      }
    }
    const quickReacts = QUICK_REACTIONS.map(e => `<button class="quick-react" data-emoji="${e}" data-id="${m.id}">${e}</button>`).join('');
    const editBtn = m.from_me ? `<button class="bubble-act" data-act="edit" data-id="${m.id}" title="Modifier">${icon('edit', 14)}</button>` : '';
    const delAllBtn = m.from_me ? `<button class="bubble-act" data-act="del-all" data-id="${m.id}" title="Supprimer pour tous">${icon('delete', 14)}</button>` : '';
    const actions = `<div class="bubble-actions">
        <div class="quick-reacts">${quickReacts}</div>
        <button class="bubble-act" data-act="reply" data-id="${m.id}" title="Repondre">${icon('reply', 14)}</button>
        <button class="bubble-act" data-act="forward" data-id="${m.id}" title="Transferer">${icon('forward', 14)}</button>
        ${editBtn}
        <button class="bubble-act" data-act="star" data-id="${m.id}" title="${m.starred ? 'Retirer favori' : 'Favori'}">${icon(m.starred ? 'star' : 'star_outline', 14)}</button>
        <button class="bubble-act" data-act="pin" data-id="${m.id}" title="Epingler">${icon('push_pin', 14)}</button>
        <button class="bubble-act" data-act="copy" data-id="${m.id}" title="Copier">${icon('content_copy', 14)}</button>
        <button class="bubble-act" data-act="del-me" data-id="${m.id}" title="Supprimer pour moi">${icon('close', 14)}</button>
        ${delAllBtn}
      </div>`;
    let reactionsBar = '';
    if (m.reactions && m.reactions.length > 0) {
      const counts = {};
      for (const r of m.reactions) {
        if (!r.emoji) continue;
        counts[r.emoji] = (counts[r.emoji] ?? 0) + 1;
      }
      const chips = Object.entries(counts).map(([emoji, n]) =>
        `<span class="reaction-chip">${emoji}${n > 1 ? `<span class="rc-n">${n}</span>` : ''}</span>`
      ).join('');
      if (chips) reactionsBar = `<div class="reactions-bar">${chips}</div>`;
    }
    const isDeleted = !!m.deleted_at;
    const editedLabel = m.edited_at && !isDeleted ? '<span class="edited-label">modifie</span>' : '';
    const starIndicator = m.starred ? '<span class="starred-ind">★</span>' : '';
    const contentInner = isDeleted
      ? `<div class="caption deleted-msg">\u{1F6AB} Ce message a ete supprime</div>`
      : (m._unsupported
          ? `<div class="caption unsupported-msg">⚠️ Message non pris en charge</div>`
          : `${quotedBlock}${media}${body}`);
    const check = m.from_me && !isDeleted ? statusIconHtml(m.status) : '';
    // Timestamp block: compact (only check icon if grouped-middle), full on last-of-group.
    const timeBlock = isLastOfGroup
      ? `<span class="time">${starIndicator}${editedLabel}${time}${check}</span>`
      : (check ? `<span class="time time-compact">${check}</span>` : '');
    const bubbleClasses = [
      'bubble', side,
      isDeleted ? 'deleted' : '',
      grouped ? 'grouped' : 'first-of-group',
      isLastOfGroup ? 'last-of-group' : '',
    ].filter(Boolean).join(' ');
    const wrapClasses = [
      'bubble-wrap', side,
      grouped ? 'grouped' : '',
    ].filter(Boolean).join(' ');
    return `<div class="${wrapClasses}" data-msg-id="${m.id}"><div class="${bubbleClasses}">${actions}${senderLine}${contentInner}${timeBlock}${reactionsBar}</div></div>`;
  }).join('');
  if (!preserveScroll) els.messages.scrollTop = els.messages.scrollHeight;
  bindBubbleActions();
  bindAudioPlayers(els.messages);
  bindQuotedScroll();
  updateScrollToBottomVisibility();
}

function formatDurationSec(sec) {
  const n = Math.max(0, Math.floor(Number(sec) || 0));
  const mm = Math.floor(n / 60);
  const ss = n % 60;
  return `${mm}:${String(ss).padStart(2, '0')}`;
}
function formatBytes(n) {
  const b = Math.max(0, Number(n) || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// Custom audio player, WhatsApp style: round play button, waveform bars,
// time read-out, speed toggle. Bar count driven by duration.
function audioPlayerHtml(m) {
  const src = '/' + m.media_path.replace(/\\/g, '/');
  const dur = Number(m.media_duration ?? 0);
  const bars = Math.max(28, Math.min(64, Math.floor(dur * 2) || 44));
  const seed = m.id || src;
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) & 0xffff;
  const heights = [];
  for (let i = 0; i < bars; i++) {
    h = (h * 1103515245 + 12345) & 0x7fffffff;
    heights.push(6 + (h % 18));
  }
  const barHtml = heights.map((hv, i) =>
    `<span class="wave-bar" data-i="${i}" style="height:${hv}px"></span>`
  ).join('');
  const total = formatDurationSec(dur);
  return `
    <div class="wa-audio" data-src="${src}" data-dur="${dur}">
      <button type="button" class="wa-audio-play" aria-label="lecture">
        <svg class="ico-play" width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
        <svg class="ico-pause hidden" width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>
      </button>
      <div class="wa-audio-wave">${barHtml}</div>
      <div class="wa-audio-meta">
        <span class="wa-audio-time">0:00</span>
        <span class="wa-audio-sep">/</span>
        <span class="wa-audio-total">${total}</span>
        <button type="button" class="wa-audio-speed" title="vitesse">1x</button>
      </div>
      <audio preload="metadata" src="${src}"></audio>
    </div>
  `;
}

function documentChipHtml(m) {
  const src = '/' + m.media_path.replace(/\\/g, '/');
  const size = m.media_size ? formatBytes(m.media_size) : '';
  const label = (m.body || 'Document').slice(0, 60);
  return `
    <a class="wa-doc" href="${src}" download>
      <span class="wa-doc-icon">📎</span>
      <span class="wa-doc-body">
        <span class="wa-doc-name">${escapeHtml(label)}</span>
        <span class="wa-doc-meta">${size}${size && m.media_mimetype ? ' - ' : ''}${escapeHtml(m.media_mimetype || '')}</span>
      </span>
    </a>
  `;
}

function missingMediaHtml(m) {
  // Media was referenced but not persisted on disk. Offer a one-click retry.
  const label = m.media_kind === 'audio' ? 'Note vocale'
    : m.media_kind === 'image' ? 'Photo'
    : m.media_kind === 'video' ? 'Video'
    : m.media_kind === 'sticker' ? 'Sticker'
    : 'Document';
  return `
    <div class="wa-missing" data-msg-id="${m.id}">
      <span class="wa-missing-icon">📥</span>
      <span class="wa-missing-label">${label} non telechargee</span>
      <button type="button" class="wa-missing-dl" data-id="${m.id}">Telecharger</button>
    </div>
  `;
}

function bindAudioPlayers(root) {
  const scope = root || document;
  for (const el of scope.querySelectorAll('.wa-audio')) {
    if (el.dataset.bound) continue;
    el.dataset.bound = '1';
    const audio = el.querySelector('audio');
    const btn = el.querySelector('.wa-audio-play');
    const iconPlay = el.querySelector('.ico-play');
    const iconPause = el.querySelector('.ico-pause');
    const bars = el.querySelectorAll('.wa-bar, .wave-bar');
    const timeEl = el.querySelector('.wa-audio-time');
    const totalEl = el.querySelector('.wa-audio-total');
    const speedBtn = el.querySelector('.wa-audio-speed');
    let speed = 1;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      // Stop any other audio currently playing.
      for (const other of document.querySelectorAll('.wa-audio audio')) {
        if (other !== audio && !other.paused) other.pause();
      }
      if (audio.paused) audio.play(); else audio.pause();
    });
    audio.addEventListener('loadedmetadata', () => {
      if (audio.duration && isFinite(audio.duration)) {
        totalEl.textContent = formatDurationSec(audio.duration);
      }
    });
    audio.addEventListener('play', () => {
      iconPlay.classList.add('hidden');
      iconPause.classList.remove('hidden');
      el.classList.add('playing');
    });
    audio.addEventListener('pause', () => {
      iconPlay.classList.remove('hidden');
      iconPause.classList.add('hidden');
      el.classList.remove('playing');
    });
    audio.addEventListener('ended', () => {
      iconPlay.classList.remove('hidden');
      iconPause.classList.add('hidden');
      el.classList.remove('playing');
      for (const b of bars) b.classList.remove('played');
      timeEl.textContent = '0:00';
    });
    audio.addEventListener('timeupdate', () => {
      const d = audio.duration || Number(el.dataset.dur) || 1;
      const ratio = Math.max(0, Math.min(1, audio.currentTime / d));
      timeEl.textContent = formatDurationSec(audio.currentTime);
      const cut = Math.floor(ratio * bars.length);
      for (let i = 0; i < bars.length; i++) {
        bars[i].classList.toggle('played', i < cut);
      }
    });
    // Seek by clicking on the wave.
    const wave = el.querySelector('.wa-audio-wave');
    if (wave) {
      wave.addEventListener('click', (e) => {
        const rect = wave.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        if (audio.duration && isFinite(audio.duration)) {
          audio.currentTime = ratio * audio.duration;
        }
      });
    }
    speedBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      speed = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1;
      audio.playbackRate = speed;
      speedBtn.textContent = speed + 'x';
    });
  }
  for (const btn of scope.querySelectorAll('.wa-missing-dl')) {
    if (btn.dataset.bound) continue;
    btn.dataset.bound = '1';
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      btn.disabled = true;
      btn.textContent = '...';
      try {
        const res = await api(`/api/messages/${encodeURIComponent(id)}/download-media`, { method: 'POST' });
        if (res?.media_path) {
          toast('Media telecharge', 'success');
        } else {
          toast('Impossible de telecharger (cle manquante)', 'warning');
          btn.disabled = false;
          btn.textContent = 'Telecharger';
        }
      } catch (e) {
        toast('Echec telechargement: ' + e.message, 'error');
        btn.disabled = false;
        btn.textContent = 'Telecharger';
      }
    });
  }
}

// Copy text to clipboard with HTTP fallback. navigator.clipboard.writeText
// requires a secure context (HTTPS or localhost); on a plain HTTP VPS it
// silently throws. We fall back to the legacy document.execCommand('copy')
// via a hidden textarea which works in insecure contexts too.
function copyToClipboard(text) {
  if (!text) { toast('Rien a copier', 'warning'); return; }
  const done = () => toast('Copie', 'success');
  const fail = () => toast('Echec copie: selection non autorisee', 'error');
  if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => legacyCopy(text, done, fail));
  } else {
    legacyCopy(text, done, fail);
  }
}

function legacyCopy(text, onOk, onErr) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) onOk(); else onErr();
  } catch (e) {
    onErr();
  }
}

function bindBubbleActions() {
  for (const btn of els.messages.querySelectorAll('.bubble-act')) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const act = btn.dataset.act;
      const id = btn.dataset.id;
      const m = state.messages.find(x => x.id === id);
      if (!m) return;
      if (act === 'reply') startReply(m);
      else if (act === 'forward') openForwardModal(m);
      else if (act === 'copy') copyToClipboard(m.body || (m.media_kind ? `[${m.media_kind}]` : ''));
      else if (act === 'edit') {
        const next = prompt('Nouveau texte:', m.body || '');
        if (next !== null && next.trim() && next !== m.body) editMessage(id, next.trim());
      } else if (act === 'del-me') {
        if (confirm('Supprimer ce message pour moi ?')) deleteMessage(id, 'me');
      } else if (act === 'del-all') {
        if (confirm('Supprimer ce message pour tout le monde ?')) deleteMessage(id, 'everyone');
      } else if (act === 'star') starMessage(id, !m.starred);
      else if (act === 'pin') {
        const choice = prompt('Epingler combien de temps ? 24h, 7j, 30j, ou "off" pour detacher', '7j');
        if (!choice) return;
        const map = { '24h': 86400, '7j': 604800, '30j': 2592000 };
        if (choice === 'off') pinMessage(id, 0, true);
        else if (map[choice]) pinMessage(id, map[choice], false);
      }
    });
  }
  for (const btn of els.messages.querySelectorAll('.quick-react')) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      reactToMessage(btn.dataset.id, btn.dataset.emoji);
    });
  }
}

function startReply(m) { state.replyTo = m; renderReplyBar(); els.composerInput.focus(); }
function clearReply() { state.replyTo = null; renderReplyBar(); }
function renderReplyBar() {
  const bar = document.getElementById('reply-bar');
  if (!bar) return;
  if (!state.replyTo) {
    bar.classList.add('hidden');
    bar.classList.remove('flex');
    bar.innerHTML = '';
    return;
  }
  const m = state.replyTo;
  const sender = m.from_me ? 'Vous' : labelForParticipant(m);
  const preview = m.body ? m.body.slice(0, 140) : (m.media_kind ? `[${m.media_kind}]` : '');
  bar.classList.remove('hidden');
  bar.classList.add('flex');
  bar.innerHTML = `
    <div class="reply-bar-content">
      <div class="reply-bar-sender">${escapeHtml(sender)}</div>
      <div class="reply-bar-body">${formatWaText(escapeHtml(preview))}</div>
    </div>
    <button class="icon-btn" id="reply-cancel" title="Annuler">${icon('close', 20)}</button>
  `;
  document.getElementById('reply-cancel').addEventListener('click', clearReply);
}

function openForwardModal(sourceMsg) {
  state.forwardSource = sourceMsg;
  const modal = document.getElementById('forward-modal');
  const list = document.getElementById('forward-list');
  list.innerHTML = state.contacts.slice(0, 200).map(c => {
    const label = c.subject || c.name || c.push_name || formatJid(c.jid);
    return `<label class="fw-row"><input type="checkbox" value="${c.jid}"><span>${escapeHtml(label)}</span></label>`;
  }).join('');
  modal.classList.remove('hidden');
}
function closeForwardModal() {
  document.getElementById('forward-modal').classList.add('hidden');
  state.forwardSource = null;
}
async function confirmForward() {
  if (!state.forwardSource) return;
  const checks = document.querySelectorAll('#forward-list input[type=checkbox]:checked');
  const targets = Array.from(checks).map(c => c.value);
  if (targets.length === 0) { closeForwardModal(); return; }
  await forwardTo(targets, state.forwardSource.id);
  closeForwardModal();
}

function escapeHtml(s) {
  if (s === null || s === undefined) return '';
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function formatWaText(escapedText) {
  if (!escapedText) return '';
  return escapedText
    .replace(/```([\s\S]+?)```/g, '<code class="wa-mono">$1</code>')
    .replace(/(^|[\s(])\*(?=\S)([^*\n]+?)(?<=\S)\*(?=[\s).,!?:;]|$)/g, '$1<b>$2</b>')
    .replace(/(^|[\s(])_(?=\S)([^_\n]+?)(?<=\S)_(?=[\s).,!?:;]|$)/g, '$1<i>$2</i>')
    .replace(/(^|[\s(])~(?=\S)([^~\n]+?)(?<=\S)~(?=[\s).,!?:;]|$)/g, '$1<s>$2</s>')
    .replace(/@(\d{8,})/g, '<span class="wa-mention">@$1</span>')
    .replace(/\n/g, '<br>');
}

function setStatus(status) {
  state.status = status;
  const labels = {
    idle: 'En attente',
    connecting: 'Connexion...',
    connected: 'Stealth actif',
    disconnected: 'Deconnecte',
    logged_out: 'Session fermee',
  };
  els.status.textContent = labels[status] || status;
  els.statusPill.className = 'status-pill status-' + status;
  if (state.activeJid) return;
  if (status === 'connected') showView('empty');
  else showView('pair');
}

function showQr(dataUrl) {
  if (!state.activeJid) showView('pair');
  els.code.classList.add('hidden');
  // Only render if we actually got a data: URL. Guard against raw QR strings.
  if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
    els.qr.innerHTML = `<img src="${dataUrl}" alt="QR code" style="display:block;width:260px;height:260px;">`;
  } else {
    els.qr.innerHTML = '<div style="width:260px;height:260px;display:flex;align-items:center;justify-content:center;color:#86948d;font-size:12px;text-align:center;padding:16px;">QR en cours de generation...<br>Patiente quelques secondes.</div>';
  }
}

function showCode(code) {
  if (!state.activeJid) showView('pair');
  els.qr.innerHTML = '';
  els.code.classList.remove('hidden');
  const nice = code.length === 8 ? code.slice(0, 4) + '-' + code.slice(4) : code;
  els.code.textContent = nice;
}

// ==================== WebSocket ====================
function connectWs() {
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/stream');
  ws.onmessage = async (ev) => {
    const data = JSON.parse(ev.data);
    if (data.type === 'status') setStatus(data.status);
    else if (data.type === 'qr') showQr(data.dataUrl || data.qr);
    else if (data.type === 'code') showCode(data.code);
    else if (data.type === 'message') {
      const m = data.message;
      // Patch-update local contact instead of refetching the whole list.
      const previewFromMsg = (msg) => {
        if (msg.body && msg.body.trim()) return msg.body.trim().slice(0, 80);
        if (msg.media_kind === 'image') return '📷 Photo';
        if (msg.media_kind === 'audio') return '🎤 Note vocale';
        if (msg.media_kind === 'document') return '📎 Document';
        if (msg.media_kind === 'video') return '🎬 Video';
        if (msg.media_kind === 'sticker') return 'Sticker';
        return '';
      };
      let contact = state.contacts.find(c => c.jid === m.jid);
      if (!contact) {
        // New conversation never seen: fetch once to get metadata.
        await loadContacts();
      } else {
        contact.last_msg_at = m.ts;
        contact.last_msg_preview = previewFromMsg(m);
        if (!m.from_me && m.jid !== state.activeJid) contact.unread = (contact.unread || 0) + 1;
        // Re-sort contacts by last_msg_at desc.
        state.contacts.sort((a, b) => (b.last_msg_at || 0) - (a.last_msg_at || 0));
        renderList();
      }
      if (m.jid === state.activeJid) {
        const wasAtBottom = isNearBottom();
        state.messages.push(m);
        // If user is scrolled up, preserve scroll position + show "new" badge
        // on the scroll-to-bottom button, but STILL mark as read: the chat is
        // open in front of the user, that counts as seen in WA Web too.
        renderMessages(/*preserveScroll*/ !wasAtBottom);
        if (!wasAtBottom) {
          state.newMessageCount++;
          updateScrollToBottomVisibility();
        }
        api(`/api/chats/${encodeURIComponent(m.jid)}/read`, { method: 'POST' }).catch(() => {});
        const c = state.contacts.find(x => x.jid === m.jid);
        if (c) { c.unread = 0; renderList(); }
      }
    }
    else if (data.type === 'reaction') {
      const target = state.messages.find(x => x.id === data.message_id);
      if (target) {
        target.reactions = target.reactions || [];
        const idx = target.reactions.findIndex(r => r.participant === data.participant);
        if (!data.emoji) {
          if (idx >= 0) target.reactions.splice(idx, 1);
        } else if (idx >= 0) {
          target.reactions[idx].emoji = data.emoji;
          target.reactions[idx].ts = data.ts;
        } else {
          target.reactions.push({ message_id: data.message_id, participant: data.participant, emoji: data.emoji, ts: data.ts });
        }
        renderMessages();
      }
    }
    else if (data.type === 'edit') {
      const t = state.messages.find(x => x.id === data.message_id);
      if (t) { t.body = data.body; t.edited_at = data.ts; renderMessages(); }
    }
    else if (data.type === 'delete') {
      const t = state.messages.find(x => x.id === data.message_id);
      if (t) { t.deleted_at = Date.now(); t.deleted_scope = data.scope; renderMessages(); }
    }
    else if (data.type === 'star') {
      const t = state.messages.find(x => x.id === data.message_id);
      if (t) { t.starred = data.starred ? 1 : 0; renderMessages(); }
    }
    else if (data.type === 'history') {
      // History sync chunk arrived. Refresh sidebar and, if the user is in a
      // chat, refresh its message list in case older rows landed below current window.
      if (data.messages > 0 || data.chats > 0) {
        loadContacts().catch(() => {});
        if (state.activeJid) {
          const limit = Math.max(60, state.messages.length);
          api(`/api/chats/${encodeURIComponent(state.activeJid)}/messages?limit=${limit}`)
            .then((rows) => { state.messages = rows; renderMessages(true); })
            .catch(() => {});
        }
      }
      if (data.progress !== null) {
        toast(`Historique: chunk #${data.chunk} (${data.messages} msg, ${data.progress}%)`, 'info');
      } else if (data.messages > 0) {
        toast(`Historique: +${data.messages} msg (chunk #${data.chunk})`, 'info');
      }
    }
    else if (data.type === 'backfill') {
      renderBackfill(data);
    }
    else if (data.type === 'backfill-snapshot') {
      // Server-sent on (re)connect when a backfill is in flight.
      applyBackfillSnapshot(data.snapshot);
    }
    else if (data.type === 'media-ready') {
      // A previously missing media just landed on disk. Patch the message and
      // re-render if visible.
      const t = state.messages.find(x => x.id === data.message_id);
      if (t) {
        t.media_path = data.media_path;
        renderMessages(true);
      }
    }
    else if (data.type === 'presence') {
      // Live presence update from WA. Apply only if it concerns the active chat
      // (or when we're resolving a group member's status for display purposes).
      if (data.jid === state.activeJid) applyPresence(data);
    }
    else if (data.type === 'media-backfill') {
      // Light-weight progress toast for the media rescue loop.
      if (data.finished) {
        toast(`Media: ${data.ok}/${data.total} recuperes`, 'success');
      } else if (data.done % 100 === 0) {
        toast(`Media: ${data.done}/${data.total} (${data.ok} ok)`, 'info');
      }
    }
  };
  ws.onclose = () => setTimeout(connectWs, 2000);
}

function applyBackfillSnapshot(snap) {
  if (!snap) return;
  const bar = document.getElementById('backfill-bar');
  const fill = document.getElementById('backfill-fill');
  const text = document.getElementById('backfill-text');
  if (!bar || !fill || !text) return;
  if (!snap.running) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  // Two progressions coexist: the CURRENT run (only the chats this run is
  // walking, ex-exhausted sauted) and the LIFETIME total (every chat ever).
  // Show the lifetime bar so the user sees the real coverage.
  const exhaustedBefore = Math.max(0, (snap.stats?.exhausted ?? 0) - snap.done);
  const doneLife = snap.done + exhaustedBefore;
  const chatsTotal = snap.stats?.chats_total ?? (snap.total + exhaustedBefore);
  const pctLife = chatsTotal > 0 ? Math.floor((doneLife / chatsTotal) * 100) : 0;
  fill.style.width = pctLife + '%';
  const since = snap.started_at ? Math.max(0, Math.floor((Date.now() - snap.started_at) / 1000)) : 0;
  const mm = String(Math.floor(since / 60)).padStart(2, '0');
  const ss = String(since % 60).padStart(2, '0');
  text.textContent =
    `GLOBAL ${doneLife} / ${chatsTotal} chats (${pctLife}%)  |  ` +
    `ce run ${snap.done} / ${snap.total}  |  ` +
    `${snap.requested} requetes  |  +${snap.new_messages} msg  |  ${mm}:${ss}`;
}

function renderBackfill(data) {
  const bar = document.getElementById('backfill-bar');
  const fill = document.getElementById('backfill-fill');
  const text = document.getElementById('backfill-text');
  if (!bar || !fill || !text) return;
  if (data.phase === 'start') {
    bar.classList.remove('hidden');
    fill.style.width = '0%';
    text.textContent = `0 / ${data.total} chats`;
  } else if (data.phase === 'progress') {
    const pct = Math.floor((data.done / Math.max(1, data.total)) * 100);
    fill.style.width = pct + '%';
    text.textContent = `${data.done} / ${data.total} chats  (${data.requested ?? 0} requetes)`;
  } else if (data.phase === 'done') {
    fill.style.width = '100%';
    text.textContent = `Termine: ${data.done} / ${data.total} chats, ${data.requested ?? 0} requetes envoyees`;
    setTimeout(() => { bar.classList.add('hidden'); loadContacts().catch(() => {}); }, 4000);
    toast(`Backfill termine: ${data.requested ?? 0} requetes envoyees`, 'success');
  }
}

async function fetchOlderFromWa(jid) {
  if (!jid) return;
  const btn = document.getElementById('fetch-older');
  try {
    if (btn) btn.disabled = true;
    toast('Demande envoyee a WhatsApp...', 'info');
    const res = await api(`/api/chats/${encodeURIComponent(jid)}/fetch-older`, {
      method: 'POST', body: JSON.stringify({ count: 50 }),
    });
    if (!res.sessionId) {
      toast('Baileys a refuse la requete (sessionId null)', 'warning');
    }
  } catch (e) {
    toast('fetch-older echoue: ' + e.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function startBackfillAll() {
  // Guard: if a run is already in flight, show the existing bar and bail.
  try {
    const snap = await api('/api/admin/backfill-status');
    if (snap?.running) {
      applyBackfillSnapshot(snap);
      toast('Rapatriement deja en cours', 'info');
      return;
    }
    const resuming = snap?.stats?.in_progress > 0 || snap?.stats?.exhausted > 0;
    const label = resuming
      ? `Reprendre le rapatriement ? Deja: ${snap.stats.exhausted} chats epuises, ${snap.stats.in_progress} en cours. Les chats deja epuises seront sautes.`
      : 'Lancer le rapatriement de tout l\'historique disponible ? Ca peut prendre plusieurs minutes.';
    if (!confirm(label)) return;
  } catch { /* fall through and try to start */ }
  try {
    await api('/api/admin/backfill-all', {
      method: 'POST',
      body: JSON.stringify({ maxPages: 10, delayMs: 1200 }),
    });
    toast('Rapatriement demarre. Tu peux recharger la page, l\'etat est repris.', 'info');
  } catch (e) {
    toast('Rapatriement refuse: ' + e.message, 'error');
  }
}

// ==================== Events ====================
function doSend() {
  const text = els.composerInput.value;
  if (!text.trim()) return;
  els.composerInput.value = '';
  sendMessage(text);
}
els.composer.addEventListener('submit', (e) => { e.preventDefault(); doSend(); });
els.btnSend.addEventListener('click', (e) => {
  e.preventDefault();
  if (els.btnSend.dataset.mode === 'mic') startVoiceRecording();
  else doSend();
});
els.composerInput.addEventListener('input', () => {
  els.btnSend.classList.toggle('has-text', els.composerInput.value.trim().length > 0);
  const useMic = els.composerInput.value.trim().length === 0;
  if (useMic !== (els.btnSend.dataset.mode === 'mic')) {
    els.btnSend.dataset.mode = useMic ? 'mic' : 'send';
    els.btnSend.innerHTML = window.icon ? window.icon(useMic ? 'mic' : 'send', 22) : '';
  }
  // Mentions autocomplete lookup + formatting toolbar refresh on any input.
  updateMentionsAutocomplete();
});
// First paint: show mic icon since composer starts empty
els.btnSend.dataset.mode = 'mic';
els.btnSend.innerHTML = window.icon ? window.icon('mic', 22) : '';

els.search.addEventListener('input', () => { state.filter = els.search.value; renderList(); });

// Infinite scroll: when user scrolls near top, load older messages.
let scrollDebounce = null;
els.messages.addEventListener('scroll', () => {
  if (scrollDebounce) return;
  scrollDebounce = setTimeout(() => {
    scrollDebounce = null;
    if (els.messages.scrollTop < 80 && state.hasMoreOlder && !state.loadingOlder) {
      loadOlderMessages();
    }
  }, 120);
});

els.tabs.addEventListener('click', (e) => {
  const t = e.target.closest('.tab');
  if (!t) return;
  for (const b of els.tabs.querySelectorAll('.tab')) b.classList.remove('active');
  t.classList.add('active');
  state.kindFilter = t.dataset.filter;
  renderList();
});

els.railNav.addEventListener('click', (e) => {
  const b = e.target.closest('.rail-btn');
  if (!b) return;
  for (const btn of els.railNav.querySelectorAll('.rail-btn')) btn.classList.remove('active');
  b.classList.add('active');
  state.view = b.dataset.view;
  if (state.view === 'starred') {
    showStarredView();
  } else if (state.view === 'archive') {
    toast('Vue Archives: bientot disponible', 'info');
    document.querySelector('.rail-btn[data-view="chats"]').classList.add('active');
    b.classList.remove('active');
    state.view = 'chats';
  } else {
    // Chats: just show the current active chat (or empty state).
    state.activeJid && openChat(state.activeJid);
    if (!state.activeJid) showView(state.status === 'connected' ? 'empty' : 'pair');
  }
});

els.back.addEventListener('click', () => {
  state.activeJid = null;
  document.body.classList.remove('chat-open');
  showView(state.status === 'connected' ? 'empty' : 'pair');
  renderList();
});

els.rename.addEventListener('click', async () => {
  if (!state.activeJid) return;
  const current = state.contacts.find(c => c.jid === state.activeJid);
  const newName = prompt('Nouveau nom pour ce contact:', current?.name || '');
  if (newName === null) return;
  await api(`/api/chats/${encodeURIComponent(state.activeJid)}/name`, {
    method: 'POST', body: JSON.stringify({ name: newName.trim() }),
  });
  await loadContacts();
  els.chatName.textContent = newName.trim() || formatJid(state.activeJid);
});

// Forward modal wiring
document.getElementById('forward-close').addEventListener('click', closeForwardModal);
document.getElementById('forward-cancel').addEventListener('click', closeForwardModal);
document.getElementById('forward-confirm').addEventListener('click', confirmForward);

// History recovery wiring.
document.getElementById('fetch-older')?.addEventListener('click', () => fetchOlderFromWa(state.activeJid));
document.getElementById('btn-backfill')?.addEventListener('click', () => startBackfillAll());

// Re-link wiring: POST /api/admin/relink, optional { phone } for pairing-code mode.
async function doRelink(phone) {
  try {
    const btnQr = document.getElementById('btn-relink-qr');
    const btnPhone = document.getElementById('btn-relink-phone');
    if (btnQr) btnQr.disabled = true;
    if (btnPhone) btnPhone.disabled = true;
    // Pre-clear the pair UI while waiting for the fresh event.
    els.qr.innerHTML = '<div style="width:260px;height:260px;display:flex;align-items:center;justify-content:center;color:#86948d;font-size:12px;text-align:center;padding:16px;">Reset de la session locale...<br>Patiente quelques secondes.</div>';
    els.code.classList.add('hidden');
    els.code.textContent = '';
    showView('pair');
    const res = await api('/api/admin/relink', {
      method: 'POST',
      body: JSON.stringify(phone ? { phone } : {}),
    });
    toast(phone ? 'Code en cours de generation...' : 'QR en cours de generation...', 'info');
    return res;
  } catch (e) {
    toast('Re-lier echoue: ' + e.message, 'error');
  } finally {
    const btnQr = document.getElementById('btn-relink-qr');
    const btnPhone = document.getElementById('btn-relink-phone');
    if (btnQr) btnQr.disabled = false;
    if (btnPhone) btnPhone.disabled = false;
  }
}
document.getElementById('btn-relink-qr')?.addEventListener('click', () => doRelink());
document.getElementById('btn-relink-phone')?.addEventListener('click', () => {
  const raw = document.getElementById('pair-phone').value || '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 8) {
    toast('Entre le numero avec indicatif pays (chiffres uniquement)', 'warning');
    return;
  }
  doRelink(digits);
});

// ==================== Toast system (non-blocking feedback) ====================
function toast(message, kind = 'info') {
  const wrap = document.getElementById('toast-wrap') || (() => {
    const w = document.createElement('div');
    w.id = 'toast-wrap';
    w.className = 'fixed bottom-4 right-4 z-50 flex flex-col gap-2';
    document.body.appendChild(w);
    return w;
  })();
  const t = document.createElement('div');
  t.className = `toast toast-${kind}`;
  t.textContent = message;
  wrap.appendChild(t);
  setTimeout(() => { t.classList.add('toast-leave'); setTimeout(() => t.remove(), 300); }, 3200);
}

// ==================== Soon placeholder for not-yet-wired buttons ====================
function soon(feature) {
  toast(`${feature}: bientot disponible`, 'info');
}

const SOON_BUTTONS = [
  ['btn-shortcuts', 'Raccourcis clavier'],
  ['btn-settings', 'Parametres'],
  ['btn-new-chat', 'Nouvelle discussion'],
  ['btn-sidebar-menu', 'Menu laterale'],
  ['search-in-chat', 'Recherche dans la discussion'],
  ['chat-menu', 'Menu de la discussion'],
];
for (const [id, label] of SOON_BUTTONS) {
  const el = document.getElementById(id);
  if (el) el.addEventListener('click', (e) => { e.preventDefault(); soon(label); });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!document.getElementById('forward-modal').classList.contains('hidden')) closeForwardModal();
    else if (!document.getElementById('emoji-picker')?.classList.contains('hidden')) closeEmojiPicker();
    else if (!document.getElementById('attach-menu')?.classList.contains('hidden')) closeAttachMenu();
    else if (!document.getElementById('info-panel')?.classList.contains('hidden')) closeInfoPanel();
    else if (state.replyTo) clearReply();
  }
});

// ==================== Emoji picker ====================
const EMOJI_GROUPS = [
  { key: 'recent', label: 'Recents', icon: 'schedule', emojis: [] },
  { key: 'smileys', label: 'Smileys', icon: 'sentiment_satisfied', emojis: ['\u{1F600}','\u{1F603}','\u{1F604}','\u{1F601}','\u{1F606}','\u{1F605}','\u{1F923}','\u{1F602}','\u{1F642}','\u{1F643}','\u{1F609}','\u{1F60A}','\u{1F607}','\u{1F970}','\u{1F60D}','\u{1F929}','\u{1F618}','\u{1F617}','\u{1F619}','\u{1F61A}','\u{1F972}','\u{1F60B}','\u{1F61B}','\u{1F61C}','\u{1F92A}','\u{1F61D}','\u{1F911}','\u{1F917}','\u{1F92D}','\u{1F92B}','\u{1F914}','\u{1F910}','\u{1F928}','\u{1F610}','\u{1F611}','\u{1F636}','\u{1F60F}','\u{1F612}','\u{1F644}','\u{1F62C}','\u{1F925}','\u{1F60C}','\u{1F614}','\u{1F62A}','\u{1F924}','\u{1F634}','\u{1F637}','\u{1F912}','\u{1F915}','\u{1F922}','\u{1F92E}','\u{1F927}','\u{1F975}','\u{1F976}','\u{1F974}','\u{1F635}','\u{1F92F}','\u{1F920}','\u{1F973}','\u{1F60E}','\u{1F913}','\u{1F9D0}','\u{1F615}','\u{1F61F}','\u{1F641}','\u{2639}\u{FE0F}','\u{1F62E}','\u{1F62F}','\u{1F632}','\u{1F633}','\u{1F97A}','\u{1F626}','\u{1F627}','\u{1F628}','\u{1F630}','\u{1F625}','\u{1F622}','\u{1F62D}','\u{1F631}','\u{1F616}','\u{1F623}','\u{1F61E}','\u{1F613}','\u{1F629}','\u{1F62B}','\u{1F971}','\u{1F624}','\u{1F621}','\u{1F620}','\u{1F92C}','\u{1F608}','\u{1F47F}','\u{1F480}','\u{1F4A9}','\u{1F921}','\u{1F47B}','\u{1F47D}','\u{1F916}'] },
  { key: 'hands', label: 'Gestes', icon: 'thumb_up', emojis: ['\u{1F44B}','\u{1F91A}','\u{1F590}\u{FE0F}','\u{270B}','\u{1F596}','\u{1F44C}','\u{1F90C}','\u{1F90F}','\u{270C}\u{FE0F}','\u{1F91E}','\u{1F91F}','\u{1F918}','\u{1F919}','\u{1F448}','\u{1F449}','\u{1F446}','\u{1F595}','\u{1F447}','\u{261D}\u{FE0F}','\u{1F44D}','\u{1F44E}','\u{270A}','\u{1F44A}','\u{1F91B}','\u{1F91C}','\u{1F44F}','\u{1F64C}','\u{1F450}','\u{1F932}','\u{1F91D}','\u{1F64F}','\u{270D}\u{FE0F}','\u{1F485}','\u{1F4AA}'] },
  { key: 'hearts', label: 'Coeur', icon: 'favorite', emojis: ['\u{2764}\u{FE0F}','\u{1F9E1}','\u{1F49B}','\u{1F49A}','\u{1F499}','\u{1F49C}','\u{1F5A4}','\u{1F90D}','\u{1F90E}','\u{1F494}','\u{2763}\u{FE0F}','\u{1F495}','\u{1F49E}','\u{1F493}','\u{1F497}','\u{1F496}','\u{1F498}','\u{1F49D}','\u{1F49F}'] },
  { key: 'animals', label: 'Animaux', icon: 'pets', emojis: ['\u{1F436}','\u{1F431}','\u{1F42D}','\u{1F439}','\u{1F430}','\u{1F98A}','\u{1F43B}','\u{1F43C}','\u{1F428}','\u{1F42F}','\u{1F981}','\u{1F42E}','\u{1F437}','\u{1F438}','\u{1F435}','\u{1F648}','\u{1F649}','\u{1F64A}','\u{1F414}','\u{1F427}','\u{1F426}','\u{1F424}','\u{1F423}','\u{1F425}','\u{1F986}','\u{1F985}','\u{1F989}','\u{1F987}','\u{1F43A}','\u{1F417}','\u{1F434}','\u{1F984}','\u{1F41D}','\u{1F41B}','\u{1F98B}','\u{1F40C}','\u{1F41E}','\u{1F41C}','\u{1F577}\u{FE0F}','\u{1F422}','\u{1F40D}','\u{1F98E}','\u{1F996}','\u{1F995}','\u{1F419}','\u{1F991}','\u{1F990}','\u{1F99E}','\u{1F980}','\u{1F41F}','\u{1F42C}','\u{1F433}','\u{1F40B}','\u{1F988}','\u{1F40A}','\u{1F405}','\u{1F406}','\u{1F993}','\u{1F98D}','\u{1F9A7}','\u{1F418}','\u{1F99B}','\u{1F992}','\u{1F42A}','\u{1F42B}','\u{1F413}','\u{1F99A}','\u{1F99C}','\u{1F54A}\u{FE0F}','\u{1F407}','\u{1F43F}\u{FE0F}','\u{1F994}'] },
  { key: 'food', label: 'Nourriture', icon: 'restaurant', emojis: ['\u{1F34F}','\u{1F34E}','\u{1F350}','\u{1F34A}','\u{1F34B}','\u{1F34C}','\u{1F349}','\u{1F347}','\u{1F353}','\u{1F348}','\u{1F352}','\u{1F351}','\u{1F96D}','\u{1F34D}','\u{1F965}','\u{1F95D}','\u{1F345}','\u{1F346}','\u{1F951}','\u{1F966}','\u{1F96C}','\u{1F952}','\u{1F336}\u{FE0F}','\u{1F33D}','\u{1F955}','\u{1F954}','\u{1F360}','\u{1F950}','\u{1F96F}','\u{1F35E}','\u{1F956}','\u{1F968}','\u{1F9C0}','\u{1F95A}','\u{1F373}','\u{1F95E}','\u{1F953}','\u{1F969}','\u{1F357}','\u{1F356}','\u{1F32D}','\u{1F354}','\u{1F35F}','\u{1F355}','\u{1F96A}','\u{1F959}','\u{1F32E}','\u{1F32F}','\u{1F957}','\u{1F958}','\u{1F35D}','\u{1F35C}','\u{1F372}','\u{1F35B}','\u{1F363}','\u{1F371}','\u{1F95F}','\u{1F364}','\u{1F359}','\u{1F35A}','\u{1F358}','\u{1F365}','\u{1F960}','\u{1F362}','\u{1F361}','\u{1F367}','\u{1F368}','\u{1F366}','\u{1F967}','\u{1F370}','\u{1F382}','\u{1F36E}','\u{1F36D}','\u{1F36C}','\u{1F36B}','\u{1F37F}','\u{1F369}','\u{1F36A}','\u{1F330}','\u{1F95C}','\u{1F36F}','\u{2615}','\u{1F375}','\u{1F37C}','\u{1F964}','\u{1F9C3}','\u{1F9C9}','\u{1F9CB}','\u{1F37A}','\u{1F37B}','\u{1F942}','\u{1F377}','\u{1F943}','\u{1F378}','\u{1F379}','\u{1F37E}','\u{1F376}'] },
  { key: 'activity', label: 'Activites', icon: 'sports_soccer', emojis: ['\u{26BD}','\u{1F3C0}','\u{1F3C8}','\u{26BE}','\u{1F94E}','\u{1F3BE}','\u{1F3D0}','\u{1F3C9}','\u{1F94F}','\u{1F3B1}','\u{1FA80}','\u{1F3D3}','\u{1F3F8}','\u{1F3D2}','\u{1F3D1}','\u{1F94D}','\u{1F3CF}','\u{1FA83}','\u{1F945}','\u{26F3}','\u{1FA81}','\u{1F3F9}','\u{1F3A3}','\u{1F93F}','\u{1F94A}','\u{1F94B}','\u{1F3BD}','\u{1F6F9}','\u{1F6FC}','\u{1F6F7}','\u{26F8}\u{FE0F}','\u{1F94C}','\u{1F3BF}','\u{26F7}\u{FE0F}','\u{1F3C2}','\u{1FA82}','\u{1F3C6}','\u{1F947}','\u{1F948}','\u{1F949}','\u{1F3C5}','\u{1F396}\u{FE0F}','\u{1F3F5}\u{FE0F}','\u{1F397}\u{FE0F}','\u{1F3AB}','\u{1F39F}\u{FE0F}','\u{1F3AA}','\u{1F3AD}','\u{1FA70}','\u{1F3A8}','\u{1F3AC}','\u{1F3A4}','\u{1F3A7}','\u{1F3BC}','\u{1F3B9}','\u{1F941}','\u{1FA98}','\u{1F3B7}','\u{1F3BA}','\u{1FA97}','\u{1F3B8}','\u{1FA95}','\u{1F3BB}','\u{1F3B2}','\u{265F}\u{FE0F}','\u{1F3AF}','\u{1F3B3}','\u{1F3AE}','\u{1F3B0}','\u{1F9E9}'] },
  { key: 'symbols', label: 'Symboles', icon: 'info', emojis: ['\u{2764}\u{FE0F}','\u{1F49C}','\u{1F49B}','\u{1F499}','\u{1F49A}','\u{1F5A4}','\u{1F90D}','\u{1F90E}','\u{1F494}','\u{2763}\u{FE0F}','\u{1F4AF}','\u{1F4A5}','\u{1F4AB}','\u{1F4A6}','\u{1F4A8}','\u{1F573}\u{FE0F}','\u{1F4A3}','\u{1F4AC}','\u{1F5EF}\u{FE0F}','\u{1F4AD}','\u{1F4A4}','\u{2795}','\u{2796}','\u{2797}','\u{2716}\u{FE0F}','\u{2122}\u{FE0F}','\u{00AE}','\u{00A9}','\u{2705}','\u{274C}','\u{2B55}','\u{26D4}','\u{1F6AB}','\u{2B07}\u{FE0F}','\u{2B06}\u{FE0F}','\u{2B05}\u{FE0F}','\u{27A1}\u{FE0F}','\u{21A9}\u{FE0F}','\u{21AA}\u{FE0F}','\u{2934}\u{FE0F}','\u{2935}\u{FE0F}','\u{1F504}','\u{1F503}','\u{1F501}','\u{1F502}','\u{1F500}','\u{25B6}\u{FE0F}','\u{23F8}\u{FE0F}','\u{23F9}\u{FE0F}','\u{23FA}\u{FE0F}','\u{23ED}\u{FE0F}','\u{23EE}\u{FE0F}','\u{23EB}','\u{23EC}','\u{1F3B5}','\u{1F3B6}','\u{2728}','\u{1F31F}','\u{2B50}','\u{1F525}','\u{1F4A7}','\u{2600}\u{FE0F}','\u{2601}\u{FE0F}','\u{26C5}','\u{26C8}\u{FE0F}','\u{1F324}\u{FE0F}','\u{1F325}\u{FE0F}','\u{1F326}\u{FE0F}','\u{1F327}\u{FE0F}','\u{1F328}\u{FE0F}','\u{1F329}\u{FE0F}','\u{1F32A}\u{FE0F}','\u{1F32B}\u{FE0F}','\u{1F32C}\u{FE0F}','\u{1F300}','\u{1F308}','\u{1F302}','\u{2602}\u{FE0F}','\u{2614}','\u{26A1}','\u{2744}\u{FE0F}','\u{2603}\u{FE0F}','\u{26C4}','\u{1F31D}','\u{1F31E}','\u{1F311}','\u{1F312}','\u{1F313}','\u{1F314}','\u{1F315}','\u{1F316}','\u{1F317}','\u{1F318}','\u{1F31A}','\u{1F31B}','\u{1F31C}'] },
];
const RECENT_KEY = 'phantom.emoji.recent';
function loadRecentEmojis() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; }
}
function saveRecentEmoji(emoji) {
  const list = loadRecentEmojis().filter((e) => e !== emoji);
  list.unshift(emoji);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 32)));
}

function ensureEmojiPicker() {
  let picker = document.getElementById('emoji-picker');
  if (picker) return picker;
  picker = document.createElement('div');
  picker.id = 'emoji-picker';
  picker.className = 'emoji-picker hidden';
  picker.innerHTML = `
    <div class="emoji-tabs" id="emoji-tabs"></div>
    <div class="emoji-grid" id="emoji-grid"></div>
    <div class="emoji-footer">
      <span class="emoji-hint">Clic pour inserer</span>
    </div>
  `;
  document.body.appendChild(picker);
  return picker;
}

function renderEmojiGrid(groupKey) {
  const grid = document.getElementById('emoji-grid');
  const group = EMOJI_GROUPS.find((g) => g.key === groupKey);
  if (!group) return;
  let emojis = group.emojis;
  if (group.key === 'recent') {
    emojis = loadRecentEmojis();
    if (emojis.length === 0) {
      grid.innerHTML = '<div class="emoji-empty">Aucun emoji recent</div>';
      return;
    }
  }
  grid.innerHTML = emojis.map((e) => `<button class="emoji-btn" data-emoji="${e}" type="button">${e}</button>`).join('');
}

function openEmojiPicker() {
  const picker = ensureEmojiPicker();
  const tabs = document.getElementById('emoji-tabs');
  if (!tabs.children.length) {
    tabs.innerHTML = EMOJI_GROUPS.map((g, i) => `<button class="emoji-tab${i === 1 ? ' active' : ''}" data-group="${g.key}" title="${g.label}">${g.key === 'recent' ? '\u{1F550}' : (g.emojis[0] || '\u{1F600}')}</button>`).join('');
    tabs.addEventListener('click', (e) => {
      const b = e.target.closest('.emoji-tab');
      if (!b) return;
      for (const t of tabs.querySelectorAll('.emoji-tab')) t.classList.remove('active');
      b.classList.add('active');
      renderEmojiGrid(b.dataset.group);
    });
    document.getElementById('emoji-grid').addEventListener('click', (e) => {
      const b = e.target.closest('.emoji-btn');
      if (!b) return;
      const emoji = b.dataset.emoji;
      insertAtCaret(els.composerInput, emoji);
      saveRecentEmoji(emoji);
      // DO NOT close automatically; WA keeps it open for multi-insert.
    });
  }
  renderEmojiGrid('smileys');
  picker.classList.remove('hidden');
  positionNear(picker, document.getElementById('btn-emoji'));
}

function closeEmojiPicker() {
  const p = document.getElementById('emoji-picker');
  if (p) p.classList.add('hidden');
}

function insertAtCaret(input, text) {
  const s = input.selectionStart ?? input.value.length;
  const e = input.selectionEnd ?? input.value.length;
  input.value = input.value.slice(0, s) + text + input.value.slice(e);
  const pos = s + text.length;
  input.selectionStart = input.selectionEnd = pos;
  input.focus();
  input.dispatchEvent(new Event('input'));
}

function positionNear(popover, anchor) {
  const r = anchor.getBoundingClientRect();
  const w = popover.offsetWidth || 360;
  const h = popover.offsetHeight || 420;
  let left = r.left;
  let top = r.top - h - 8;
  if (top < 8) top = r.bottom + 8;
  if (left + w > window.innerWidth - 8) left = window.innerWidth - w - 8;
  popover.style.left = left + 'px';
  popover.style.top = top + 'px';
}

// Close popovers on outside click
document.addEventListener('click', (e) => {
  const picker = document.getElementById('emoji-picker');
  const emojiBtn = document.getElementById('btn-emoji');
  if (picker && !picker.classList.contains('hidden') && !picker.contains(e.target) && !emojiBtn.contains(e.target)) {
    closeEmojiPicker();
  }
  const menu = document.getElementById('attach-menu');
  const attachBtn = document.getElementById('btn-attach');
  if (menu && !menu.classList.contains('hidden') && !menu.contains(e.target) && !attachBtn.contains(e.target)) {
    closeAttachMenu();
  }
});

document.getElementById('btn-emoji')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const p = document.getElementById('emoji-picker');
  if (p && !p.classList.contains('hidden')) closeEmojiPicker();
  else openEmojiPicker();
});

// ==================== Attachment menu + upload ====================
const ATTACH_ITEMS = [
  { key: 'image', label: 'Photos et videos', icon: 'image', accept: 'image/*,video/*' },
  { key: 'document', label: 'Document', icon: 'description', accept: '*/*' },
  { key: 'audio', label: 'Audio', icon: 'graphic_eq', accept: 'audio/*' },
];

function ensureAttachMenu() {
  let menu = document.getElementById('attach-menu');
  if (menu) return menu;
  menu = document.createElement('div');
  menu.id = 'attach-menu';
  menu.className = 'attach-menu hidden';
  menu.innerHTML = ATTACH_ITEMS.map((a) => `
    <button class="attach-item" data-kind="${a.key}" data-accept="${a.accept}" type="button">
      <span class="attach-item-icon"><i data-icon="${a.icon}" data-size="20"></i></span>
      <span class="attach-item-label">${a.label}</span>
    </button>
  `).join('');
  document.body.appendChild(menu);
  if (window.hydrateIcons) window.hydrateIcons(menu);
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('.attach-item');
    if (!b) return;
    pickAndSend(b.dataset.kind, b.dataset.accept);
    closeAttachMenu();
  });
  return menu;
}

function openAttachMenu() {
  const menu = ensureAttachMenu();
  menu.classList.remove('hidden');
  positionNear(menu, document.getElementById('btn-attach'));
}

function closeAttachMenu() {
  const m = document.getElementById('attach-menu');
  if (m) m.classList.add('hidden');
}

document.getElementById('btn-attach')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const m = document.getElementById('attach-menu');
  if (m && !m.classList.contains('hidden')) closeAttachMenu();
  else openAttachMenu();
});

function pickAndSend(kind, accept) {
  if (!state.activeJid) { toast('Ouvre une conversation d abord', 'warning'); return; }
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = accept;
  input.onchange = async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    await uploadMedia(file, kind);
  };
  input.click();
}

async function uploadMedia(file, kind) {
  if (!state.activeJid) return;
  if (file.size > 55 * 1024 * 1024) {
    toast('Fichier trop lourd (max 55 MB)', 'error');
    return;
  }
  const jid = state.activeJid;
  toast(`Envoi: ${file.name} (${formatBytes(file.size)})...`, 'info');
  try {
    const dataBase64 = await fileToBase64(file);
    const body = {
      kind,
      filename: file.name,
      mimetype: file.type || null,
      dataBase64,
      caption: els.composerInput.value.trim() || undefined,
    };
    const res = await api(`/api/chats/${encodeURIComponent(jid)}/send-media`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (res?.ok) {
      els.composerInput.value = '';
      els.composerInput.dispatchEvent(new Event('input'));
      toast(`Envoye: ${file.name}`, 'success');
    } else {
      toast('Echec envoi media', 'error');
    }
  } catch (e) {
    toast('Erreur envoi: ' + e.message, 'error');
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const result = r.result;
      // dataURL: "data:<mime>;base64,<b64>" → keep only b64 part
      const b64 = String(result).split(',')[1] ?? '';
      resolve(b64);
    };
    r.onerror = () => reject(new Error('read failed'));
    r.readAsDataURL(file);
  });
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(new Error('blob read failed'));
    r.readAsDataURL(blob);
  });
}

// ==================== Voice recorder ====================
let voiceRec = null; // { stream, recorder, chunks, startedAt, timerId }

async function startVoiceRecording() {
  if (!state.activeJid) { toast('Ouvre une conversation d abord', 'warning'); return; }
  if (voiceRec) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    toast('Micro refuse ou indisponible', 'error');
    return;
  }
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : (MediaRecorder.isTypeSupported('audio/ogg;codecs=opus') ? 'audio/ogg;codecs=opus' : '');
  const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
  recorder.onstop = async () => {
    try {
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      if (voiceRec && voiceRec.cancelled) { cleanupVoice(); return; }
      if (blob.size < 500) { toast('Enregistrement trop court', 'warning'); cleanupVoice(); return; }
      toast(`Envoi note vocale (${formatBytes(blob.size)})...`, 'info');
      const dataBase64 = await blobToBase64(blob);
      const ext = (recorder.mimeType && recorder.mimeType.includes('ogg')) ? 'ogg' : 'webm';
      const res = await api(`/api/chats/${encodeURIComponent(state.activeJid)}/send-media`, {
        method: 'POST',
        body: JSON.stringify({
          kind: 'audio',
          filename: `voice-${Date.now()}.${ext}`,
          mimetype: recorder.mimeType || 'audio/webm;codecs=opus',
          dataBase64,
        }),
      });
      if (res?.ok) toast('Note vocale envoyee', 'success');
      else toast('Echec envoi note vocale', 'error');
    } catch (e) {
      toast('Erreur: ' + e.message, 'error');
    } finally {
      cleanupVoice();
    }
  };
  voiceRec = { stream, recorder, chunks, startedAt: Date.now(), timerId: null, cancelled: false };
  recorder.start();
  showVoiceBar();
}

function cleanupVoice() {
  if (voiceRec?.stream) for (const t of voiceRec.stream.getTracks()) t.stop();
  if (voiceRec?.timerId) clearInterval(voiceRec.timerId);
  voiceRec = null;
  hideVoiceBar();
}

function showVoiceBar() {
  let bar = document.getElementById('voice-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'voice-bar';
    bar.className = 'voice-bar';
    bar.innerHTML = `
      <button class="voice-cancel icon-btn" type="button" title="Annuler">${window.icon('delete', 20)}</button>
      <span class="voice-dot"></span>
      <span class="voice-time" id="voice-time">0:00</span>
      <span class="voice-hint">Enregistrement...</span>
      <button class="voice-send icon-btn" type="button" title="Envoyer">${window.icon('send', 20)}</button>
    `;
    document.querySelector('.composer-bar').appendChild(bar);
    bar.querySelector('.voice-cancel').addEventListener('click', () => {
      if (voiceRec) { voiceRec.cancelled = true; voiceRec.recorder.stop(); }
    });
    bar.querySelector('.voice-send').addEventListener('click', () => {
      if (voiceRec) voiceRec.recorder.stop();
    });
  }
  bar.classList.remove('hidden');
  document.querySelector('.composer-bar').classList.add('recording');
  voiceRec.timerId = setInterval(() => {
    const s = Math.floor((Date.now() - voiceRec.startedAt) / 1000);
    const mm = Math.floor(s / 60);
    const ss = String(s % 60).padStart(2, '0');
    document.getElementById('voice-time').textContent = `${mm}:${ss}`;
  }, 250);
}

function hideVoiceBar() {
  const bar = document.getElementById('voice-bar');
  if (bar) bar.classList.add('hidden');
  document.querySelector('.composer-bar')?.classList.remove('recording');
}

// ==================== Mentions autocomplete ====================
let mentionsPopup = null;
let mentionsActiveIdx = 0;
let mentionsCurrent = []; // list of {jid, label}

function getParticipantsForActiveChat() {
  // In a DM or non-group, no autocomplete.
  const contact = state.contacts.find((c) => c.jid === state.activeJid);
  if (!contact || (contact.kind !== 'group' && contact.kind !== 'community')) return [];
  const seen = new Map();
  for (const m of state.messages) {
    if (m.from_me) continue;
    if (!m.participant) continue;
    const label = m.participant_name || formatJid(m.participant_pn || m.participant);
    if (!seen.has(m.participant)) seen.set(m.participant, { jid: m.participant, label });
  }
  return Array.from(seen.values());
}

function currentMentionToken() {
  const input = els.composerInput;
  const val = input.value;
  const caret = input.selectionStart ?? val.length;
  // Find last @ before caret that is either at start or preceded by whitespace
  let i = caret - 1;
  while (i >= 0 && !/\s/.test(val[i])) {
    if (val[i] === '@') {
      const prev = i === 0 ? ' ' : val[i - 1];
      if (/\s/.test(prev) || i === 0) {
        return { atIndex: i, query: val.slice(i + 1, caret).toLowerCase() };
      }
      return null;
    }
    i--;
  }
  return null;
}

function updateMentionsAutocomplete() {
  const token = currentMentionToken();
  if (!token) { hideMentionsPopup(); return; }
  const participants = getParticipantsForActiveChat();
  if (!participants.length) { hideMentionsPopup(); return; }
  const q = token.query;
  const filtered = participants.filter((p) =>
    (p.label || '').toLowerCase().includes(q) ||
    (p.jid || '').toLowerCase().includes(q)
  ).slice(0, 8);
  if (!filtered.length) { hideMentionsPopup(); return; }
  mentionsCurrent = filtered;
  mentionsActiveIdx = 0;
  renderMentionsPopup();
}

function renderMentionsPopup() {
  let pop = document.getElementById('mentions-popup');
  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'mentions-popup';
    pop.className = 'mentions-popup';
    document.querySelector('.composer-bar').appendChild(pop);
    pop.addEventListener('click', (e) => {
      const row = e.target.closest('.mention-row');
      if (!row) return;
      const idx = Number(row.dataset.idx);
      insertMention(mentionsCurrent[idx]);
    });
  }
  pop.innerHTML = mentionsCurrent.map((p, i) => {
    const number = (p.jid || '').replace(/@.*/, '').replace(/[^0-9]/g, '');
    return `<div class="mention-row ${i === mentionsActiveIdx ? 'active' : ''}" data-idx="${i}">
      <span class="mention-at">@</span>
      <span class="mention-name">${escapeHtml(p.label)}</span>
      <span class="mention-num">${number}</span>
    </div>`;
  }).join('');
  pop.classList.remove('hidden');
}

function hideMentionsPopup() {
  const pop = document.getElementById('mentions-popup');
  if (pop) pop.classList.add('hidden');
  mentionsCurrent = [];
}

function insertMention(p) {
  if (!p) return;
  const input = els.composerInput;
  const token = currentMentionToken();
  if (!token) return;
  const number = (p.jid || '').replace(/@.*/, '').replace(/[^0-9]/g, '');
  if (!number) return;
  const before = input.value.slice(0, token.atIndex);
  const after = input.value.slice(input.selectionStart ?? input.value.length);
  const insert = `@${number} `;
  input.value = before + insert + after;
  const caret = before.length + insert.length;
  input.selectionStart = input.selectionEnd = caret;
  input.focus();
  input.dispatchEvent(new Event('input'));
  hideMentionsPopup();
}

els.composerInput.addEventListener('keydown', (e) => {
  if (!mentionsCurrent.length) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    mentionsActiveIdx = (mentionsActiveIdx + 1) % mentionsCurrent.length;
    renderMentionsPopup();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    mentionsActiveIdx = (mentionsActiveIdx - 1 + mentionsCurrent.length) % mentionsCurrent.length;
    renderMentionsPopup();
  } else if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    insertMention(mentionsCurrent[mentionsActiveIdx]);
  } else if (e.key === 'Escape') {
    hideMentionsPopup();
  }
});

// ==================== Formatting toolbar (B/I/S/code on selection) ====================
const FORMAT_CHIPS = [
  { key: 'bold',   label: 'B', wrap: '*',    title: 'Gras' },
  { key: 'italic', label: 'I', wrap: '_',    title: 'Italique' },
  { key: 'strike', label: 'S', wrap: '~',    title: 'Barre' },
  { key: 'code',   label: '<>', wrap: '```', title: 'Monospace' },
];

function ensureFormatToolbar() {
  let bar = document.getElementById('format-toolbar');
  if (bar) return bar;
  bar = document.createElement('div');
  bar.id = 'format-toolbar';
  bar.className = 'format-toolbar hidden';
  bar.innerHTML = FORMAT_CHIPS.map((c) =>
    `<button class="format-chip" data-key="${c.key}" data-wrap="${c.wrap}" title="${c.title}" type="button">${c.label}</button>`
  ).join('');
  document.body.appendChild(bar);
  bar.addEventListener('mousedown', (e) => e.preventDefault()); // keep selection alive
  bar.addEventListener('click', (e) => {
    const chip = e.target.closest('.format-chip');
    if (!chip) return;
    wrapSelection(chip.dataset.wrap);
  });
  return bar;
}

function wrapSelection(marker) {
  const input = els.composerInput;
  const s = input.selectionStart ?? 0;
  const e = input.selectionEnd ?? 0;
  if (s === e) return;
  const sel = input.value.slice(s, e);
  const wrapped = marker + sel + marker;
  input.value = input.value.slice(0, s) + wrapped + input.value.slice(e);
  input.selectionStart = s + marker.length;
  input.selectionEnd = e + marker.length;
  input.focus();
  input.dispatchEvent(new Event('input'));
  hideFormatToolbar();
}

function showFormatToolbar() {
  const input = els.composerInput;
  const s = input.selectionStart ?? 0;
  const e = input.selectionEnd ?? 0;
  if (s === e) { hideFormatToolbar(); return; }
  const bar = ensureFormatToolbar();
  bar.classList.remove('hidden');
  const rect = input.getBoundingClientRect();
  // Rough position: center above the composer input area
  const barWidth = bar.offsetWidth || 160;
  const left = Math.max(8, rect.left + rect.width / 2 - barWidth / 2);
  const top = Math.max(8, rect.top - bar.offsetHeight - 8);
  bar.style.left = left + 'px';
  bar.style.top = top + 'px';
}

function hideFormatToolbar() {
  const bar = document.getElementById('format-toolbar');
  if (bar) bar.classList.add('hidden');
}

els.composerInput.addEventListener('select', showFormatToolbar);
els.composerInput.addEventListener('mouseup', () => setTimeout(showFormatToolbar, 0));
els.composerInput.addEventListener('keyup', (e) => {
  if (e.shiftKey || e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
    setTimeout(showFormatToolbar, 0);
  }
});
els.composerInput.addEventListener('blur', () => setTimeout(hideFormatToolbar, 180));

// ==================== Quoted reply: click to scroll to original ====================
function bindQuotedScroll() {
  for (const q of els.messages.querySelectorAll('.quoted[data-quoted-id]')) {
    q.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = q.dataset.quotedId;
      const target = els.messages.querySelector(`.bubble-wrap[data-msg-id="${CSS.escape(id)}"] .bubble`);
      if (!target) {
        toast('Message cite hors de la fenetre chargee (scroll plus haut)', 'info');
        return;
      }
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('flash');
      setTimeout(() => target.classList.remove('flash'), 1400);
    });
  }
}

// ==================== Scroll-to-bottom floating button ====================
function ensureScrollBottomBtn() {
  let btn = document.getElementById('scroll-bottom');
  if (btn) return btn;
  btn = document.createElement('button');
  btn.id = 'scroll-bottom';
  btn.className = 'scroll-bottom hidden';
  btn.type = 'button';
  btn.title = 'Aller en bas';
  btn.innerHTML = `${window.icon('arrow_downward', 20)}<span class="scroll-bottom-badge hidden" id="scroll-bottom-badge">0</span>`;
  document.querySelector('.main').appendChild(btn);
  btn.addEventListener('click', () => {
    els.messages.scrollTo({ top: els.messages.scrollHeight, behavior: 'smooth' });
    state.newMessageCount = 0;
    updateScrollToBottomVisibility();
  });
  return btn;
}

function isNearBottom() {
  const el = els.messages;
  return (el.scrollHeight - el.scrollTop - el.clientHeight) < 120;
}

function updateScrollToBottomVisibility() {
  const btn = ensureScrollBottomBtn();
  const badge = document.getElementById('scroll-bottom-badge');
  if (!state.activeJid) { btn.classList.add('hidden'); return; }
  if (isNearBottom() && state.newMessageCount === 0) {
    btn.classList.add('hidden');
    badge.classList.add('hidden');
  } else {
    btn.classList.remove('hidden');
    if (state.newMessageCount > 0) {
      badge.textContent = state.newMessageCount > 99 ? '99+' : String(state.newMessageCount);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }
}

els.messages.addEventListener('scroll', () => {
  // Already there is a debounced older-loader; piggyback on the same event to
  // refresh the scroll-to-bottom button visibility.
  updateScrollToBottomVisibility();
  if (isNearBottom()) {
    state.newMessageCount = 0;
    const badge = document.getElementById('scroll-bottom-badge');
    if (badge) badge.classList.add('hidden');
  }
});

// ==================== Right info panel ====================
const infoPanel = document.getElementById('info-panel');
const infoBody = document.getElementById('info-body');
document.getElementById('info-close')?.addEventListener('click', closeInfoPanel);

function openInfoPanel() {
  if (!state.activeJid) return;
  infoPanel.classList.remove('hidden');
  document.body.classList.add('info-open');
  renderInfoPanel();
}

function closeInfoPanel() {
  infoPanel.classList.add('hidden');
  document.body.classList.remove('info-open');
}

// Click on chat header (left area with avatar + name) opens the panel.
document.querySelector('.chat-head-left')?.addEventListener('click', (e) => {
  if (e.target.closest('button')) return;
  openInfoPanel();
});

async function renderInfoPanel() {
  const contact = state.contacts.find((c) => c.jid === state.activeJid);
  if (!contact) return;
  const isGroup = contact.kind === 'group' || contact.kind === 'community';
  const label = labelForContact(contact) || formatJid(contact.jid);
  const number = contact.resolved_pn ? formatJid(contact.resolved_pn) : (contact.jid.endsWith('@s.whatsapp.net') ? formatJid(contact.jid) : '');
  const avatar = avatarHtml(contact.jid, label, contact.kind).replace('class="avatar"', 'class="avatar info-avatar"');
  infoBody.innerHTML = `
    <section class="info-section info-profile">
      ${avatar.replace(/width:\s*48px;?\s*height:\s*48px;?/g, '')}
      <div class="info-name">${escapeHtml(label)}</div>
      ${number ? `<div class="info-sub">${escapeHtml(number)}</div>` : ''}
      <div class="info-encrypt">\u{1F512} Chiffrement de bout en bout (par WhatsApp)</div>
    </section>
    ${isGroup ? renderGroupInfoShell() : ''}
    <section class="info-section">
      <div class="info-section-head">Media, liens et documents</div>
      <div class="info-media-tabs" id="info-media-tabs">
        <button class="info-media-tab active" data-kinds="image,video">Photos et videos</button>
        <button class="info-media-tab" data-kinds="document">Documents</button>
        <button class="info-media-tab" data-kinds="audio">Audio</button>
      </div>
      <div class="info-media-grid" id="info-media-grid">Chargement...</div>
    </section>
    <section class="info-section">
      <div class="info-section-head">Messages favoris de ce chat</div>
      <div id="info-starred-list" class="info-starred-list">Chargement...</div>
    </section>
    <section class="info-section info-actions">
      <button class="info-action" data-act="rename">✏\u{FE0F} Renommer</button>
      <button class="info-action" data-act="fetch-older">\u{1F4DC} Charger plus d'historique</button>
      <button class="info-action" data-act="refresh">\u{1F504} Rafraichir metadata</button>
      ${isGroup ? '<button class="info-action danger" data-act="exit">\u{1F6AA} Quitter le groupe</button>' : ''}
    </section>
  `;
  // Wire media tabs
  const tabs = document.getElementById('info-media-tabs');
  tabs.addEventListener('click', (e) => {
    const t = e.target.closest('.info-media-tab');
    if (!t) return;
    for (const b of tabs.querySelectorAll('.info-media-tab')) b.classList.remove('active');
    t.classList.add('active');
    loadInfoMedia(t.dataset.kinds);
  });
  // Wire actions
  document.querySelectorAll('.info-action').forEach((b) => {
    b.addEventListener('click', () => onInfoAction(b.dataset.act));
  });
  // Initial loads
  loadInfoMedia('image,video');
  loadInfoStarred(contact.jid);
  if (isGroup) loadGroupInfo(contact.jid);
}

function renderGroupInfoShell() {
  return `
    <section class="info-section" id="info-group-section">
      <div class="info-section-head">Groupe</div>
      <div id="info-group-desc" class="info-group-desc"></div>
      <div id="info-group-invite" class="info-group-invite"></div>
      <div id="info-group-members" class="info-group-members skeleton-rows"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>
    </section>
  `;
}

async function loadGroupInfo(jid) {
  try {
    const info = await api(`/api/chats/${encodeURIComponent(jid)}/group-info`);
    const descEl = document.getElementById('info-group-desc');
    const inviteEl = document.getElementById('info-group-invite');
    const membersEl = document.getElementById('info-group-members');
    if (!descEl) return;
    descEl.innerHTML = info.description
      ? `<div class="info-desc-body">${escapeHtml(info.description)}</div>`
      : '<div class="info-empty">Aucune description</div>';
    if (info.inviteCode) {
      const url = `https://chat.whatsapp.com/${info.inviteCode}`;
      inviteEl.innerHTML = `<div class="info-invite-row"><span class="info-invite-label">Lien d invitation</span><a class="info-invite-link" href="${url}" target="_blank" rel="noopener">${url}</a></div>`;
    } else {
      inviteEl.innerHTML = '';
    }
    const members = info.participants || [];
    membersEl.classList.remove('skeleton-rows');
    const header = `<div class="info-members-count">${members.length} participant${members.length > 1 ? 's' : ''}</div>`;
    const rows = members.map((p) => {
      const idForLabel = p.pn || p.jid;
      const name = formatJid(idForLabel);
      const avatarChar = (name || '?').slice(0, 2).toUpperCase();
      const g = AVATAR_GRADIENTS[hashString(p.jid) % AVATAR_GRADIENTS.length];
      const avatarUrl = `/api/chats/${encodeURIComponent(p.jid)}/avatar`;
      const avatar = `<div class="info-member-avatar" style="background:linear-gradient(135deg,${g[0]},${g[1]})"><span>${escapeHtml(avatarChar)}</span><img class="avatar-img" src="${avatarUrl}" loading="lazy" onerror="this.remove()"></div>`;
      const badge = p.admin === 'super' ? '<span class="info-admin super">Createur</span>'
        : p.admin === 'admin' ? '<span class="info-admin">Admin</span>'
        : '';
      return `<div class="info-member-row">${avatar}<div class="info-member-main"><div class="info-member-name">${escapeHtml(name)}</div></div>${badge}</div>`;
    }).join('');
    membersEl.innerHTML = header + rows;
  } catch (e) {
    const membersEl = document.getElementById('info-group-members');
    if (membersEl) membersEl.innerHTML = `<div class="info-empty">Erreur: ${escapeHtml(e.message)}</div>`;
  }
}

async function loadInfoMedia(kinds) {
  const grid = document.getElementById('info-media-grid');
  if (!grid) return;
  grid.className = 'info-media-grid skeleton-grid';
  grid.innerHTML = '<div class="skeleton"></div>'.repeat(9);
  try {
    const rows = await api(`/api/chats/${encodeURIComponent(state.activeJid)}/media?kinds=${encodeURIComponent(kinds)}&limit=100`);
    if (!rows.length) { grid.innerHTML = '<div class="info-empty">Aucun element</div>'; return; }
    const kindsArr = kinds.split(',');
    if (kindsArr.some((k) => k === 'image' || k === 'video')) {
      grid.className = 'info-media-grid grid-thumbs';
      grid.innerHTML = rows.filter((r) => r.media_path).map((r) => {
        const src = '/' + r.media_path.replace(/\\/g, '/');
        if (r.media_kind === 'image') return `<a class="thumb" href="${src}" target="_blank"><img src="${src}" loading="lazy" alt=""></a>`;
        return `<a class="thumb thumb-video" href="${src}" target="_blank"><video src="${src}" preload="metadata" muted></video><span class="thumb-play">▶</span></a>`;
      }).join('') || '<div class="info-empty">Aucun element</div>';
    } else if (kinds === 'document') {
      grid.className = 'info-media-grid';
      grid.innerHTML = rows.filter((r) => r.media_path).map((r) => {
        const src = '/' + r.media_path.replace(/\\/g, '/');
        const name = (r.body || src.split('/').pop()).slice(0, 80);
        return `<a class="info-doc-row" href="${src}" target="_blank" download>\u{1F4C4} <span class="info-doc-name">${escapeHtml(name)}</span><span class="info-doc-date">${new Date(r.ts).toLocaleDateString()}</span></a>`;
      }).join('') || '<div class="info-empty">Aucun document</div>';
    } else if (kinds === 'audio') {
      grid.className = 'info-media-grid';
      grid.innerHTML = rows.filter((r) => r.media_path).map((r) => {
        const src = '/' + r.media_path.replace(/\\/g, '/');
        return `<div class="info-audio-row"><audio controls preload="metadata" src="${src}"></audio><span class="info-audio-date">${new Date(r.ts).toLocaleDateString()}</span></div>`;
      }).join('') || '<div class="info-empty">Aucun audio</div>';
    }
  } catch (e) {
    grid.innerHTML = `<div class="info-empty">Erreur: ${escapeHtml(e.message)}</div>`;
  }
}

async function loadInfoStarred(jid) {
  const list = document.getElementById('info-starred-list');
  if (!list) return;
  list.className = 'info-starred-list skeleton-rows';
  list.innerHTML = '<div class="skeleton"></div>'.repeat(3);
  try {
    const all = await api('/api/starred');
    list.className = 'info-starred-list';
    const forThisChat = all.filter((m) => m.jid === jid).slice(0, 20);
    if (!forThisChat.length) {
      list.innerHTML = '<div class="info-empty">Aucun message favori</div>';
      return;
    }
    list.innerHTML = forThisChat.map((m) => {
      const t = new Date(m.ts).toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
      const body = m.body ? escapeHtml(m.body).slice(0, 140) : (m.media_kind ? `[${m.media_kind}]` : '');
      return `<div class="info-starred-row" data-msg-id="${escapeHtml(m.id)}"><div class="info-starred-body">${body}</div><div class="info-starred-meta">★ ${t}</div></div>`;
    }).join('');
  } catch (e) {
    list.innerHTML = `<div class="info-empty">Erreur: ${escapeHtml(e.message)}</div>`;
  }
}

function onInfoAction(act) {
  if (act === 'rename') {
    // The rename button was moved out of the header; trigger the same flow.
    if (!state.activeJid) return;
    const current = state.contacts.find(c => c.jid === state.activeJid);
    const newName = prompt('Nouveau nom pour ce contact:', current?.name || '');
    if (newName === null) return;
    api(`/api/chats/${encodeURIComponent(state.activeJid)}/name`, {
      method: 'POST', body: JSON.stringify({ name: newName.trim() }),
    }).then(() => {
      loadContacts();
      els.chatName.textContent = newName.trim() || formatJid(state.activeJid);
    }).catch((e) => toast('Erreur: ' + e.message, 'error'));
  } else if (act === 'fetch-older') {
    fetchOlderFromWa(state.activeJid);
    toast('Chargement d\'historique demande', 'info');
  } else if (act === 'refresh') {
    api(`/api/chats/${encodeURIComponent(state.activeJid)}/refresh-meta`, { method: 'POST' })
      .then(() => { loadContacts(); toast('Metadata rafraichies', 'success'); })
      .catch((e) => toast('Erreur: ' + e.message, 'error'));
  } else if (act === 'exit') {
    toast('Quitter le groupe: bientot', 'info');
  }
}

// ==================== Starred view (rail nav) ====================
async function showStarredView() {
  state.view = 'starred';
  closeInfoPanel();
  showView('chat');
  document.body.classList.add('chat-open');
  els.chatName.textContent = 'Messages favoris';
  els.chatJid.textContent = 'Tous les chats';
  els.chatAvatar.innerHTML = window.icon('star', 22);
  els.messages.innerHTML = '<div class="info-empty" style="padding:40px">Chargement...</div>';
  try {
    const rows = await api('/api/starred');
    if (!rows.length) {
      els.messages.innerHTML = '<div class="info-empty" style="padding:40px">Aucun message favori</div>';
      return;
    }
    const byJid = new Map();
    for (const m of rows) {
      if (!byJid.has(m.jid)) byJid.set(m.jid, []);
      byJid.get(m.jid).push(m);
    }
    const sections = [];
    for (const [jid, msgs] of byJid) {
      const contact = state.contacts.find((c) => c.jid === jid);
      const label = contact ? labelForContact(contact) : formatJid(jid);
      sections.push(`<div class="starred-group"><div class="starred-group-head">${escapeHtml(label)}</div>` +
        msgs.map((m) => {
          const t = new Date(m.ts).toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
          const body = m.body ? escapeHtml(m.body).slice(0, 260) : (m.media_kind ? `[${m.media_kind}]` : '');
          return `<div class="starred-item" data-jid="${escapeHtml(jid)}" data-id="${escapeHtml(m.id)}"><div class="starred-item-body">${body}</div><div class="starred-item-meta">★ ${t}</div></div>`;
        }).join('') +
        '</div>');
    }
    els.messages.innerHTML = sections.join('');
    els.messages.querySelectorAll('.starred-item').forEach((row) => {
      row.addEventListener('click', () => openChat(row.dataset.jid));
    });
  } catch (e) {
    els.messages.innerHTML = `<div class="info-empty" style="padding:40px">Erreur: ${escapeHtml(e.message)}</div>`;
  }
}

// Me avatar (deterministic from device id stored in localStorage, fallback 'moi')
function initMeAvatar() {
  let seed = localStorage.getItem('phantom.me.seed');
  if (!seed) {
    seed = 'me-' + Math.random().toString(36).slice(2, 10);
    localStorage.setItem('phantom.me.seed', seed);
  }
  const g = AVATAR_GRADIENTS[hashString(seed) % AVATAR_GRADIENTS.length];
  els.meAvatar.style.background = `linear-gradient(135deg,${g[0]},${g[1]})`;
  els.meAvatar.style.color = '#fff';
  els.meAvatar.textContent = 'moi';
  els.meAvatar.style.fontSize = '11px';
  els.meAvatar.style.textTransform = 'uppercase';
  els.meAvatar.style.letterSpacing = '0.04em';
}
initMeAvatar();

// ==================== Boot ====================
(async () => {
  try {
    const h = await api('/api/connect');
    setStatus(h.status);
    if (h.qr) showQr(h.qr);
    if (h.code) showCode(h.code);
  } catch { /* server might not be fully booted yet */ }
  // Restore any backfill job display for a client that just (re)opened the page.
  try {
    const snap = await api('/api/admin/backfill-status');
    if (snap?.running) applyBackfillSnapshot(snap);
  } catch { /* not critical */ }
  await loadContacts();
  connectWs();
})();
