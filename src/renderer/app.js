let entries = [];
let currentFilter = 'all';
let currentDetailId = null;
const GROUP_LABELS = { pessoal: '🏠 Pessoal', trabalho: '💼 Trabalho' };

const $ = id => document.getElementById(id);
const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
// O Electron embrulha os erros do processo principal ("Error invoking remote method ..."); o código vem como "[CODIGO] mensagem".
const cleanError = e => String(e?.message ?? e).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
const msg = e => cleanError(e).replace(/^\[[A-Z_]+\] /, '');
const errCode = e => e?.code || (cleanError(e).match(/^\[([A-Z_]+)\]/) || [])[1] || null;

async function boot() {
  const status = await window.vaultAPI.status();
  if (!status.exists) {
    $('createHint').textContent = status.sync.enabled
      ? 'Sincronização configurada: ao desbloquear, o cofre será obtido do servidor (ou criado, se ainda não existir).'
      : 'Este é o primeiro arranque. Será criado um novo cofre. Se já tem um cofre noutro dispositivo, configure primeiro a sincronização.';
    $('createHint').classList.remove('hidden');
  } else $('createHint').classList.add('hidden');
}

function showVault() { $('lockScreen').classList.add('hidden'); $('vaultScreen').classList.remove('hidden'); resetInactivityTimer(); }
function showError(message) { $('lockError').textContent = message; $('lockError').classList.remove('hidden'); }

async function unlock(event) {
  event.preventDefault(); $('lockError').classList.add('hidden');
  const password = $('masterPassword').value;
  if (!password) return showError('Introduza a master password.');
  const btn = event.submitter || document.querySelector('#unlockForm button[type=submit]');
  btn.disabled = true; btn.textContent = 'A desbloquear…';
  try { const result = await window.vaultAPI.unlock(password); entries = result.entries; $('masterPassword').value = ''; showVault(); render(); updateSyncUi(); }
  catch (e) { showError(msg(e)); $('masterPassword').select(); }
  finally { btn.disabled = false; btn.textContent = 'Desbloquear'; }
}

async function refresh() { entries = await window.vaultAPI.list(); render(); }

function filteredEntries() {
  let result = entries;
  if (currentFilter === 'passwords') result = result.filter(e => e.hasPassword);
  if (currentFilter === 'commands') result = result.filter(e => e.command);
  if (currentFilter === 'favorites') result = result.filter(e => e.favorite);
  if (currentFilter.startsWith('group:')) result = result.filter(e => e.group === currentFilter.slice(6));
  const q = $('searchInput').value.trim().toLowerCase();
  if (q) result = result.filter(e => [e.title,e.username,e.command,e.url,e.notes,...(e.tags||[])].join(' ').toLowerCase().includes(q));
  return result;
}

function render() {
  const list = filteredEntries().sort((a, b) =>
    (a.title || '').localeCompare(b.title || '', 'pt-PT', {
      sensitivity: 'base'
    })
  );
  $('entryCount').textContent = `${list.length} ${list.length === 1 ? 'entrada' : 'entradas'}`;
  $('entryList').innerHTML = list.map(e => `
    <article class="entry-card" data-id="${escapeHtml(e.id)}">
      <div class="entry-top">
        <div class="entry-icon">${e.command ? '💻' : '🔑'}</div>
        <div class="entry-info"><h3>${escapeHtml(e.title || '(sem título)')}</h3><p>${escapeHtml(e.username || e.url || e.command || 'Sem informação adicional')}</p></div>
        <button class="favorite-btn ${e.favorite ? 'is-favorite' : ''}" data-favorite="${escapeHtml(e.id)}" title="${e.favorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}" aria-label="${e.favorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}">${e.favorite ? '★' : '☆'}</button>
      </div>
      <div class="entry-tags">${e.group ? `<span class="tag group-tag group-${e.group}">${GROUP_LABELS[e.group]}</span>` : ''}${(e.tags||[]).filter(t => !['favorito', e.group].includes(String(t).toLowerCase())).slice(0,4).map(t=>`<span class="tag">${escapeHtml(t)}</span>`).join('')}</div>
    </article>`).join('');
  $('emptyState').classList.toggle('hidden', list.length > 0);
  document.querySelectorAll('.entry-card').forEach(card => card.addEventListener('click', () => openDetail(card.dataset.id)));
  document.querySelectorAll('.favorite-btn').forEach(btn => btn.addEventListener('click', async ev => {
    ev.stopPropagation();
    const id = btn.dataset.favorite;
    const entry = entries.find(e => e.id === id);
    if (!entry) return;
    try {
      await window.vaultAPI.update(id, { favorite: !entry.favorite });
      await refresh();
    } catch (e) {
      alert(msg(e));
    }
  }));
}

