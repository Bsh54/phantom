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
  btnSummary: document.getElementById('btn-summary'),
  summaryView: document.getElementById('summary-view'),
  summaryBack: document.getElementById('summary-back'),
  summaryAvatar: document.getElementById('summary-avatar'),
  summaryChatName: document.getElementById('summary-chat-name'),
  summaryChatSub: document.getElementById('summary-chat-sub'),
  summaryStatus: document.getElementById('summary-status'),
  summaryList: document.getElementById('summary-list'),
  summaryRun: document.getElementById('summary-run'),
  messages: document.getElementById('messages'),
  composer: document.getElementById('composer'),
  composerInput: document.getElementById('composer-input'),
  btnSend: document.getElementById('btn-send'),
  back: document.getElementById('back'),
  rename: document.getElementById('rename'),
  meAvatar: document.getElementById('me-avatar'),
  railNav: document.getElementById('rail-nav'),
  onboarding: document.getElementById('onboarding'),
  obLoading: document.getElementById('ob-loading'),
  obSelect: document.getElementById('ob-select'),
  obList: document.getElementById('ob-list'),
  obSearch: document.getElementById('ob-search'),
  obCount: document.getElementById('ob-count'),
  obContinue: document.getElementById('ob-continue'),
  obModal: document.getElementById('ob-modal'),
  obModalStep: document.getElementById('ob-modal-step'),
  obModalName: document.getElementById('ob-modal-name'),
  obChoiceFull: document.getElementById('ob-choice-full'),
  obChoiceNow: document.getElementById('ob-choice-now'),
  obBack: document.getElementById('ob-back'),
  obModalCancel: document.getElementById('ob-modal-cancel'),
  obAi: document.getElementById('ob-ai'),
  obAiEndpoint: document.getElementById('ob-ai-endpoint'),
  obAiModel: document.getElementById('ob-ai-model'),
  obAiKey: document.getElementById('ob-ai-key'),
  obAiProvider: document.getElementById('ob-ai-provider'),
  obAiSave: document.getElementById('ob-ai-save'),
  obAiSkip: document.getElementById('ob-ai-skip'),
  apiView: document.getElementById('api-view'),
  apiKeyName: document.getElementById('api-key-name'),
  apiKeyCreate: document.getElementById('api-key-create'),
  apiKeyList: document.getElementById('api-key-list'),
  apiAiEndpoint: document.getElementById('api-ai-endpoint'),
  apiAiModel: document.getElementById('api-ai-model'),
  apiAiKey: document.getElementById('api-ai-key'),
  apiAiProvider: document.getElementById('api-ai-provider'),
  apiAiSave: document.getElementById('api-ai-save'),
  apiAiStatus: document.getElementById('api-ai-status'),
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
  onboarding: {
    done: false,
    loading: false,
    catalog: null,
    selected: new Map(),
    queue: [],
    index: 0,
    modes: {},
    addMode: false,
    watchedSet: new Set(),
  },
  apiKeys: [],
  aiConfig: { provider: 'openai_responses', endpoint: '', model: '', api_key: '', updated_at: null },
  aiAssistantKey: '',
  summaryJid: null,
  summaries: [],
  summaryBusy: false,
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
  const inside = escapeHtml(initials(label));
  const avatarUrl = `/api/chats/${encodeURIComponent(jid)}/avatar`;
  return `<div class="avatar" style="background:linear-gradient(135deg,${g[0]},${g[1]});color:#fff;"><span class="avatar-fallback">${inside}</span><img class="avatar-img" src="${avatarUrl}" alt="" loading="lazy" onerror="this.remove()"></div>`;
}

function headerAvatarInline(jid, label, kind) {
  const seed = kind === 'community' ? jid + 'c'
    : kind === 'newsletter' ? jid + 'n'
    : jid;
  const g = AVATAR_GRADIENTS[hashString(seed) % AVATAR_GRADIENTS.length];
  els.chatAvatar.style.background = `linear-gradient(135deg,${g[0]},${g[1]})`;
  const inside = escapeHtml(initials(label));
  els.chatAvatar.style.color = '#fff';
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
  // Après onboarding : uniquement les conversations choisies (celles suivies).
  state.contacts = await api(state.onboarding.done ? '/api/chats?watched=1' : '/api/chats');
  renderList();
}

function showView(view) {
  // Mutually-exclusive main-area views: 'empty' | 'pair' | 'chat' | 'onboarding' | 'api'.
  // Each one has its own display rule via its class; we just toggle .hidden.
  const map = {
    empty: els.empty,
    pair: els.pair,
    chat: els.chat,
    onboarding: els.onboarding,
    api: els.apiView,
    summary: els.summaryView,
  };
  for (const [k, node] of Object.entries(map)) {
    if (!node) continue;
    if (k === view) node.classList.remove('hidden');
    else node.classList.add('hidden');
  }
  document.body.classList.toggle('onboarding', view === 'onboarding');
}

// ==================== Onboarding (après connexion) ====================
// 1. loading le temps de récupérer communautés + groupes
// 2. sélection des groupes/communautés
// 3. popup par conversation : historique complet | à partir de maintenant
async function afterConnected() {
  if (state.onboarding.loading) return;
  state.onboarding.loading = true;
  try {
    const st = await api('/api/onboarding/state');
    if (st.completed) {
      state.onboarding.done = true;
      document.body.classList.remove('onboarding');
      await loadContacts();
      if (!state.activeJid) showView('empty');
      return;
    }
    state.onboarding.done = false;
    await startOnboarding();
  } catch (e) {
    console.warn('onboarding check failed', e);
    showOnboardingLoading();
  } finally {
    state.onboarding.loading = false;
  }
}

