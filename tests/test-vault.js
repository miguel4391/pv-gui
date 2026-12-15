const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { webcrypto } = require('crypto');
const { argon2id } = require('hash-wasm');
const { nodeCrypto, createNodeEngine, createFileStorage } = require('../src/vault-core');
const { createEngine, mergeVaults } = require('../src/shared/vault-engine');
const { createWebCrypto } = require('../src/shared/web-crypto');

const webCrypto = createWebCrypto({ subtle: webcrypto.subtle, getRandomValues: a => webcrypto.getRandomValues(a), argon2id });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'password-vault-test-'));
const PASSWORD = 'uma-master-password-segura';

/** Servidor WebDAV em memória com ETags, como um Nextcloud. */
function memoryRemote() {
  let file = null, version = 0;
  return {
    peek: () => file,
    async get() { return file === null ? { status: 'missing' } : { status: 'ok', etag: `"${version}"`, body: file }; },
    async put(_cfg, body, { etag, create }) {
      if (create && file !== null) return { status: 'conflict' };
      if (etag && etag !== `"${version}"`) return { status: 'conflict' };
      file = body; version++;
      return { status: 'ok', etag: `"${version}"` };
    }
  };
}

function device(remote, crypto = nodeCrypto) {
  const dir = tmp();
  return createEngine({ crypto, storage: createFileStorage({ vaultFile: path.join(dir, 'vault.enc') }), remote });
}
const titles = async e => (await e.list()).map(x => x.title).sort();
const SYNC_CFG = { url: 'https://dav.example.com/vault/vault.enc', username: 'u', password: 'p' };

