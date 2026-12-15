/*
 * Motor do cofre partilhado entre a app desktop (Electron) e a app Android (Capacitor).
 *
 * Não depende de Node nem do browser: recebe adaptadores para
 *   - crypto:  deriveKey(password, kdf), encrypt(text, key), decrypt(payload, key), randomBase64(n), uuid()
 *   - storage: readVault(), writeVault(text), vaultLocation(), readSettings(), writeSettings(obj),
 *              readSecret(name), writeSecret(name, value|null)
 *   - remote:  get(config) -> {status:'ok', etag, body} | {status:'missing'}
 *              put(config, body, {etag, create}) -> {status:'ok', etag} | {status:'conflict'}
 *
 * Sincronização: o ficheiro remoto é o mesmo vault.enc (cifrado). Cada sync descarrega o remoto,
 * decifra-o, junta entrada a entrada (a mais recente ganha; apagadas ficam como "tombstones")
 * e volta a enviar com If-Match (ETag) para não pisar alterações feitas noutro dispositivo.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VaultEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FORMAT = 'node-password-vault';
  const VERSION = 1;
  const ALGORITHM = 'aes-256-gcm';
  const IV_BYTES = 12;
  const KEY_BYTES = 32;
  const DEFAULT_KDF = { algorithm: 'argon2id', memoryCost: 64 * 1024, timeCost: 3, parallelism: 2, hashLength: KEY_BYTES };
  const DEFAULT_SETTINGS = { inactivityMinutes: 1 };
  const MAX_SYNC_ATTEMPTS = 4;
  const GROUPS = ['pessoal', 'trabalho'];

  class VaultError extends Error {
    constructor(message, code) { super(message); this.code = code; }
  }

  function tagsOf(v) {
    if (Array.isArray(v)) return v.map(x => String(x).trim()).filter(Boolean);
    return String(v ?? '').split(',').map(x => x.trim()).filter(Boolean);
  }

  function parseContainer(text) {
    let c;
    try { c = JSON.parse(text); } catch (_) { throw new VaultError('O ficheiro do cofre está corrompido.', 'CORRUPT'); }
    if (!c || c.format !== FORMAT || c.version !== VERSION || c.kdf?.algorithm !== 'argon2id' || c.cipher?.algorithm !== ALGORITHM || !c.kdf.salt || !c.encrypted) {
      throw new VaultError('Formato do cofre desconhecido ou incompatível.', 'FORMAT');
    }
    return c;
  }

  function sameKdf(a, b) {
    return a.salt === b.salt && a.memoryCost === b.memoryCost && a.timeCost === b.timeCost && a.parallelism === b.parallelism && a.hashLength === b.hashLength;
  }

  function serialize(container) { return JSON.stringify(container, null, 2); }

  function normalizeVault(v) {
    v.entries = Array.isArray(v.entries) ? v.entries : [];
    v.deleted = Array.isArray(v.deleted) ? v.deleted : [];
    return v;
  }

  /** Junta dois cofres decifrados. Por entrada ganha o updatedAt mais recente; um apagamento ganha se for posterior à última edição. */
  function mergeVaults(a, b) {
    a = normalizeVault(a); b = normalizeVault(b);
    const tombs = new Map();
    for (const t of [...a.deleted, ...b.deleted]) {
      if (t && t.id && (!tombs.has(t.id) || tombs.get(t.id) < t.deletedAt)) tombs.set(t.id, t.deletedAt);
    }
    const byId = new Map();
    for (const e of [...a.entries, ...b.entries]) {
      const cur = byId.get(e.id);
      if (!cur || (e.updatedAt || '') > (cur.updatedAt || '')) byId.set(e.id, e);
    }
    const entries = [...byId.values()].filter(e => !(tombs.has(e.id) && tombs.get(e.id) >= (e.updatedAt || '')));
    const dates = [a.createdAt, b.createdAt].filter(Boolean).sort();
    return {
      schemaVersion: 1,
      createdAt: dates[0],
      updatedAt: [a.updatedAt, b.updatedAt].filter(Boolean).sort().pop(),
      entries,
      deleted: [...tombs].map(([id, deletedAt]) => ({ id, deletedAt }))
    };
  }

  /** Verdadeiro se os dois cofres têm exatamente as mesmas entradas e tombstones (ignora a ordem). */
  function sameContent(a, b) {
    const key = v => JSON.stringify({
      e: [...normalizeVault(v).entries].sort((x, y) => x.id < y.id ? -1 : 1),
      d: [...v.deleted].sort((x, y) => x.id < y.id ? -1 : 1)
    });
    return key(a) === key(b);
  }

  function createEngine({ crypto, storage, remote, now = () => new Date().toISOString(), onSyncStatus = () => {} }) {
    let session = null;      // { vault, key, container }
    let rev = 0;             // muda a cada alteração local; permite detetar edições durante um sync
    let localChain = Promise.resolve();
    let syncChain = Promise.resolve();
    let syncStatus = { state: 'idle' };

    // Serializa alterações locais para nunca haver duas gravações em simultâneo.
    function exclusive(fn) {
      const run = localChain.then(fn, fn);
      localChain = run.catch(() => {});
      return run;
    }

    function requireSession() { if (!session) throw new VaultError('O cofre está bloqueado.', 'LOCKED'); return session; }

    async function readSettings() {
      const s = (await storage.readSettings()) || {};
      return { ...DEFAULT_SETTINGS, ...s, syncState: { dirty: false, etag: null, lastSyncAt: null, pendingKdfChange: false, ...(s.syncState || {}) } };
    }
    let settingsChain = Promise.resolve();
    function patchSettings(fn) {
      const run = settingsChain.then(async () => {
        const s = await readSettings();
        fn(s);
        await storage.writeSettings(s);
        return s;
      });
      settingsChain = run.catch(() => {});
      return run;
    }

    async function getSyncConfig() {
      const s = await readSettings();
      if (!s.sync || !s.sync.url) return null;
      const password = await storage.readSecret('webdav');
      return { url: s.sync.url, username: s.sync.username || '', password: password || '' };
    }

    function emit(status) { syncStatus = status; try { onSyncStatus(status); } catch (_) {} }

    async function decryptWith(container, key) {
      return normalizeVault(JSON.parse(await crypto.decrypt(container.encrypted, key)));
    }

    async function writeLocal(container) {
      await storage.writeVault(serialize(container));
    }

    async function persist(markDirty = true) {
      const s = requireSession();
      s.vault.updatedAt = now();
      s.container = { ...s.container, encrypted: await crypto.encrypt(JSON.stringify(s.vault), s.key) };
      await writeLocal(s.container);
      rev++;
      if (markDirty) await patchSettings(x => { x.syncState.dirty = true; });
    }

    async function newContainer(password) {
      const kdf = { ...DEFAULT_KDF, salt: await crypto.randomBase64(16) };
      const key = await crypto.deriveKey(password, kdf);
      const vault = { schemaVersion: 1, createdAt: now(), updatedAt: now(), entries: [], deleted: [] };
      const container = {
        format: FORMAT, version: VERSION, kdf,
        cipher: { algorithm: ALGORITHM, ivBytes: IV_BYTES },
        encrypted: await crypto.encrypt(JSON.stringify(vault), key)
      };
      return { container, key, vault };
    }

    async function markSynced(etag) {
      await patchSettings(x => { x.syncState = { dirty: false, etag: etag || null, lastSyncAt: now(), pendingKdfChange: false }; });
    }

    // ---------- desbloqueio ----------

    async function unlock(password) {
      if (!password) throw new VaultError('Introduza a master password.');
      const cfg = await getSyncConfig();
      let remoteRes = null, remoteErr = null;
      if (cfg) {
        try { remoteRes = await remote.get(cfg); } catch (e) { remoteErr = e; }
      }
      const localText = await storage.readVault();

      if (localText) {
        const local = parseContainer(localText);
        try {
          const key = await crypto.deriveKey(password, local.kdf);
          session = { vault: await decryptWith(local, key), key, container: local };
        } catch (_) {
          // A master password pode ter sido alterada noutro dispositivo: tentar o cofre remoto.
          if (remoteRes && remoteRes.status === 'ok') {
            const rc = parseContainer(remoteRes.body);
            if (!sameKdf(rc.kdf, local.kdf)) {
              let adopted = null;
              try {
                const rk = await crypto.deriveKey(password, rc.kdf);
                adopted = { vault: await decryptWith(rc, rk), key: rk, container: rc };
              } catch (_) { /* também não serve */ }
              if (adopted) {
                const st = (await readSettings()).syncState;
                if (st.dirty) {
                  throw new VaultError('Esta é a master password do cofre sincronizado, mas este dispositivo tem alterações por sincronizar feitas com a master password anterior. Desbloqueie com a password anterior para as juntar.', 'LOCAL_DIRTY');
                }
                await writeLocal(rc);
                session = adopted;
                await markSynced(remoteRes.etag);
              }
            }
          }
          if (!session) throw new VaultError('Master password incorreta ou cofre corrompido.', 'BAD_PASSWORD');
        }
      } else if (remoteRes && remoteRes.status === 'ok') {
        // Primeiro arranque neste dispositivo com um cofre já existente no servidor.
        const rc = parseContainer(remoteRes.body);
        try {
          const rk = await crypto.deriveKey(password, rc.kdf);
          session = { vault: await decryptWith(rc, rk), key: rk, container: rc };
        } catch (_) {
          throw new VaultError('Master password incorreta para o cofre sincronizado.', 'BAD_PASSWORD');
        }
        await writeLocal(rc);
        await markSynced(remoteRes.etag);
      } else {
        if (cfg && remoteErr) throw new VaultError(`Não foi possível contactar o servidor de sincronização para obter o cofre: ${remoteErr.message}`, 'OFFLINE');
        await createVaultFile(password);
        const local = parseContainer(await storage.readVault());
        const key = await crypto.deriveKey(password, local.kdf);
        session = { vault: await decryptWith(local, key), key, container: local };
      }
      rev++;
      if (cfg) backgroundSync({ password });
      return { entries: listEntries() };
    }

    async function createVaultFile(password) {
      if (!password || password.length < 12) throw new VaultError('A master password deve ter pelo menos 12 caracteres.');
      const { container } = await newContainer(password);
      await writeLocal(container);
      await patchSettings(x => { x.syncState.dirty = true; });
    }

    async function create(password) {
      if (await storage.readVault()) throw new VaultError('O cofre já existe.');
      await createVaultFile(password);
      return unlock(password);
    }

    function lock() { session = null; rev++; return true; }

    // ---------- entradas ----------

    // Grupos fixos. Entradas antigas sem grupo herdam-no da tag "trabalho" ou "pessoal".
    function groupOf(e) {
      if (e.group !== undefined) return GROUPS.includes(e.group) ? e.group : '';
      return GROUPS.find(g => (e.tags || []).some(t => String(t).toLowerCase() === g)) || '';
    }
    function publicEntry(e) {
      return {
        ...e,
        group: groupOf(e),
        favorite: Boolean(e.favorite || (e.tags || []).some(t => String(t).toLowerCase() === 'favorito')),
        hasPassword: Boolean(e.password),
        password: undefined
      };
    }
    function listEntries() { return requireSession().vault.entries.map(publicEntry); }
    function search(q) {
      q = String(q || '').trim().toLowerCase();
      if (!q) return listEntries();
      return listEntries().filter(e => [e.title, e.username, e.command, e.url, e.notes, ...(e.tags || [])].join(' ').toLowerCase().includes(q));
    }
    function findEntry(id) { return requireSession().vault.entries.find(e => e.id === id); }
    function get(id) {
      const e = findEntry(id);
      if (!e) throw new VaultError('Entrada não encontrada.');
      return { ...e, group: groupOf(e) };
    }
    function getSecret(id, field) {
      if (!['password', 'command', 'username', 'url'].includes(field)) throw new VaultError('Campo inválido.');
      return get(id)[field] || '';
    }

    const add = data => exclusive(async () => {
      const s = requireSession();
      const e = {
        id: await crypto.uuid(), title: data.title || '', username: data.username || '', password: data.password || '',
        command: data.command || '', url: data.url || '', notes: data.notes || '', tags: tagsOf(data.tags),
        favorite: Boolean(data.favorite), group: GROUPS.includes(data.group) ? data.group : '',
        createdAt: now(), updatedAt: now()
      };
      s.vault.entries.push(e);
      await persist();
      backgroundSync();
      return publicEntry(e);
    });

    const update = (id, data) => exclusive(async () => {
      const e = findEntry(id);
      if (!e) throw new VaultError('Entrada não encontrada.');
      for (const field of ['title', 'username', 'password', 'command', 'url', 'notes']) {
        if (data[field] !== undefined) e[field] = data[field];
      }
      if (data.tags !== undefined) e.tags = tagsOf(data.tags);
      if (data.favorite !== undefined) e.favorite = Boolean(data.favorite);
      if (data.group !== undefined) e.group = GROUPS.includes(data.group) ? data.group : '';
      e.updatedAt = now();
      await persist();
      backgroundSync();
      return publicEntry(e);
    });

    const remove = id => exclusive(async () => {
      const s = requireSession();
      const index = s.vault.entries.findIndex(e => e.id === id);
      if (index < 0) throw new VaultError('Entrada não encontrada.');
      s.vault.entries.splice(index, 1);
      s.vault.deleted = s.vault.deleted.filter(t => t.id !== id).concat({ id, deletedAt: now() });
      await persist();
      backgroundSync();
      return true;
    });

    const changeMaster = (currentPassword, newPassword) => exclusive(async () => {
      const s = requireSession();
      if (!currentPassword) throw new VaultError('Introduza a master password atual.');
      if (!newPassword || newPassword.length < 12) throw new VaultError('A nova master password deve ter pelo menos 12 caracteres.');
      try {
        const k = await crypto.deriveKey(currentPassword, s.container.kdf);
        await crypto.decrypt(s.container.encrypted, k);
      } catch (_) {
        throw new VaultError('A master password atual está incorreta.');
      }
      const kdf = { ...DEFAULT_KDF, salt: await crypto.randomBase64(16) };
      const key = await crypto.deriveKey(newPassword, kdf);
      const container = { ...s.container, kdf, encrypted: await crypto.encrypt(JSON.stringify(s.vault), key) };
      await writeLocal(container);
      s.container = container; s.key = key; rev++;
      // O servidor ainda tem a password antiga: no próximo sync a cifra local deve prevalecer.
      await patchSettings(x => { x.syncState.dirty = true; x.syncState.pendingKdfChange = true; });
      backgroundSync({ password: currentPassword });
      return true;
    });

    // ---------- definições ----------

    async function getSettings() {
      const s = await readSettings();
      return { inactivityMinutes: s.inactivityMinutes };
    }
    async function setSettings(changes) {
      changes = changes || {};
      const s = await patchSettings(x => {
        if ('inactivityMinutes' in changes) {
          const minutes = Number(changes.inactivityMinutes);
          if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120) throw new VaultError('O tempo de inatividade deve ser um número inteiro entre 1 e 120 minutos.');
          x.inactivityMinutes = minutes;
        }
      });
      return { inactivityMinutes: s.inactivityMinutes };
    }

    async function status() {
      const s = await readSettings();
      return {
        exists: Boolean(await storage.readVault()),
        path: await storage.vaultLocation(),
        sync: {
          enabled: Boolean(s.sync && s.sync.url),
          url: s.sync?.url || '',
          username: s.sync?.username || '',
          dirty: s.syncState.dirty,
          lastSyncAt: s.syncState.lastSyncAt,
          ...syncStatus
        }
      };
    }

    // ---------- configuração da sincronização ----------

    function validateSyncConfig(cfg) {
      const url = String(cfg.url || '').trim();
      if (!/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/i.test(url)) {
        throw new VaultError('O endereço WebDAV tem de começar por https://');
      }
      if (/\/$/.test(url)) throw new VaultError('Indique o endereço completo do ficheiro (ex.: .../vault.enc), não da pasta.');
      return { url, username: String(cfg.username || '').trim(), password: String(cfg.password || '') };
    }

    async function getSyncSettings() {
      const s = await readSettings();
      const secret = await storage.readSecret('webdav');
      return { url: s.sync?.url || '', username: s.sync?.username || '', hasPassword: Boolean(secret) };
    }

    async function resolveConfig(cfg) {
      const v = validateSyncConfig(cfg);
      if (!v.password) v.password = (await storage.readSecret('webdav')) || '';
      return v;
    }

    async function testSync(cfg) {
      const v = await resolveConfig(cfg);
      const r = await remote.get(v);
      if (r.status === 'missing') return { ok: true, found: false };
      parseContainer(r.body);
      return { ok: true, found: true };
    }

    async function setSyncSettings(cfg) {
      const v = await resolveConfig(cfg);
      const s = await readSettings();
      const changedTarget = s.sync?.url !== v.url;
      await storage.writeSecret('webdav', v.password || null);
      await patchSettings(x => {
        x.sync = { url: v.url, username: v.username };
        // Um destino novo começa sem ETag conhecido e com tudo por enviar.
        if (changedTarget) x.syncState = { ...x.syncState, etag: null, dirty: true };
      });
      emit({ state: 'idle' });
      if (session) backgroundSync();
      return getSyncSettings();
    }

    async function disableSync() {
      await storage.writeSecret('webdav', null);
      await patchSettings(x => { delete x.sync; x.syncState = { dirty: false, etag: null, lastSyncAt: null, pendingKdfChange: false }; });
      emit({ state: 'idle' });
      return true;
    }

    // ---------- sincronização ----------

    async function syncOnce(opts) {
      const cfg = await getSyncConfig();
      if (!cfg) return { state: 'disabled' };
      for (let attempt = 0; attempt < MAX_SYNC_ATTEMPTS; attempt++) {
        if (!session) return { state: 'idle' };
        const startRev = rev;
        const local = session;
        const st = (await readSettings()).syncState;
        const res = await remote.get(cfg);

        if (res.status === 'missing') {
          const body = serialize(local.container);
          const put = await remote.put(cfg, body, { create: true });
          if (put.status === 'conflict') continue;
          await markSynced(put.etag);
          // Se houve edições durante o envio, a próxima volta junta-as e volta a enviar.
          if (rev !== startRev) { await patchSettings(x => { x.syncState.dirty = true; }); continue; }
          return { state: 'ok', changed: false, uploaded: true };
        }

        const rc = parseContainer(res.body);
        let remoteKey = null;
        if (sameKdf(rc.kdf, local.container.kdf)) remoteKey = local.key;
        else if (opts.password) remoteKey = await crypto.deriveKey(opts.password, rc.kdf);
        if (!remoteKey) throw new VaultError('O cofre do servidor e o deste dispositivo estão cifrados de forma diferente. Introduza a master password do cofre do servidor para os juntar.', 'REMOTE_PASSWORD');
        let remoteVault;
        try { remoteVault = await decryptWith(rc, remoteKey); }
        catch (_) { throw new VaultError('O cofre do servidor e o deste dispositivo estão cifrados de forma diferente. Introduza a master password do cofre do servidor para os juntar.', 'REMOTE_PASSWORD'); }

        const merged = mergeVaults(local.vault, remoteVault);
        const keepLocalKdf = st.pendingKdfChange && !sameKdf(rc.kdf, local.container.kdf);
        const localChanged = !sameContent(merged, local.vault);
        const needPush = keepLocalKdf || !sameContent(merged, remoteVault);

        // Entretanto houve alterações locais? Recomeçar para não as perder.
        const committed = await exclusive(async () => {
          if (!session || session !== local || rev !== startRev) return null;
          if (!needPush) {
            await writeLocal(rc);
            session = { vault: remoteVault, key: remoteKey, container: rc };
            rev++;
            await markSynced(res.etag);
            return { state: 'ok', changed: localChanged, uploaded: false };
          }
          const kdf = keepLocalKdf ? local.container.kdf : rc.kdf;
          const key = keepLocalKdf ? local.key : remoteKey;
          merged.updatedAt = now();
          const container = { ...rc, kdf, encrypted: await crypto.encrypt(JSON.stringify(merged), key) };
          const body = serialize(container);
          const put = await remote.put(cfg, body, { etag: res.etag });
          if (put.status === 'conflict') return 'retry';
          await writeLocal(container);
          session = { vault: merged, key, container };
          rev++;
          await markSynced(put.etag);
          return { state: 'ok', changed: localChanged, uploaded: true };
        });
        if (committed && committed !== 'retry') return committed;
      }
      throw new VaultError('O cofre está a ser alterado noutro dispositivo. Tente sincronizar novamente.', 'CONFLICT');
    }

    function sync(opts = {}) {
      const run = syncChain.then(async () => {
        if (!session) throw new VaultError('O cofre está bloqueado.', 'LOCKED');
        emit({ state: 'syncing' });
        try {
          const r = await syncOnce(opts);
          const s = await readSettings();
          emit({ ...r, lastSyncAt: s.syncState.lastSyncAt });
          return r;
        } catch (e) {
          emit({ state: 'error', error: e.message, code: e.code || null });
          throw e;
        }
      });
      syncChain = run.catch(() => {});
      return run;
    }

    function backgroundSync(opts) {
      getSyncConfig().then(cfg => { if (cfg && session) return sync(opts); }).catch(() => {});
    }

    return {
      status, unlock, create, lock,
      list: async () => listEntries(), search: async q => search(q), get: async id => get(id), getSecret: async (id, f) => getSecret(id, f),
      add, update, remove, changeMaster,
      getSettings, setSettings,
      getSyncSettings, setSyncSettings, disableSync, testSync,
      sync: opts => sync(opts || {}),
      syncStatus: () => syncStatus
    };
  }

  return { createEngine, mergeVaults, sameContent, parseContainer, VaultError, DEFAULT_KDF };
});