function showOnboardingLoading() {
  showView('onboarding');
  els.obLoading.classList.remove('hidden');
  els.obSelect.classList.add('hidden');
  els.obModal.classList.add('hidden');
  if (els.obAi) els.obAi.classList.add('hidden');
}

async function startOnboarding(opts = {}) {
  const addMode = Boolean(opts && opts.addMode);
  state.onboarding.addMode = addMode;
  state.onboarding.watchedSet = new Set();
  if (els.obBack) els.obBack.classList.toggle('hidden', !addMode);
  if (els.obModalCancel) els.obModalCancel.classList.toggle('hidden', !addMode);
  showOnboardingLoading();
  // Réinitialise les textes (au cas où un essai précédent a échoué)
  const h2 = els.obLoading.querySelector('h2');
  const p = els.obLoading.querySelector('p');
  if (h2) h2.textContent = addMode ? 'Ajouter des groupes' : 'Connexion réussie !';
  if (p) p.textContent = 'Récupération de tes communautés et de tes groupes...';
  const oldRetry = document.getElementById('ob-retry');
  if (oldRetry) oldRetry.remove();
  try {
    const catalog = await api('/api/onboarding/catalog');
    state.onboarding.catalog = catalog;
    state.onboarding.selected = new Map();
    state.onboarding.queue = [];
    state.onboarding.index = 0;
    state.onboarding.modes = {};
    // Mode "ajouter des groupes" : on pré-coche les conversations déjà suivies.
    if (addMode) {
      try {
        const st = await api('/api/onboarding/state');
        const watched = new Set((st.watched || []).map((w) => w.jid));
        state.onboarding.watchedSet = watched;
        for (const c of catalog.communities || []) {
          for (const g of c.groups || []) if (watched.has(g.jid)) state.onboarding.selected.set(g.jid, g);
        }
        for (const g of catalog.groups || []) if (watched.has(g.jid)) state.onboarding.selected.set(g.jid, g);
      } catch { /* ignore */ }
    }
    if (els.obSearch) els.obSearch.value = '';
    const obTitle = document.getElementById('ob-title');
    const obSub = document.getElementById('ob-subtitle');
    if (obTitle) obTitle.textContent = addMode ? 'Ajouter des groupes' : 'Que veux-tu suivre ?';
    if (obSub) obSub.textContent = addMode
      ? 'Choisis les nouveaux groupes à ajouter. Ceux déjà suivis sont grisés.'
      : 'Choisis les groupes et communautés dans lesquels Phantom doit travailler.';
    renderOnboardingList();
    els.obLoading.classList.add('hidden');
    els.obSelect.classList.remove('hidden');
    updateObCount();
  } catch (e) {
    if (p) p.textContent = 'Impossible de récupérer tes groupes : ' + e.message;
    if (!document.getElementById('ob-retry')) {
      const btn = document.createElement('button');
      btn.id = 'ob-retry';
      btn.type = 'button';
      btn.className = 'btn-primary ob-retry';
      btn.textContent = 'Réessayer';
      btn.addEventListener('click', () => { btn.remove(); startOnboarding(opts); });
      els.obLoading.appendChild(btn);
    }
  }
}

function findObItem(jid) {
  const cat = state.onboarding.catalog;
  if (!cat) return { jid, name: jid, kind: 'group' };
  for (const c of cat.communities || []) {
    const g = (c.groups || []).find(x => x.jid === jid);
    if (g) return g;
  }
  const g = (cat.groups || []).find(x => x.jid === jid);
  return g || { jid, name: jid, kind: 'group' };
}

function newSelectedCount() {
  const o = state.onboarding;
  if (!o.addMode) return o.selected.size;
  let n = 0;
  for (const jid of o.selected.keys()) if (!o.watchedSet.has(jid)) n += 1;
  return n;
}

function updateObCount() {
  const o = state.onboarding;
  const n = newSelectedCount();
  els.obCount.textContent = n === 0
    ? (o.addMode ? 'Aucun nouveau groupe sélectionné' : 'Aucun sélectionné')
    : `${n} sélectionné${n > 1 ? 's' : ''}`;
  els.obContinue.disabled = n === 0;
  els.obContinue.textContent = n
    ? (o.addMode ? `Ajouter (${n})` : `Continuer (${n})`)
    : (o.addMode ? 'Ajouter' : 'Continuer');
}

