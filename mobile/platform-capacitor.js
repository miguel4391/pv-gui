/*
 * Implementação do window.vaultAPI para Android (Capacitor).
 * No desktop esta API é fornecida pelo preload do Electron; aqui o motor corre diretamente na WebView:
 *   - cripto: Argon2id (hash-wasm, WASM) + AES-256-GCM (WebCrypto), formato igual ao desktop
 *   - cofre:  ficheiro vault.enc no armazenamento privado da app (Filesystem, Directory.Data)
 *   - definições e password WebDAV: Preferences (armazenamento privado da app)
 *   - WebDAV: fetch, encaminhado pelo CapacitorHttp (pedidos nativos, sem CORS)
 */
(function () {
  'use strict';
  if (window.vaultAPI) return;

  const P = window.Capacitor && window.Capacitor.Plugins;
  if (!P || !P.Filesystem) {
    document.addEventListener('DOMContentLoaded', () => {
      document.body.innerHTML = '<p style="padding:24px;font-family:sans-serif">Esta versão da aplicação só funciona dentro da app Android (Capacitor).</p>';
    });
    return;
  }
  const { Filesystem, Preferences, Clipboard, Browser } = P;
  const DIR = 'DATA';
  const VAULT = 'vault.enc';

  async function readFile(path) {
    try { return (await Filesystem.readFile({ path, directory: DIR, encoding: 'utf8' })).data; }
    catch (_) { return null; }
  }
  async function writeFile(path, data) {
    await Filesystem.writeFile({ path, data, directory: DIR, encoding: 'utf8', recursive: true });
  }
  async function prefGet(key) { return (await Preferences.get({ key })).value; }
  async function prefSet(key, value) {
    if (value === null || value === undefined) await Preferences.remove({ key });
    else await Preferences.set({ key, value });
  }

  const storage = {
    readVault: () => readFile(VAULT),
    async writeVault(text) {
      const cur = await readFile(VAULT);
      if (cur !== null) await writeFile(VAULT + '.bak', cur);
      // Escreve primeiro num ficheiro temporário e confirma que ficou completo antes de substituir.
      await writeFile(VAULT + '.tmp', text);
      if ((await readFile(VAULT + '.tmp')) !== text) throw new Error('Falha ao gravar o cofre.');
      await writeFile(VAULT, text);
      try { await Filesystem.deleteFile({ path: VAULT + '.tmp', directory: DIR }); } catch (_) {}
    },
    async vaultLocation() { return 'Armazenamento privado da app (vault.enc)'; },
    async readSettings() { const v = await prefGet('settings'); return v ? JSON.parse(v) : {}; },
    async writeSettings(s) { await prefSet('settings', JSON.stringify(s)); },
    readSecret: name => prefGet('secret:' + name),
    writeSecret: (name, value) => prefSet('secret:' + name, value || null)
  };

  const crypto = VaultWebCrypto.createWebCrypto({
    subtle: window.crypto.subtle,
    getRandomValues: a => window.crypto.getRandomValues(a),
    argon2id: hashwasm.argon2id
  });

  const listeners = [];
  const engine = VaultEngine.createEngine({
    crypto, storage, remote: VaultWebDav,
    onSyncStatus: s => listeners.forEach(cb => { try { cb(s); } catch (_) {} })
  });

  // Mesmo formato de erro que o desktop: "[CODIGO] mensagem".
  const wrap = fn => async (...args) => {
    try { return await fn(...args); }
    catch (e) { throw new Error(e.code ? `[${e.code}] ${e.message}` : (e.message || String(e))); }
  };

  window.vaultAPI = {
    platform: 'android',
    status: wrap(() => engine.status()),
    unlock: wrap(p => engine.unlock(p)),
    create: wrap(p => engine.create(p)),
    lock: wrap(async () => engine.lock()),
    list: wrap(() => engine.list()),
    search: wrap(q => engine.search(q)),
    get: wrap(id => engine.get(id)),
    add: wrap(d => engine.add(d)),
    update: wrap((id, d) => engine.update(id, d)),
    remove: wrap(id => engine.remove(id)),
    copy: wrap(async (id, field) => { await Clipboard.write({ string: await engine.getSecret(id, field) }); return true; }),
    changeMaster: wrap((a, b) => engine.changeMaster(a, b)),
    getSettings: wrap(() => engine.getSettings()),
    setSettings: wrap(c => engine.setSettings(c)),
    getSyncConfig: wrap(() => engine.getSyncSettings()),
    setSyncConfig: wrap(c => engine.setSyncSettings(c || {})),
    disableSync: wrap(() => engine.disableSync()),
    testSync: wrap(c => engine.testSync(c || {})),
    syncNow: wrap(p => engine.sync({ password: p })),
    onSyncStatus: cb => listeners.push(cb),
    openUrl: wrap(async url => { if (!/^https?:\/\//i.test(url)) throw new Error('URL inválido.'); await Browser.open({ url }); return true; }),
    confirmDelete: async title => window.confirm(`Apagar "${title}"?\nEsta operação não pode ser anulada.`)
  };
})();