function openEntryModal(entry = null) {
  $('modalTitle').textContent = entry ? 'Editar entrada' : 'Nova entrada';
  $('modalSubtitle').textContent = entry ? 'Atualize os dados desta credencial.' : 'Guarde uma credencial de forma segura.';
  $('entryId').value = entry?.id || '';
  $('fTitle').value = entry?.title || ''; $('fUsername').value = entry?.username || ''; $('fPassword').value = entry?.password || '';
  $('fUrl').value = entry?.url || ''; $('fCommand').value = entry?.command || ''; $('fTags').value = (entry?.tags || []).join(', '); $('fNotes').value = entry?.notes || '';
  // Nova entrada dentro de um grupo: o grupo vem já escolhido.
  $('fGroup').value = entry ? (entry.group || '') : (currentFilter.startsWith('group:') ? currentFilter.slice(6) : '');
  $('formError').classList.add('hidden'); $('modalBackdrop').classList.remove('hidden'); $('fTitle').focus();
}

async function saveEntry(event) {
  event.preventDefault(); $('formError').classList.add('hidden');
  const id = $('entryId').value;
  const data = { title:$('fTitle').value.trim(), username:$('fUsername').value, password:$('fPassword').value, url:$('fUrl').value.trim(), command:$('fCommand').value, tags:$('fTags').value.split(',').map(x=>x.trim()).filter(Boolean), notes:$('fNotes').value, group:$('fGroup').value };
  try { if (id) await window.vaultAPI.update(id, data); else await window.vaultAPI.add(data); $('modalBackdrop').classList.add('hidden'); await refresh(); }
  catch (e) { $('formError').textContent = msg(e); $('formError').classList.remove('hidden'); }
}

async function openDetail(id) {
  currentDetailId = id;
  const e = await window.vaultAPI.get(id);
  $('detailTitle').textContent = e.title || '(sem título)'; $('detailMeta').textContent = e.username || e.url || '';
  const secret = value => `<div class="secret-row"><span class="detail-value secret-value">••••••••••</span><button class="copy-btn" data-copy="${value}">Copiar</button></div>`;
  $('detailBody').innerHTML = `
    <div class="detail-favorite-row"><button class="favorite-detail-btn ${e.favorite ? 'is-favorite' : ''}" id="detailFavorite">${e.favorite ? '★ Remover dos favoritos' : '☆ Adicionar aos favoritos'}</button></div>
    ${row('Utilizador', escapeHtml(e.username))}
    ${row('Password', secret('password'), true)}
    ${row('Comando', e.command ? `<div class="secret-row"><span class="detail-value secret-value">${escapeHtml(e.command)}</span><button class="copy2-btn" data-copy="command">Copiar</button></div>` : '')}
    ${row('URL', e.url ? `<a href="#" id="detailUrl">${escapeHtml(e.url)}</a>` : '')}
    ${row('Grupo', e.group ? GROUP_LABELS[e.group] : '')}
    ${row('Tags', escapeHtml((e.tags||[]).join(', ')))}
    ${row('Notas', escapeHtml(e.notes))}`;
  $('detailBackdrop').classList.remove('hidden');
  document.querySelectorAll('[data-copy]').forEach(btn => btn.addEventListener('click', async ev => { const field = ev.currentTarget.dataset.copy; await window.vaultAPI.copy(id, field); ev.currentTarget.textContent='Copiado'; setTimeout(()=>ev.currentTarget.textContent='Copiar',1200); }));
  const url = $('detailUrl'); if (url) url.addEventListener('click', async ev => { ev.preventDefault(); await window.vaultAPI.openUrl(e.url); });
  $('detailFavorite').addEventListener('click', async () => {
    await window.vaultAPI.update(id, { favorite: !e.favorite });
    await refresh();
    openDetail(id);
  });
}
function row(label, value, secret=false) { if (!value) return ''; return `<div class="detail-row"><div class="detail-label">${label}</div>${secret?value:`<div class="detail-value">${value}</div>`}</div>`; }