function renderOnboardingList() {
  const cat = state.onboarding.catalog;
  if (!cat) return;
  const sel = state.onboarding.selected;
  const q = (els.obSearch?.value || '').trim().toLowerCase();
  const match = (name) => !q || String(name || '').toLowerCase().includes(q);
  const watchedSet = state.onboarding.addMode ? state.onboarding.watchedSet : new Set();

  const commHtml = (c) => {
    const kids = (c.groups || []);
    const visibleKids = kids.filter(g => match(g.name) || match(c.name));
    if (q && !match(c.name) && visibleKids.length === 0) return '';
    const selectableKids = kids.filter(g => !watchedSet.has(g.jid));
    const selKids = kids.filter(g => sel.has(g.jid)).length;
    const allSel = selectableKids.length > 0 && selectableKids.every(g => sel.has(g.jid));
    const someSel = !allSel && selectableKids.some(g => sel.has(g.jid));
    const rows = visibleKids.map(g => {
      const watched = watchedSet.has(g.jid);
      const checked = (sel.has(g.jid) || watched) ? ' checked' : '';
      const disabled = watched ? ' disabled' : '';
      return `
        <label class="ob-row ob-row-child${watched ? ' is-watched' : ''}">
          <input type="checkbox" class="ob-check" data-jid="${escapeHtml(g.jid)}"${checked}${disabled} />
          <span class="ob-avatar">${escapeHtml(initials(g.name))}</span>
          <span class="ob-row-text">
            <span class="ob-name">${escapeHtml(g.name)}</span>
            <span class="ob-meta">${g.announce ? 'Groupe annonce' : 'Groupe'}${g.size ? ' · ' + g.size + ' membres' : ''}${watched ? ' · déjà suivi' : ''}</span>
          </span>
        </label>`;
    }).join('');
    const commDisabled = selectableKids.length === 0;
    const commChecked = commDisabled || allSel;
    return `
      <div class="ob-item">
        <label class="ob-row ob-row-parent">
          <input type="checkbox" class="ob-check ob-comm-check" data-community="${escapeHtml(c.jid)}"${commChecked ? ' checked' : ''}${someSel ? ' data-indeterminate="1"' : ''}${commDisabled ? ' disabled' : ''} />
          <span class="ob-avatar community">${escapeHtml(initials(c.name))}</span>
          <span class="ob-row-text">
            <span class="ob-name">${escapeHtml(c.name)}</span>
            <span class="ob-meta">Communaute · ${kids.length} groupe${kids.length > 1 ? 's' : ''}</span>
          </span>
          <span class="ob-tag">${selKids}/${kids.length}</span>
        </label>
        <div class="ob-children">${rows || '<div class="ob-empty">Aucun groupe</div>'}</div>
      </div>`;
  };

  const communities = (cat.communities || []).map(commHtml).filter(Boolean);
  const groups = (cat.groups || []).filter(g => match(g.name)).map(g => {
    const watched = watchedSet.has(g.jid);
    const checked = (sel.has(g.jid) || watched) ? ' checked' : '';
    const disabled = watched ? ' disabled' : '';
    return `
      <label class="ob-row${watched ? ' is-watched' : ''}">
        <input type="checkbox" class="ob-check" data-jid="${escapeHtml(g.jid)}"${checked}${disabled} />
        <span class="ob-avatar">${escapeHtml(initials(g.name))}</span>
        <span class="ob-row-text">
          <span class="ob-name">${escapeHtml(g.name)}</span>
          <span class="ob-meta">Groupe${g.size ? ' · ' + g.size + ' membres' : ''}${watched ? ' · déjà suivi' : ''}</span>
        </span>
      </label>`;
  }).join('');

  let html = '';
  if (communities.length) {
    html += `<div><div class="ob-section-title">Communautes</div>${communities.join('')}</div>`;
  }
  if (groups) {
    html += `<div><div class="ob-section-title">Groupes</div><div class="ob-item">${groups}</div></div>`;
  }
  if (!html) {
    html = '<div class="ob-empty">Aucun groupe ou communaute trouve' + (q ? ' pour « ' + escapeHtml(q) + ' »' : '') + '.</div>';
  }
  els.obList.innerHTML = html;

  for (const cb of els.obList.querySelectorAll('.ob-comm-check[data-indeterminate="1"]')) {
    cb.indeterminate = true;
  }
  for (const cb of els.obList.querySelectorAll('input.ob-check[data-jid]')) {
    cb.addEventListener('change', () => {
      const jid = cb.dataset.jid;
      if (cb.checked) sel.set(jid, findObItem(jid));
      else sel.delete(jid);
      renderOnboardingList();
      updateObCount();
    });
  }
  for (const cb of els.obList.querySelectorAll('.ob-comm-check')) {
    cb.addEventListener('change', () => {
      const comm = (state.onboarding.catalog.communities || []).find(c => c.jid === cb.dataset.community);
      if (!comm) return;
      const wSet = state.onboarding.addMode ? state.onboarding.watchedSet : new Set();
      for (const g of comm.groups || []) {
        if (wSet.has(g.jid)) continue;
        if (cb.checked) sel.set(g.jid, g);
        else sel.delete(g.jid);
      }
      renderOnboardingList();
      updateObCount();
    });
  }
}

function showObModal() {
  const o = state.onboarding;
  const cur = o.queue[o.index];
  if (!cur) return finishOnboarding();
  els.obModalStep.textContent = `${o.index + 1} / ${o.queue.length}`;
  els.obModalName.textContent = cur.name;
  els.obModal.classList.remove('hidden');
}

function answerObMode(mode) {
  const o = state.onboarding;
  const cur = o.queue[o.index];
  if (!cur) return;
  o.modes[cur.jid] = mode; // 'full' | 'now'
  o.index += 1;
  if (o.index < o.queue.length) showObModal();
  else if (o.addMode) finishOnboarding();          // ajout plus tard : pas de re-popup IA
  else showObAiModal();                             // onboarding : popup configuration IA
}

// ==================== Popup configuration IA ====================
const AI_DEFAULT_ENDPOINTS = {
  openai_responses: 'https://api.openai.com/v1/responses',
  openai_chat: 'https://api.openai.com/v1/chat/completions',
  anthropic: 'https://api.anthropic.com/v1/messages',
};

