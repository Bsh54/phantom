// WhatsApp perso front-end. Plain JS, no framework, speaks to /api + /api/stream.

const els = {
  status: document.getElementById('status'),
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
  messages: document.getElementById('messages'),
  composer: document.getElementById('composer'),
  composerInput: document.getElementById('composer-input'),
  back: document.getElementById('back'),
  rename: document.getElementById('rename'),
};

let state = {
  status: 'idle',
  contacts: [],
  activeJid: null,
  messages: [],
  filter: '',
  kindFilter: 'all',
};

function kindLabel(k) {
  if (k === 'group') return 'Groupe';
  if (k === 'community') return 'Communauté';
  if (k === 'newsletter') return 'Chaîne';
  return '';
}

// ===== API =====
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

async function openChat(jid) {
  state.activeJid = jid;
  document.body.classList.add('chat-open');
  const contact = state.contacts.find(c => c.jid === jid);
  const label = contact?.subject || contact?.name || contact?.push_name || formatJid(jid);
  els.chatName.innerHTML = escapeHtml(label) + (contact && contact.kind !== 'dm' ? ` <span class="kind-badge ${contact.kind}">${kindLabel(contact.kind)}</span>` : '');
  els.chatJid.textContent = formatJid(jid);
  els.empty.classList.add('hidden');
  els.pair.classList.add('hidden');
  els.chat.classList.remove('hidden');
  state.messages = await api(`/api/chats/${encodeURIComponent(jid)}/messages?limit=100`);
  renderMessages();
  await api(`/api/chats/${encodeURIComponent(jid)}/read`, { method: 'POST' }).catch(() => {});
  loadContacts();
  els.composerInput.focus();
}

async function sendMessage(text) {
  if (!state.activeJid || !text.trim()) return;
  try {
    await api(`/api/chats/${encodeURIComponent(state.activeJid)}/send`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
  } catch (e) {
    alert('Envoi échoué: ' + e.message);
  }
}

// ===== Rendering =====
function initials(name) {
  if (!name) return '?';
  return name.trim().split(/\s+/).slice(0, 2).map(s => s[0]?.toUpperCase() ?? '').join('') || '?';
}

function formatJid(jid) {
  const n = jid.split('@')[0];
  if (/^\d{8,}$/.test(n)) return '+' + n;
  return n;
}

function formatTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Hier';
  return d.toLocaleDateString([], { day: '2-digit', month: '2-digit' });
}