async function deleteCurrent() {
  const e = await window.vaultAPI.get(currentDetailId);
  if (!(await window.vaultAPI.confirmDelete(e.title || '(sem título)'))) return;
  await window.vaultAPI.remove(currentDetailId); $('detailBackdrop').classList.add('hidden'); await refresh();
}

function openChangePassword() {
  $('changePasswordForm').reset();
  $('changePasswordError').classList.add('hidden');
  $('changePasswordBackdrop').classList.remove('hidden');
  $('currentMasterPassword').focus();
}

async function changeMaster(event) {
  event.preventDefault();
  const current = $('currentMasterPassword').value;
  const first = $('newMasterPassword').value;
  const second = $('confirmMasterPassword').value;
  const error = $('changePasswordError');
  error.classList.add('hidden');

  if (!current) return showChangePasswordError('Introduza a master password atual.');
  if (first.length < 12) return showChangePasswordError('A nova master password deve ter pelo menos 12 caracteres.');
  if (first !== second) return showChangePasswordError('As master passwords novas não coincidem.');
  if (current === first) return showChangePasswordError('A nova master password deve ser diferente da atual.');

  try {
    await window.vaultAPI.changeMaster(current, first);
    $('changePasswordBackdrop').classList.add('hidden');
    $('settingsBackdrop').classList.add('hidden');
    alert('Master password alterada com sucesso. A partir do próximo desbloqueio deverá usar a nova password.');
  } catch (e) {
    showChangePasswordError(msg(e));
  }
}

function showChangePasswordError(message) {
  $('changePasswordError').textContent = message;
  $('changePasswordError').classList.remove('hidden');
}

let inactivityTimeoutMs = 60 * 1000; // Tempo de inatividade antes de bloquear o cofre (configurável nas Definições)
let inactivityTimer = null;

function isUnlocked() { return !$('vaultScreen').classList.contains('hidden'); }

function resetInactivityTimer() {
  clearTimeout(inactivityTimer);
  if (isUnlocked()) inactivityTimer = setTimeout(lockVault, inactivityTimeoutMs);
}

async function lockVault() {
  clearTimeout(inactivityTimer);
  await window.vaultAPI.lock();
  entries = []; currentDetailId = null;
  ['modalBackdrop','detailBackdrop','settingsBackdrop','changePasswordBackdrop','syncBackdrop','remotePassBackdrop'].forEach(id => $(id).classList.add('hidden'));
  $('entryForm').reset(); $('changePasswordForm').reset(); $('remotePassForm').reset(); $('syncPass').value = ''; $('detailBody').innerHTML = ''; $('entryList').innerHTML = '';
  $('vaultScreen').classList.add('hidden'); $('lockScreen').classList.remove('hidden');
  $('masterPassword').value = ''; $('masterPassword').focus();
}

async function loadSettings() {
  const s = await window.vaultAPI.getSettings();
  inactivityTimeoutMs = s.inactivityMinutes * 60 * 1000;
  return s;
}

async function saveInactivity() {
  $('inactivityError').classList.add('hidden');
  try {
    const s = await window.vaultAPI.setSettings({ inactivityMinutes: Number($('inactivityMinutes').value) });
    inactivityTimeoutMs = s.inactivityMinutes * 60 * 1000;
    resetInactivityTimer();
    $('settingsBackdrop').classList.add('hidden');
  } catch (e) {
    $('inactivityError').textContent = msg(e);
    $('inactivityError').classList.remove('hidden');
  }
}

['mousemove','mousedown','keydown','wheel','touchstart','scroll'].forEach(ev => window.addEventListener(ev, resetInactivityTimer, { passive: true, capture: true }));

// Em Android a app pode ficar suspensa em segundo plano e os temporizadores param: confirmar ao voltar.
let hiddenAt = null;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (hiddenAt && isUnlocked() && Date.now() - hiddenAt >= inactivityTimeoutMs) lockVault();
  else if (isUnlocked() && syncEnabled) window.vaultAPI.syncNow().catch(() => {});
  hiddenAt = null;
});