function bindProviderAutofill(providerEl, endpointEl) {
  if (!providerEl || !endpointEl) return;
  providerEl.addEventListener('change', () => {
    const next = AI_DEFAULT_ENDPOINTS[providerEl.value];
    if (!next) return;
    const cur = (endpointEl.value || '').trim();
    const isDefault = !cur || Object.values(AI_DEFAULT_ENDPOINTS).includes(cur);
    if (isDefault) endpointEl.value = next;
  });
}

async function loadAiConfig() {
  try { state.aiConfig = await api('/api/ai-config'); } catch { /* ignore */ }
}

function showObAiModal() {
  const o = state.onboarding;
  els.obModal.classList.add('hidden');
  const cfg = state.aiConfig || {};
  if (els.obAiProvider) els.obAiProvider.value = cfg.provider || 'openai_responses';
  if (els.obAiEndpoint) els.obAiEndpoint.value = cfg.endpoint || AI_DEFAULT_ENDPOINTS[els.obAiProvider?.value] || '';
  if (els.obAiModel) els.obAiModel.value = cfg.model || '';
  if (els.obAiKey) els.obAiKey.value = cfg.api_key || '';
  if (els.obAi) els.obAi.classList.remove('hidden');
}

async function saveObAiAndFinish() {
  const provider = els.obAiProvider?.value || 'openai_responses';
  const endpoint = (els.obAiEndpoint?.value || '').trim();
  const model = (els.obAiModel?.value || '').trim();
  const api_key = (els.obAiKey?.value || '').trim();
  try {
    state.aiConfig = await api('/api/ai-config', { method: 'POST', body: JSON.stringify({ provider, endpoint, model, api_key }) });
  } catch (e) {
    toast('Erreur config IA: ' + e.message, 'error');
  }
  // Clé API Phantom dédiée à l'assistant IA (créée une seule fois).
  try {
    let keys = await api('/api/keys');
    if (!keys.some((k) => k.name === 'Assistant IA')) {
      await api('/api/keys', { method: 'POST', body: JSON.stringify({ name: 'Assistant IA' }) });
      keys = await api('/api/keys');
    }
    state.apiKeys = keys;
    const aiKey = keys.find((k) => k.name === 'Assistant IA');
    if (aiKey) state.aiAssistantKey = aiKey.key;
  } catch { /* ignore */ }
  if (els.obAi) els.obAi.classList.add('hidden');
  await finishOnboarding();
}

function cancelOnboardingAdd() {
  const o = state.onboarding;
  o.addMode = false;
  o.queue = [];
  o.index = 0;
  o.modes = {};
  els.obModal.classList.add('hidden');
  if (els.obAi) els.obAi.classList.add('hidden');
  els.obSelect.classList.add('hidden');
  els.obLoading.classList.add('hidden');
  if (els.railNav) {
    for (const b of els.railNav.querySelectorAll('.rail-btn')) b.classList.toggle('active', b.dataset.view === 'chats');
  }
  if (state.activeJid) showView('chat');
  else showView('empty');
}

if (els.obBack) els.obBack.addEventListener('click', cancelOnboardingAdd);
if (els.obModalCancel) els.obModalCancel.addEventListener('click', cancelOnboardingAdd);
if (els.obAiSave) els.obAiSave.addEventListener('click', saveObAiAndFinish);
if (els.obAiSkip) els.obAiSkip.addEventListener('click', () => {
  if (els.obAi) els.obAi.classList.add('hidden');
  finishOnboarding();
});

async function finishOnboarding() {
  const o = state.onboarding;
  els.obModal.classList.add('hidden');
  els.obSelect.classList.add('hidden');
  if (els.obAi) els.obAi.classList.add('hidden');
  els.obLoading.classList.remove('hidden');
  const h2 = els.obLoading.querySelector('h2');
  const p = els.obLoading.querySelector('p');
  if (h2) h2.textContent = "C'est parti !";
  if (p) p.textContent = 'Enregistrement de tes choix...';
  const chats = o.queue.map(c => ({
    jid: c.jid,
    name: c.name,
    kind: c.kind || 'group',
    historyMode: o.modes[c.jid] || 'now',
  }));
  try {
    const addMode = o.addMode;
    await api('/api/onboarding/complete', { method: 'POST', body: JSON.stringify({ chats }) });
    o.done = true;
    o.addMode = false;
    showView('empty');
    await loadContacts();
    const fullCount = chats.filter(c => c.historyMode === 'full').length;
    toast(
      (addMode
        ? `Phantom suit maintenant ${chats.length} nouveau${chats.length > 1 ? 'x' : ''} groupe${chats.length > 1 ? 's' : ''} en plus.`
        : `Phantom suit maintenant ${chats.length} conversation${chats.length > 1 ? 's' : ''}.`) +
      (fullCount ? ` Historique complet en cours pour ${fullCount}.` : '') +
      (state.aiAssistantKey ? ` Cle API de l'assistant IA : ${state.aiAssistantKey}` : ''),
      'success',
    );
  } catch (e) {
    toast('Erreur: ' + e.message, 'error');
    els.obLoading.classList.add('hidden');
    els.obModal.classList.remove('hidden');
    o.index = Math.max(0, o.queue.length - 1);
  }
}

