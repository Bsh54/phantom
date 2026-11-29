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
  if (kind === 'group') {
    const g = AVATAR_GRADIENTS[hashString(jid) % AVATAR_GRADIENTS.length];
    return `<div class="avatar" style="background:linear-gradient(135deg,${g[0]},${g[1]});color:#fff;">${icon('groups', 22)}</div>`;
  }
  if (kind === 'community') {
    const g = AVATAR_GRADIENTS[hashString(jid + 'c') % AVATAR_GRADIENTS.length];
    return `<div class="avatar" style="background:linear-gradient(135deg,${g[0]},${g[1]});color:#fff;">${icon('diversity_3', 22)}</div>`;
  }
  if (kind === 'newsletter') {
    const g = AVATAR_GRADIENTS[hashString(jid + 'n') % AVATAR_GRADIENTS.length];
    return `<div class="avatar" style="background:linear-gradient(135deg,${g[0]},${g[1]});color:#fff;">${icon('campaign', 22)}</div>`;
  }
  const g = AVATAR_GRADIENTS[hashString(jid) % AVATAR_GRADIENTS.length];
  const init = initials(label);
  return `<div class="avatar" style="background:linear-gradient(135deg,${g[0]},${g[1]});color:#fff;">${escapeHtml(init)}</div>`;
}
function headerAvatarInline(jid, label, kind) {
  const g = AVATAR_GRADIENTS[hashString(jid) % AVATAR_GRADIENTS.length];
  els.chatAvatar.style.background = `linear-gradient(135deg,${g[0]},${g[1]})`;
  if (kind === 'group' || kind === 'community' || kind === 'newsletter') {
    const ico = kind === 'group' ? 'groups' : kind === 'community' ? 'diversity_3' : 'campaign';
    els.chatAvatar.style.color = '#fff';
    els.chatAvatar.innerHTML = icon(ico, 20);
  } else {
    els.chatAvatar.textContent = initials(label);
  }
}

// ==================== API ====================
async function api(path, opts = {}) {
  const r = await fetch(path, {
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    ...opts,
  });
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
  document.body.classList.add('chat-open');
  const contact = state.contacts.find(c => c.jid === jid);
  const label = labelForContact(contact) || formatJid(jid);
  const kind = contact?.kind || 'dm';
  els.chatName.innerHTML = escapeHtml(label) + (kind !== 'dm' ? ` <span class="kind-badge ${kind}">${kindLabel(kind)}</span>` : '');
  els.chatJid.textContent = contact?.resolved_pn ? formatJid(contact.resolved_pn) : formatJid(jid);
  headerAvatarInline(jid, label, kind);
  showView('chat');
  state.messages = await api(`/api/chats/${encodeURIComponent(jid)}/messages?limit=60`);
  if (state.messages.length < 60) state.hasMoreOlder = false;
  renderMessages();
  await api(`/api/chats/${encodeURIComponent(jid)}/read`, { method: 'POST' }).catch(() => {});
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

function renderMessages(preserveScroll) {
  const active = state.contacts.find(c => c.jid === state.activeJid);
  const isGroup = active && (active.kind === 'group' || active.kind === 'community');
  const msgById = new Map(state.messages.map(m => [m.id, m]));
  const groups = [];
  let lastDay = null;
  for (const m of state.messages) {
    const day = new Date(m.ts).toDateString();
    if (day !== lastDay) {
      groups.push({ type: 'sep', ts: m.ts });
      lastDay = day;
    }
    groups.push({ type: 'msg', m });
  }
  els.messages.innerHTML = groups.map(g => {
    if (g.type === 'sep') return `<div class="date-sep"><span>${formatDateSep(g.ts)}</span></div>`;
    const m = g.m;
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
    if (isGroup && !m.from_me) {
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
        quotedBlock = `<div class="quoted"><div class="quoted-sender">${escapeHtml(qSender)}</div><div class="quoted-body">${formatWaText(escapeHtml(qPreview))}</div></div>`;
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
      ? `<div class="caption deleted-msg">🚫 Ce message a ete supprime</div>`
      : `${quotedBlock}${media}${body}`;
    const check = m.from_me && !isDeleted ? `<span class="check-read">${icon('done_all', 14)}</span>` : '';
    return `<div class="bubble-wrap ${side}" data-msg-id="${m.id}"><div class="bubble ${side}${isDeleted ? ' deleted' : ''}">${actions}${senderLine}${contentInner}<span class="time">${starIndicator}${editedLabel}${time}${check}</span>${reactionsBar}</div></div>`;
  }).join('');
  if (!preserveScroll) els.messages.scrollTop = els.messages.scrollHeight;
  bindBubbleActions();
  bindAudioPlayers(els.messages);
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
      else if (act === 'copy') navigator.clipboard.writeText(m.body || '').catch(() => {});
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
        state.messages.push(m);
        renderMessages();
        await api(`/api/chats/${encodeURIComponent(m.jid)}/read`, { method: 'POST' }).catch(() => {});
        // Reset unread locally after marking as read.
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
els.btnSend.addEventListener('click', (e) => { e.preventDefault(); doSend(); });
els.composerInput.addEventListener('input', () => {
  els.btnSend.classList.toggle('has-text', els.composerInput.value.trim().length > 0);
  const useMic = els.composerInput.value.trim().length === 0;
  const sendIcon = els.btnSend.querySelector('.ico');
  if (sendIcon && useMic !== (els.btnSend.dataset.mode === 'mic')) {
    els.btnSend.dataset.mode = useMic ? 'mic' : 'send';
    els.btnSend.innerHTML = window.icon ? window.icon(useMic ? 'mic' : 'send', 22) : sendIcon.outerHTML;
  }
});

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
  // For now only 'chats' is wired, other views show a placeholder.
  if (state.view !== 'chats') {
    alert(`Vue "${b.title}" bientot disponible.`);
    document.querySelector('.rail-btn[data-view="chats"]').classList.add('active');
    b.classList.remove('active');
    state.view = 'chats';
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
  ['btn-emoji', 'Selecteur d emoji'],
  ['btn-attach', 'Pieces jointes'],
];
for (const [id, label] of SOON_BUTTONS) {
  const el = document.getElementById(id);
  if (el) el.addEventListener('click', (e) => { e.preventDefault(); soon(label); });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!document.getElementById('forward-modal').classList.contains('hidden')) closeForwardModal();
    else if (state.replyTo) clearReply();
  }
});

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