// ---------- sincronização ----------

let syncEnabled = false;
let remotePromptShown = false;

function formatTime(iso) {
  if (!iso) return 'nunca';
  return new Date(iso).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' });
}

async function updateSyncUi(live) {
  const s = await window.vaultAPI.status();
  const sync = { ...s.sync, ...(live || {}) };
  syncEnabled = sync.enabled;
  $('syncNowBtn').classList.toggle('hidden', !sync.enabled);
  const btn = $('syncNowBtn');
  btn.classList.remove('sync-error', 'sync-busy');
  let label = 'Sincronizar', title = `Última sincronização: ${formatTime(sync.lastSyncAt)}`;
  if (sync.state === 'syncing') { label = 'A sincronizar…'; btn.classList.add('sync-busy'); }
  else if (sync.state === 'error') { label = 'Erro de sync'; title = sync.error; btn.classList.add('sync-error'); }
  else if (sync.dirty) label = 'Por sincronizar';
  $('syncLabel').textContent = label; btn.title = title;
  $('syncSummary').textContent = sync.enabled
    ? `Ativa: ${sync.url}\nÚltima sincronização: ${formatTime(sync.lastSyncAt)}${sync.state === 'error' ? `\nÚltimo erro: ${sync.error}` : ''}`
    : 'Desativada. Configure um servidor WebDAV (Nextcloud, ownCloud, Koofr, Synology…) para usar o mesmo cofre no PC e no tablet.';
  $('settingsSyncNowBtn').classList.toggle('hidden', !sync.enabled);
}

window.vaultAPI.onSyncStatus(async status => {
  if (!isUnlocked()) return;
  await updateSyncUi(status);
  if (status.state === 'ok' && status.changed) await refresh();
  if (status.state === 'error' && status.code === 'REMOTE_PASSWORD' && !remotePromptShown) {
    remotePromptShown = true;
    openRemotePassword();
  }
});

async function syncNow() {
  try { await window.vaultAPI.syncNow(); }
  catch (e) {
    if (errCode(e) === 'REMOTE_PASSWORD') openRemotePassword();
    else alert(`Não foi possível sincronizar: ${msg(e)}`);
  }
}

function openRemotePassword() {
  $('remotePassForm').reset();
  $('remotePassError').classList.add('hidden');
  $('remotePassBackdrop').classList.remove('hidden');
  $('remotePassword').focus();
}

async function submitRemotePassword(event) {
  event.preventDefault();
  try {
    await window.vaultAPI.syncNow($('remotePassword').value);
    $('remotePassBackdrop').classList.add('hidden');
    $('remotePassForm').reset();
    remotePromptShown = false;
    alert('Cofre sincronizado. Neste dispositivo deve agora usar a master password do cofre sincronizado.');
    await refresh();
  } catch (e) {
    $('remotePassError').textContent = errCode(e) === 'REMOTE_PASSWORD' ? 'Password incorreta.' : msg(e);
    $('remotePassError').classList.remove('hidden');
  }
}

function showSyncMessage(text, ok) {
  const el = $('syncMessage');
  el.textContent = text; el.className = ok ? 'success' : 'error';
}

async function openSyncConfig() {
  const cfg = await window.vaultAPI.getSyncConfig();
  $('syncUrl').value = cfg.url; $('syncUser').value = cfg.username; $('syncPass').value = '';
  $('syncPass').placeholder = cfg.hasPassword ? '(guardada — deixe vazio para manter)' : '';
  $('disableSyncBtn').classList.toggle('hidden', !cfg.url);
  $('syncMessage').className = 'hidden';
  $('syncBackdrop').classList.remove('hidden');
  $('syncUrl').focus();
}

const syncFormValue = () => ({ url: $('syncUrl').value.trim(), username: $('syncUser').value.trim(), password: $('syncPass').value });

async function testSyncConfig() {
  showSyncMessage('A testar…', true);
  try {
    const r = await window.vaultAPI.testSync(syncFormValue());
    showSyncMessage(r.found ? 'Ligação OK. Foi encontrado um cofre no servidor.' : 'Ligação OK. Ainda não existe cofre neste endereço: será criado na primeira sincronização.', true);
  } catch (e) { showSyncMessage(msg(e), false); }
}