if (els.obSearch) els.obSearch.addEventListener('input', renderOnboardingList);
if (els.obContinue) els.obContinue.addEventListener('click', () => {
  const o = state.onboarding;
  const sel = o.selected;
  const cat = o.catalog;
  if (!sel.size || !cat) return;
  const isNew = (jid) => !o.addMode || !o.watchedSet.has(jid);
  const items = [];
  for (const c of cat.communities || []) {
    for (const g of c.groups || []) if (sel.has(g.jid) && isNew(g.jid)) items.push({ jid: g.jid, name: g.name, kind: g.kind || 'community' });
  }
  for (const g of cat.groups || []) if (sel.has(g.jid) && isNew(g.jid)) items.push({ jid: g.jid, name: g.name, kind: 'group' });
  if (!items.length) return;
  o.queue = items;
  o.index = 0;
  o.modes = {};
  showObModal();
});
if (els.obChoiceFull) els.obChoiceFull.addEventListener('click', () => answerObMode('full'));
if (els.obChoiceNow) els.obChoiceNow.addEventListener('click', () => answerObMode('now'));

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
    // Skip "ghost" messages (no body, no media, no quote, no deletion, no
    // reactions). Typically WA community announcements / protocol messages
    // that Baileys did not decode. Showing them as bubbles is noise. If
    // after skipping the chat is empty, we fall back to a chat-empty state.
    const hasReactions = Array.isArray(m.reactions) && m.reactions.length > 0;
    const hasContent = m.body || m.media_kind || m.media_path || m.quoted_id || m.deleted_at || hasReactions;
    if (!hasContent) continue;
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

  // If everything got filtered out (all messages were unsupported / ghost),
  // show a chat-level empty state instead of a truly blank area.
  const msgCount = items.filter((i) => i.type === 'msg').length;
  if (msgCount === 0) {
    els.messages.innerHTML = `
      <div class="chat-empty">
        <div class="chat-empty-icon">${window.icon ? window.icon('chat', 56) : ''}</div>
        <div class="chat-empty-title">Rien a afficher</div>
        <div class="chat-empty-sub">Aucun message lisible dans cette conversation.<br>Essaie de rapatrier l'historique depuis le menu de la discussion.</div>
      </div>
    `;
    updateScrollToBottomVisibility();
    return;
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
      : `${quotedBlock}${media}${body}`;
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
  // Not connected -> only the link screen (QR / pairing code), no sidebar/rail.
  document.body.classList.toggle('not-connected', status !== 'connected');
  const labels = {
    idle: 'En attente',
    connecting: 'Connexion...',
    connected: 'Stealth actif',
    disconnected: 'Deconnecte',
    logged_out: 'Session fermee',
  };
  els.status.textContent = labels[status] || status;
  if (els.statusPill) els.statusPill.className = 'status-pill status-' + status;
  if (state.activeJid) return;
  if (status === 'connected') {
    // Si l'onboarding n'est pas encore fait, afterConnected() prend le relais.
    if (!state.onboarding.done) return;
    showView('empty');
  } else {
    state.onboarding.done = false;
    showView('pair');
  }
}

function showQr(dataUrl) {
  // Transient reconnects can re-emit a QR event; do not flip a connected
  // session away from the chat view just because a stale ref arrives.
  if (state.status === 'connected') return;
  if (!state.activeJid) showView('pair');
  els.code.classList.add('hidden');
  // Only render if we actually got a data: URL. Guard against raw QR strings.
  if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
    els.qr.innerHTML = `<img src="${dataUrl}" alt="QR code" class="qr-img">`;
  } else {
    els.qr.innerHTML = '<div class="qr-placeholder">QR en cours de generation...<br>Patiente quelques secondes.</div>';
  }
}