const tests = {
  async 'operações básicas do cofre'() {
    const dir = tmp();
    const vault = createNodeEngine({ vaultFile: path.join(dir, 'vault.enc') });
    await vault.create(PASSWORD);
    assert.equal((await vault.status()).exists, true);
    vault.lock();
    await assert.rejects(vault.unlock('password-errada-123'), /incorreta/);
    await vault.unlock(PASSWORD);
    const created = await vault.add({ title: 'Teste', username: 'user', password: 'secret', command: 'ssh user@host', tags: ['teste'] });
    assert.equal(created.password, undefined);
    assert.equal((await vault.get(created.id)).password, 'secret');
    assert.equal((await vault.search('ssh')).length, 1);
    await vault.update(created.id, { notes: 'nota' });
    assert.equal((await vault.get(created.id)).notes, 'nota');
    await vault.remove(created.id);
    assert.equal((await vault.list()).length, 0);
  },

  async 'grupos pessoal/trabalho'() {
    const remote = memoryRemote();
    const pc = device(remote), casa = device(remote);
    await pc.setSyncSettings(SYNC_CFG); await casa.setSyncSettings(SYNC_CFG);
    await pc.unlock(PASSWORD);
    const w = await pc.add({ title: 'VPN', group: 'trabalho' });
    const legacy = await pc.add({ title: 'Antiga', tags: ['Pessoal', 'banco'] });   // criada agora sem grupo: a tag não conta
    const none = await pc.add({ title: 'Solta', group: 'inventado' });
    assert.equal(w.group, 'trabalho');
    assert.equal((await pc.get(legacy.id)).group, '');
    assert.equal(none.group, '');
    await pc.update(w.id, { group: 'pessoal' });
    assert.equal((await pc.get(w.id)).group, 'pessoal');
    await pc.sync();
    await casa.unlock(PASSWORD);
    assert.equal((await casa.get(w.id)).group, 'pessoal');
  },

  async 'entradas antigas herdam o grupo da tag'() {
    const file = path.join(tmp(), 'vault.enc');
    const e = createNodeEngine({ vaultFile: file });
    await e.create(PASSWORD);
    const a = await e.add({ title: 'Antiga', tags: ['Trabalho'] });
    const b = await e.add({ title: 'Outra', tags: ['pessoal', 'banco'] });
    e.lock();
    // Retirar o campo group do ficheiro, como se tivesse sido gravado pela versão anterior.
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    const key = await nodeCrypto.deriveKey(PASSWORD, c.kdf);
    const v = JSON.parse(await nodeCrypto.decrypt(c.encrypted, key));
    v.entries.forEach(x => delete x.group);
    c.encrypted = await nodeCrypto.encrypt(JSON.stringify(v), key);
    fs.writeFileSync(file, JSON.stringify(c));
    await e.unlock(PASSWORD);
    assert.equal((await e.get(a.id)).group, 'trabalho');
    assert.equal((await e.list()).find(x => x.id === b.id).group, 'pessoal');
    await e.update(a.id, { group: '' });                     // tirar do grupo é respeitado mesmo com a tag
    assert.equal((await e.get(a.id)).group, '');
  },

  async 'cofre criado no PC abre com a cripto do Android e vice-versa'() {
    const dir = tmp();
    const file = path.join(dir, 'vault.enc');
    const pc = createEngine({ crypto: nodeCrypto, storage: createFileStorage({ vaultFile: file }) });
    await pc.create(PASSWORD);
    await pc.add({ title: 'Do PC', password: 'p1' });
    const tablet = createEngine({ crypto: webCrypto, storage: createFileStorage({ vaultFile: file }) });
    await tablet.unlock(PASSWORD);
    assert.deepEqual(await titles(tablet), ['Do PC']);
    await tablet.add({ title: 'Do tablet', password: 'p2' });
    pc.lock();
    await pc.unlock(PASSWORD);
    assert.deepEqual(await titles(pc), ['Do PC', 'Do tablet']);
  },

  'merge: a edição mais recente ganha e os apagamentos propagam'() {
    const a = { entries: [{ id: '1', title: 'A', updatedAt: '2026-01-02' }, { id: '2', title: 'x', updatedAt: '2026-01-01' }], deleted: [] };
    const b = { entries: [{ id: '1', title: 'B', updatedAt: '2026-01-01' }], deleted: [{ id: '2', deletedAt: '2026-01-03' }] };
    const m = mergeVaults(a, b);
    assert.deepEqual(m.entries.map(e => e.title), ['A']);
    // Editar depois de apagado noutro lado recupera a entrada.
    const c = { entries: [{ id: '2', title: 'y', updatedAt: '2026-01-04' }], deleted: [] };
    assert.deepEqual(mergeVaults(m, c).entries.map(e => e.title).sort(), ['A', 'y']);
  },

  async 'sincronização entre dois dispositivos'() {
    const remote = memoryRemote();
    const pc = device(remote);
    await pc.setSyncSettings(SYNC_CFG);
    await pc.unlock(PASSWORD);              // cria o cofre e envia
    await pc.sync();
    assert.ok(remote.peek());
    const keep = await pc.add({ title: 'Banco' });
    const gone = await pc.add({ title: 'Antiga' });
    await pc.sync();

    const tablet = device(remote, webCrypto);
    await tablet.setSyncSettings(SYNC_CFG);
    await tablet.unlock(PASSWORD);          // descarrega o cofre do servidor
    assert.deepEqual(await titles(tablet), ['Antiga', 'Banco']);

    // Alterações em simultâneo nos dois lados.
    await tablet.add({ title: 'Wi-Fi' });
    await tablet.update(keep.id, { notes: 'do tablet' });
    await pc.remove(gone.id);
    await pc.add({ title: 'Email' });
    await tablet.sync();
    await pc.sync();
    await tablet.sync();
    assert.deepEqual(await titles(pc), ['Banco', 'Email', 'Wi-Fi']);
    assert.deepEqual(await titles(tablet), ['Banco', 'Email', 'Wi-Fi']);
    assert.equal((await pc.get(keep.id)).notes, 'do tablet');
  },

  async 'mudar a master password propaga para o outro dispositivo'() {
    const remote = memoryRemote();
    const pc = device(remote), tablet = device(remote);
    await pc.setSyncSettings(SYNC_CFG); await tablet.setSyncSettings(SYNC_CFG);
    await pc.unlock(PASSWORD); await pc.sync();
    await tablet.unlock(PASSWORD); await tablet.sync();
    const NEW = 'outra-master-password-forte';
    await pc.changeMaster(PASSWORD, NEW);
    await pc.sync({ password: PASSWORD });
    await pc.add({ title: 'Depois da mudança' }); await pc.sync();

    // Sessão aberta no tablet com a password antiga: pede a do servidor.
    await assert.rejects(tablet.sync(), e => e.code === 'REMOTE_PASSWORD');
    await tablet.sync({ password: NEW });
    assert.deepEqual(await titles(tablet), ['Depois da mudança']);
    tablet.lock();
    await tablet.unlock(NEW);
    await assert.rejects((async () => { tablet.lock(); await tablet.unlock(PASSWORD); })(), /incorreta/);
  },

  async 'juntar cofres criados em separado com a mesma master password'() {
    const remote = memoryRemote();
    const trabalho = device(remote), casa = device(remote);
    await casa.unlock(PASSWORD);                         // cofre próprio, sem sync
    await casa.add({ title: 'Só em casa' });
    casa.lock();
    await trabalho.setSyncSettings(SYNC_CFG);
    await trabalho.unlock(PASSWORD); await trabalho.add({ title: 'Do trabalho' }); await trabalho.sync();

    // Configurar o sync em casa com o cofre bloqueado, depois desbloquear.
    await casa.setSyncSettings(SYNC_CFG);
    await casa.unlock(PASSWORD);
    await casa.sync({ password: PASSWORD });
    assert.deepEqual(await titles(casa), ['Do trabalho', 'Só em casa']);
    await casa.add({ title: 'Nova em casa' });
    await casa.sync();                                   // sync "normal", sem password
    await trabalho.sync();
    assert.deepEqual(await titles(trabalho), ['Do trabalho', 'Nova em casa', 'Só em casa']);
  },

  async 'configurar o sync com o cofre já desbloqueado e cifra diferente'() {
    const remote = memoryRemote();
    const trabalho = device(remote), casa = device(remote);
    await trabalho.setSyncSettings(SYNC_CFG);
    await trabalho.unlock(PASSWORD); await trabalho.add({ title: 'Do trabalho' }); await trabalho.sync();
    await casa.unlock(PASSWORD); await casa.add({ title: 'Só em casa' });
    await casa.setSyncSettings(SYNC_CFG);               // dispara um sync sem password
    await assert.rejects(casa.sync(), e => e.code === 'REMOTE_PASSWORD');
    await casa.sync({ password: PASSWORD });             // o que a janela "master password do servidor" faz
    assert.deepEqual(await titles(casa), ['Do trabalho', 'Só em casa']);
    await casa.sync();
  },

  async 'desbloquear com a password nova num dispositivo ainda com a antiga'() {
    const remote = memoryRemote();
    const pc = device(remote), tablet = device(remote);
    await pc.setSyncSettings(SYNC_CFG); await tablet.setSyncSettings(SYNC_CFG);
    await pc.unlock(PASSWORD); await pc.sync();
    await tablet.unlock(PASSWORD); await tablet.sync(); tablet.lock();
    const NEW = 'outra-master-password-forte';
    await pc.changeMaster(PASSWORD, NEW); await pc.sync({ password: PASSWORD });
    await tablet.unlock(NEW);
    assert.equal((await tablet.status()).exists, true);
  }
};

(async () => {
  let failed = 0;
  for (const [name, fn] of Object.entries(tests)) {
    try { await fn(); console.log(`ok   ${name}`); }
    catch (e) { failed++; console.error(`FAIL ${name}\n`, e); }
  }
  if (failed) { console.error(`${failed} teste(s) falharam.`); process.exit(1); }
  console.log('Todos os testes passaram.');
})();