function formatDateSep(ts) {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return 'Aujourd\'hui';
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Hier';
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

function renderList() {
  const f = state.filter.trim().toLowerCase();
  const rows = state.contacts.filter(c => {
    if (state.kindFilter !== 'all' && c.kind !== state.kindFilter) return false;
    if (!f) return true;
    const label = (c.subject || c.name || c.push_name || c.jid).toLowerCase();
    return label.includes(f);
  });
  els.chatList.innerHTML = rows.map(c => {
    const label = c.subject || c.name || c.push_name || formatJid(c.jid);
    const active = c.jid === state.activeJid ? ' active' : '';
    const badge = c.unread > 0 ? `<div class="row-badge">${c.unread}</div>` : '';
    const kindBadge = c.kind && c.kind !== 'dm' ? `<span class="kind-badge ${c.kind}">${kindLabel(c.kind)}</span>` : '';
    const avatarIcon = c.kind === 'group' ? '👥' : c.kind === 'community' ? '🏛' : c.kind === 'newsletter' ? '📣' : initials(label);
    return `
      <div class="chat-row${active}" data-jid="${c.jid}">
        <div class="avatar">${avatarIcon}</div>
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
  }).join('') || '<div class="row-preview" style="padding:14px;">Aucun chat correspondant.</div>';
  for (const el of els.chatList.querySelectorAll('.chat-row')) {
    el.addEventListener('click', () => openChat(el.dataset.jid));
  }
}

function renderMessages() {
  const active = state.contacts.find(c => c.jid === state.activeJid);
  const isGroup = active && (active.kind === 'group' || active.kind === 'community');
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
      media = `<img src="/${m.media_path.replace(/\\/g, '/')}" alt="">`;
    } else if (m.media_path && m.media_kind === 'audio') {
      media = `<audio src="/${m.media_path.replace(/\\/g, '/')}" controls></audio>`;
    } else if (m.media_path && m.media_kind === 'video') {
      media = `<video src="/${m.media_path.replace(/\\/g, '/')}" controls></video>`;
    } else if (m.media_kind) {
      media = `<div class="media-fallback">[${m.media_kind}]</div>`;
    }
    const body = m.body ? `<div class="caption">${escapeHtml(m.body)}</div>` : '';
    const time = new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    // Show sender name in groups / communities so the thread is readable.
    let senderLine = '';
    if (isGroup && !m.from_me) {
      const sender = m.participant_name || (m.participant ? formatJid(m.participant) : 'Inconnu');
      senderLine = `<div class="participant">${escapeHtml(sender)}</div>`;
    }
    return `<div class="bubble-wrap ${side}"><div class="bubble ${side}">${senderLine}${media}${body}<span class="time">${time}</span></div></div>`;
  }).join('');
  els.messages.scrollTop = els.messages.scrollHeight;
}

function escapeHtml(s) {
  if (!s) return '';
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function setStatus(status) {
  state.status = status;
  const labels = {
    idle: '...',
    connecting: 'connexion...',
    connected: 'en ligne',
    disconnected: 'déconnecté',
    logged_out: 'session fermée',
  };
  els.status.textContent = labels[status] || status;
  els.status.className = 'status status-' + status;
  if (status !== 'connected' && !state.activeJid) {
    els.empty.classList.add('hidden');
    els.pair.classList.remove('hidden');
  } else if (status === 'connected' && !state.activeJid) {
    els.pair.classList.add('hidden');
    els.empty.classList.remove('hidden');
  }
}

function showQr(dataUrl) {
  els.pair.classList.remove('hidden');
  els.empty.classList.add('hidden');
  els.code.classList.add('hidden');
  els.qr.innerHTML = dataUrl ? `<img src="${dataUrl}" alt="QR code">` : '';
}

function showCode(code) {
  els.pair.classList.remove('hidden');
  els.empty.classList.add('hidden');
  els.qr.innerHTML = '';
  els.code.classList.remove('hidden');
  const nice = code.length === 8 ? code.slice(0, 4) + '-' + code.slice(4) : code;
  els.code.textContent = nice;
}

// ===== WebSocket =====
function connectWs() {
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/stream');
  ws.onmessage = async (ev) => {
    const data = JSON.parse(ev.data);
    if (data.type === 'status') setStatus(data.status);
    else if (data.type === 'qr') showQr(data.dataUrl || data.qr);
    else if (data.type === 'code') showCode(data.code);
    else if (data.type === 'message') {
      const m = data.message;
      // Update list
      await loadContacts();
      // If the open chat matches, append
      if (m.jid === state.activeJid) {
        state.messages.push(m);
        renderMessages();
        await api(`/api/chats/${encodeURIComponent(m.jid)}/read`, { method: 'POST' }).catch(() => {});
      }
    }
  };
  ws.onclose = () => setTimeout(connectWs, 2000);
}

// ===== Events =====
els.composer.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = els.composerInput.value;
  if (!text.trim()) return;
  els.composerInput.value = '';
  await sendMessage(text);
});

els.search.addEventListener('input', () => {
  state.filter = els.search.value;
  renderList();
});

els.tabs.addEventListener('click', (e) => {
  const t = e.target.closest('.tab');
  if (!t) return;
  for (const b of els.tabs.querySelectorAll('.tab')) b.classList.remove('active');
  t.classList.add('active');
  state.kindFilter = t.dataset.filter;
  renderList();
});

els.back.addEventListener('click', () => {
  state.activeJid = null;
  document.body.classList.remove('chat-open');
  els.chat.classList.add('hidden');
  els.empty.classList.remove('hidden');
  renderList();
});

els.rename.addEventListener('click', async () => {
  if (!state.activeJid) return;
  const current = state.contacts.find(c => c.jid === state.activeJid);
  const newName = prompt('Nouveau nom pour ce contact:', current?.name || '');
  if (newName === null) return;
  await api(`/api/chats/${encodeURIComponent(state.activeJid)}/name`, {
    method: 'POST',
    body: JSON.stringify({ name: newName.trim() }),
  });
  await loadContacts();
  els.chatName.textContent = newName.trim() || formatJid(state.activeJid);
});

// ===== Boot =====
(async () => {
  try {
    const h = await api('/api/connect');
    setStatus(h.status);
    if (h.qr) showQr(h.qr);
    if (h.code) showCode(h.code);
  } catch { /* server might not be fully booted yet */ }
  await loadContacts();
  connectWs();
})();