function showCode(code) {
  if (state.status === 'connected') return;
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
    if (data.type === 'status') {
      const was = state.status;
      setStatus(data.status);
      if (data.status === 'connected' && was !== 'connected') afterConnected();
    }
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
      // Chunk d'historique (bootstrap léger / RECENT / ON_DEMAND). Pas de toast
      // ni de barre : on rafraîchit juste la liste et le chat ouvert.
      if (state.onboarding.done && (data.messages > 0 || data.chats > 0)) {
        loadContacts().catch(() => {});
        if (state.activeJid) {
          const limit = Math.max(60, state.messages.length);
          api(`/api/chats/${encodeURIComponent(state.activeJid)}/messages?limit=${limit}`)
            .then((rows) => { state.messages = rows; renderMessages(true); })
            .catch(() => {});
        }
      }
    }
    else if (data.type === 'backfill') {
      // Historique complet (ON_DEMAND) en cours : rafraîchit le chat ouvert.
      if (state.onboarding.done && state.activeJid) {
        const limit = Math.max(60, state.messages.length);
        api(`/api/chats/${encodeURIComponent(state.activeJid)}/messages?limit=${limit}`)
          .then((rows) => { state.messages = rows; renderMessages(true); })
          .catch(() => {});
      }
    }
    else if (data.type === 'backfill-snapshot') {
      // Barre de progression supprimée (onboarding) : rien à afficher.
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
    else if (data.type === 'summary') {
      // Résumé généré (manuel ou auto) : rafraîchit la vue résumés si ouverte, sinon prévient.
      const inSummaryView = els.summaryView && !els.summaryView.classList.contains('hidden');
      if (inSummaryView && data.jid && data.jid === state.summaryJid) {
        loadSummaries(state.summaryJid).catch(() => {});
      } else if (data.jid && data.jid === state.activeJid) {
        toast('Nouveau résumé disponible pour ce groupe.', 'info');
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

// ==================== Résumé IA (vue dédiée) ====================
function fmtSummaryDate(ts) {
  try {
    return new Date(ts).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch { return ''; }
}

function fmtSummaryRange(fromTs, toTs) {
  const f = (t) => { try { return new Date(t).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
  if (!fromTs && !toTs) return '';
  if (!fromTs) return `Jusqu'au ${f(toTs)}`;
  return `Messages du ${f(fromTs)} au ${f(toTs)}`;
}

function summaryToHtml(text) {
  return escapeHtml(String(text || ''))
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/^#{1,3}\s*(.+)$/gm, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}

function setSummaryStatus(html, cls) {
  if (!els.summaryStatus) return;
  if (!html) { els.summaryStatus.classList.add('hidden'); els.summaryStatus.innerHTML = ''; return; }
  els.summaryStatus.className = 'summary-status' + (cls ? ' ' + cls : '');
  els.summaryStatus.innerHTML = html;
}

function renderSummaryList() {
  if (!els.summaryList) return;
  const items = state.summaries || [];
  if (!items.length) {
    els.summaryList.innerHTML = '<div class="sum-empty"><strong>Aucun résumé pour ce groupe pour l\'instant.</strong><br>Clique sur « Résumer maintenant » pour lancer le premier.</div>';
    return;
  }
  els.summaryList.innerHTML = items.map((s, i) => `
    <article class="sum-card${i === 0 ? ' is-latest' : ''}">
      <header class="sum-card-head">
        <div class="sum-card-date"><i data-icon="schedule" data-size="14"></i> ${escapeHtml(fmtSummaryDate(s.created_at))}</div>
        <div class="sum-card-tags">
          ${i === 0 ? '<span class="sum-badge">Dernier</span>' : ''}
          ${s.model ? `<span class="sum-model">${escapeHtml(s.model)}</span>` : ''}
        </div>
      </header>
      <div class="sum-card-meta">${escapeHtml(fmtSummaryRange(s.from_ts, s.to_ts))}</div>
      <div class="sum-card-body">${summaryToHtml(s.summary)}</div>
    </article>`).join('');
  if (window.hydrateIcons) window.hydrateIcons(els.summaryList);
}

async function loadSummaries(jid) {
  try {
    const data = await api(`/api/summaries?jid=${encodeURIComponent(jid)}&limit=50`);
    if (state.summaryJid !== jid) return;
    state.summaries = data.items || [];
    renderSummaryList();
  } catch (e) {
    if (state.summaryJid === jid) {
      els.summaryList.innerHTML = `<div class="sum-empty">Impossible de charger les résumés : ${escapeHtml(e.message)}</div>`;
    }
  }
}

function summaryContacts() {
  return state.contacts || [];
}

function fillSummaryHeader(jid) {
  const contact = summaryContacts().find((c) => c.jid === jid);
  const name = labelForContact(contact) || formatJid(jid);
  if (els.summaryChatName) els.summaryChatName.textContent = 'Résumés IA';
  if (els.summaryChatSub) els.summaryChatSub.innerHTML = escapeHtml(name) + ` <span class="kind-badge group">Résumés du groupe</span>`;
  if (els.summaryAvatar) {
    els.summaryAvatar.innerHTML = `<span class="avatar-fallback">${escapeHtml(initials(name))}</span>`;
    try {
      const g = AVATAR_GRADIENTS[hashString(jid) % AVATAR_GRADIENTS.length];
      if (g) { els.summaryAvatar.style.background = `linear-gradient(135deg,${g[0]},${g[1]})`; els.summaryAvatar.style.color = '#fff'; }
    } catch { /* ignore */ }
  }
}

async function openSummaryView(jid, opts = {}) {
  if (!jid) return;
  state.summaryJid = jid;
  state.summaries = [];
  fillSummaryHeader(jid);
  setSummaryStatus('');
  if (els.summaryList) els.summaryList.innerHTML = '<div class="sum-empty">Chargement…</div>';
  showView('summary');
  await loadSummaries(jid);
  if (opts.run) await runSummaryNow();
}

async function runSummaryNow() {
  const jid = state.summaryJid;
  if (!jid || state.summaryBusy) return;
  state.summaryBusy = true;
  if (els.summaryRun) { els.summaryRun.disabled = true; els.summaryRun.textContent = 'Résumé en cours…'; }
  setSummaryStatus('<span class="summary-spinner"></span> Analyse des nouveaux messages et génération du résumé…');
  try {
    const res = await api('/api/summaries/run', { method: 'POST', body: JSON.stringify({ jid }) });
    if (state.summaryJid !== jid) return;
    if (!res.ok) {
      setSummaryStatus(escapeHtml(res.error || 'Erreur'), 'is-error');
      return;
    }
    const it = (res.results || [])[0];
    if (it && it.ok && it.summary) {
      setSummaryStatus(escapeHtml(`Résumé généré (${it.messages} message${it.messages > 1 ? 's' : ''}).`), 'is-info');
      await loadSummaries(jid);
      toast('Résumé généré.', 'success');
    } else if (it && it.skipped) {
      setSummaryStatus('Aucun nouveau message à résumer depuis le dernier résumé.', 'is-info');
    } else {
      setSummaryStatus(escapeHtml((it && it.error) || res.error || 'Erreur'), 'is-error');
      toast('Résumé : ' + ((it && it.error) || res.error || 'erreur'), 'error');
    }
  } catch (e) {
    if (state.summaryJid === jid) setSummaryStatus(escapeHtml(e.message), 'is-error');
    toast('Erreur résumé : ' + e.message, 'error');
  } finally {
    state.summaryBusy = false;
    if (els.summaryRun) { els.summaryRun.disabled = false; els.summaryRun.textContent = 'Résumer maintenant'; }
  }
}

if (els.btnSummary) els.btnSummary.addEventListener('click', () => {
  if (state.activeJid) openSummaryView(state.activeJid, { run: true });
});
if (els.summaryRun) els.summaryRun.addEventListener('click', () => runSummaryNow());
if (els.summaryBack) els.summaryBack.addEventListener('click', () => {
  if (state.activeJid) showView('chat'); else showView('empty');
});

// ==================== API keys ====================
function fmtKeyDate(ts) {
  if (!ts) return '';
  try { return new Date(ts).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }); }
  catch { return new Date(ts).toLocaleString(); }
}

async function openApiView() {
  showView('api');
  await Promise.all([loadApiKeys(), loadAiConfig()]);
  renderApiAiForm();
}

function renderApiAiForm() {
  const cfg = state.aiConfig || {};
  if (els.apiAiProvider) els.apiAiProvider.value = cfg.provider || 'openai_responses';
  if (els.apiAiEndpoint) els.apiAiEndpoint.value = cfg.endpoint || '';
  if (els.apiAiModel) els.apiAiModel.value = cfg.model || '';
  if (els.apiAiKey) els.apiAiKey.value = cfg.api_key || '';
  if (els.apiAiStatus) {
    const configured = !!(state.aiConfig.endpoint || state.aiConfig.model || state.aiConfig.api_key);
    els.apiAiStatus.textContent = configured && state.aiConfig.updated_at
      ? 'Configuration enregistrée le ' + fmtKeyDate(state.aiConfig.updated_at)
      : 'Non configurée';
  }
}

bindProviderAutofill(els.obAiProvider, els.obAiEndpoint);
bindProviderAutofill(els.apiAiProvider, els.apiAiEndpoint);

if (els.apiAiSave) {
  els.apiAiSave.addEventListener('click', async () => {
    const provider = els.apiAiProvider?.value || 'openai_responses';
    const endpoint = (els.apiAiEndpoint?.value || '').trim();
    const model = (els.apiAiModel?.value || '').trim();
    const api_key = (els.apiAiKey?.value || '').trim();
    els.apiAiSave.disabled = true;
    try {
      state.aiConfig = await api('/api/ai-config', { method: 'POST', body: JSON.stringify({ provider, endpoint, model, api_key }) });
      renderApiAiForm();
      toast('Configuration IA enregistrée.', 'success');
    } catch (e) {
      toast('Erreur: ' + e.message, 'error');
    } finally {
      els.apiAiSave.disabled = false;
    }
  });
}

async function loadApiKeys() {
  try {
    state.apiKeys = await api('/api/keys');
  } catch (e) {
    state.apiKeys = [];
    toast('Impossible de charger les cles: ' + e.message, 'error');
  }
  renderApiKeys();
}

function renderApiKeys() {
  if (!els.apiKeyList) return;
  const keys = state.apiKeys || [];
  if (!keys.length) {
    els.apiKeyList.innerHTML = '<div class="api-empty">Aucune cle pour le moment. Genere ta premiere cle ci-dessus.</div>';
    return;
  }
  els.apiKeyList.innerHTML = keys.map((k) => `
    <div class="api-key-row" data-id="${k.id}">
      <div class="api-key-info">
        <div class="api-key-name">${escapeHtml(k.name)}</div>
        <div class="api-key-meta">Creee le ${escapeHtml(fmtKeyDate(k.created_at))} · ${k.last_used_at ? 'Derniere utilisation : ' + escapeHtml(fmtKeyDate(k.last_used_at)) : 'Jamais utilisee'}</div>
        <code class="api-key-value">${escapeHtml(k.key)}</code>
      </div>
      <div class="api-key-actions">
        <button class="api-icon-btn api-copy" type="button" title="Copier la cle" data-key="${escapeHtml(k.key)}">${window.icon ? window.icon('content_copy', 18) : ''}</button>
        <button class="api-icon-btn api-del" type="button" title="Supprimer la cle" data-id="${k.id}">${window.icon ? window.icon('delete', 18) : ''}</button>
      </div>
    </div>`).join('');
}

if (els.apiKeyCreate) {
  els.apiKeyCreate.addEventListener('click', async () => {
    const name = (els.apiKeyName?.value || '').trim();
    els.apiKeyCreate.disabled = true;
    try {
      await api('/api/keys', { method: 'POST', body: JSON.stringify({ name }) });
      if (els.apiKeyName) els.apiKeyName.value = '';
      await loadApiKeys();
      toast('Cle API generee.', 'success');
    } catch (e) {
      toast('Erreur: ' + e.message, 'error');
    } finally {
      els.apiKeyCreate.disabled = false;
    }
  });
}
if (els.apiKeyName) {
  els.apiKeyName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); els.apiKeyCreate?.click(); }
  });
}
if (els.apiKeyList) {
  els.apiKeyList.addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('.api-copy');
    if (copyBtn) {
      const key = copyBtn.dataset.key || '';
      try {
        await navigator.clipboard.writeText(key);
        toast('Cle copiee dans le presse-papiers.', 'success');
      } catch {
        const ta = document.createElement('textarea');
        ta.value = key; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); toast('Cle copiee.', 'success'); } catch { /* ignore */ }
        ta.remove();
      }
      return;
    }
    const delBtn = e.target.closest('.api-del');
    if (delBtn) {
      const id = delBtn.dataset.id;
      if (!confirm('Supprimer cette cle API ? Les systemes qui l utilisent ne pourront plus se connecter.')) return;
      try {
        await api(`/api/keys/${encodeURIComponent(id)}`, { method: 'DEL' + 'ETE' });
        await loadApiKeys();
        toast('Cle supprimee.', 'success');
      } catch (err) {
        toast('Erreur: ' + err.message, 'error');
      }
    }
  });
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