async function saveSyncConfig(event) {
  event.preventDefault();
  try {
    await window.vaultAPI.setSyncConfig(syncFormValue());
    $('syncPass').value = '';
    $('syncBackdrop').classList.add('hidden');
    await boot();
    if (isUnlocked()) await updateSyncUi();
  } catch (e) { showSyncMessage(msg(e), false); }
}

async function disableSyncConfig() {
  if (!confirm('Desativar a sincronização neste dispositivo? O cofre local mantém-se; o ficheiro no servidor não é apagado.')) return;
  await window.vaultAPI.disableSync();
  $('syncBackdrop').classList.add('hidden');
  await boot();
  if (isUnlocked()) await updateSyncUi();
}

$('lockSyncBtn').addEventListener('click', openSyncConfig);
$('openSyncBtn').addEventListener('click', openSyncConfig);
$('syncNowBtn').addEventListener('click', syncNow);
$('settingsSyncNowBtn').addEventListener('click', syncNow);
$('syncForm').addEventListener('submit', saveSyncConfig);
$('testSyncBtn').addEventListener('click', testSyncConfig);
$('disableSyncBtn').addEventListener('click', disableSyncConfig);
$('closeSync').addEventListener('click', () => $('syncBackdrop').classList.add('hidden'));
$('remotePassForm').addEventListener('submit', submitRemotePassword);
$('closeRemotePass').addEventListener('click', () => $('remotePassBackdrop').classList.add('hidden'));
$('cancelRemotePass').addEventListener('click', () => $('remotePassBackdrop').classList.add('hidden'));

$('unlockForm').addEventListener('submit', unlock);
$('newEntryBtn').addEventListener('click', () => openEntryModal()); $('emptyNewBtn').addEventListener('click', () => openEntryModal());
$('entryForm').addEventListener('submit', saveEntry);
$('closeModal').addEventListener('click', () => $('modalBackdrop').classList.add('hidden')); $('cancelModal').addEventListener('click', () => $('modalBackdrop').classList.add('hidden'));
$('closeDetail').addEventListener('click', () => $('detailBackdrop').classList.add('hidden')); $('detailEdit').addEventListener('click', async () => { const e=await window.vaultAPI.get(currentDetailId); $('detailBackdrop').classList.add('hidden'); openEntryModal(e); }); $('detailDelete').addEventListener('click', deleteCurrent);
$('togglePassword').addEventListener('click', () => { const input=$('fPassword'); const visible=input.type==='text'; input.type=visible?'password':'text'; $('togglePassword').textContent=visible?'Mostrar':'Ocultar'; });
$('searchInput').addEventListener('input', render);
$('lockBtn').addEventListener('click', lockVault);
$('settingsBtn').addEventListener('click', async () => { const s=await window.vaultAPI.status(); $('vaultPath').textContent=s.path; await updateSyncUi(); const cfg=await loadSettings(); $('inactivityMinutes').value=cfg.inactivityMinutes; $('inactivityError').classList.add('hidden'); $('settingsBackdrop').classList.remove('hidden'); });
$('saveInactivityBtn').addEventListener('click', saveInactivity);
$('closeSettings').addEventListener('click', () => $('settingsBackdrop').classList.add('hidden'));
$('changeMasterBtn').addEventListener('click', openChangePassword);
$('changePasswordForm').addEventListener('submit', changeMaster);
$('closeChangePassword').addEventListener('click', () => $('changePasswordBackdrop').classList.add('hidden'));
$('cancelChangePassword').addEventListener('click', () => $('changePasswordBackdrop').classList.add('hidden'));
document.querySelectorAll('.nav-item[data-filter]').forEach(btn=>btn.addEventListener('click',()=>{document.querySelectorAll('.nav-item[data-filter]').forEach(x=>x.classList.remove('active'));btn.classList.add('active');currentFilter=btn.dataset.filter;render();}));
window.addEventListener('keydown', e => { if (e.key === 'Escape') { ['modalBackdrop','detailBackdrop','settingsBackdrop','syncBackdrop','remotePassBackdrop'].forEach(id=>$(id).classList.add('hidden')); } if (e.ctrlKey && e.key.toLowerCase()==='f') { e.preventDefault(); $('searchInput').focus(); } });
loadSettings().catch(() => {});
boot();