if (els.tabs) {
els.tabs.addEventListener('click', (e) => {
  const t = e.target.closest('.tab');
  if (!t) return;
  for (const b of els.tabs.querySelectorAll('.tab')) b.classList.remove('active');
  t.classList.add('active');
  state.kindFilter = t.dataset.filter;
  renderList();
});
}

if (els.railNav) {
els.railNav.addEventListener('click', async (e) => {
  const b = e.target.closest('.rail-btn');
  if (!b) return;
  const view = b.dataset.view;
  const setActive = () => {
    for (const btn of els.railNav.querySelectorAll('.rail-btn')) btn.classList.toggle('active', btn === b);
  };
  if (view === 'chats') {
    setActive();
    if (state.onboarding.done) {
      if (state.activeJid) await openChat(state.activeJid);
      else showView('empty');
    }
  } else if (view === 'add-groups') {
    if (state.status !== 'connected') { toast('Connecte WhatsApp d abord', 'info'); return; }
    startOnboarding({ addMode: true });
  } else if (view === 'api') {
    setActive();
    openApiView();
  }
});
}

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
    els.qr.innerHTML = '<div class="qr-placeholder">Reset de la session locale...<br>Patiente quelques secondes.</div>';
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
  ['search-in-chat', 'Recherche dans la discussion'],
  ['chat-menu', 'Menu de la discussion'],
];

// ==================== Sidebar menu dropdown ====================
const SIDEBAR_MENU_ITEMS = [
  { key: 'mark-all-read', icon: 'done_all', label: 'Tout marquer comme lu' },
];
function ensureSidebarMenu() {
  let menu = document.getElementById('sidebar-menu-dropdown');
  if (menu) return menu;
  menu = document.createElement('div');
  menu.id = 'sidebar-menu-dropdown';
  menu.className = 'dropdown-menu hidden';
  menu.innerHTML = SIDEBAR_MENU_ITEMS.map((it) =>
    `<button class="dropdown-item" data-act="${it.key}" type="button">${window.icon(it.icon, 18)}<span>${it.label}</span></button>`
  ).join('');
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('.dropdown-item');
    if (!b) return;
    closeSidebarMenu();
    onSidebarMenuAction(b.dataset.act);
  });
  return menu;
}
function openSidebarMenu() {
  const m = ensureSidebarMenu();
  const anchor = document.getElementById('btn-sidebar-menu');
  m.classList.remove('hidden');
  const r = anchor.getBoundingClientRect();
  const mw = m.offsetWidth || 260;
  m.style.top = (r.bottom + 6) + 'px';
  m.style.left = Math.max(8, r.right - mw) + 'px';
}
function closeSidebarMenu() {
  const m = document.getElementById('sidebar-menu-dropdown');
  if (m) m.classList.add('hidden');
}
function onSidebarMenuAction(act) {
  if (act === 'backfill-all') startBackfillAll();
  else if (act === 'mark-all-read') markAllAsRead();
}
async function markAllAsRead() {
  if (!state.contacts || !state.contacts.length) return;
  const unreadChats = state.contacts.filter((c) => c.unread > 0);
  if (!unreadChats.length) { toast('Tout est deja lu', 'info'); return; }
  toast(`Marquage de ${unreadChats.length} chat${unreadChats.length > 1 ? 's' : ''}...`, 'info');
  await Promise.all(unreadChats.map((c) =>
    api(`/api/chats/${encodeURIComponent(c.jid)}/read`, { method: 'POST' }).catch(() => {})
  ));
  for (const c of unreadChats) c.unread = 0;
  renderList();
  toast('Tout marque comme lu', 'success');
}
document.getElementById('btn-sidebar-menu')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const m = document.getElementById('sidebar-menu-dropdown');
  if (m && !m.classList.contains('hidden')) closeSidebarMenu();
  else openSidebarMenu();
});
document.addEventListener('click', (e) => {
  const m = document.getElementById('sidebar-menu-dropdown');
  const btn = document.getElementById('btn-sidebar-menu');
  if (m && !m.classList.contains('hidden') && !m.contains(e.target) && (!btn || !btn.contains(e.target))) {
    closeSidebarMenu();
  }
});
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
  if (!els.meAvatar) return;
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
  await loadAiConfig();
  // Restore any backfill job display for a client that just (re)opened the page.
  try {
    const snap = await api('/api/admin/backfill-status');
    if (snap?.running) applyBackfillSnapshot(snap);
  } catch { /* not critical */ }
  connectWs();
  if (state.status === 'connected') {
    // Vérifie l'onboarding AVANT de charger la liste (évite le flash de tous
    // les contacts avant le filtre watched).
    await afterConnected();
  } else {
    await loadContacts();
  }
})();
