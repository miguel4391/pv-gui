// Adaptadores Node (Electron) para o motor partilhado em shared/vault-engine.js.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const argon2 = require('argon2');
const { createEngine } = require('./shared/vault-engine');
const webdav = require('./shared/webdav');

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;

function getVaultFile() {
  return path.resolve(process.env.VAULT_FILE || path.join(process.cwd(), 'vault.enc'));
}

const nodeCrypto = {
  async deriveKey(password, kdf) {
    return argon2.hash(password, {
      type: argon2.argon2id, memoryCost: kdf.memoryCost, timeCost: kdf.timeCost, parallelism: kdf.parallelism,
      hashLength: kdf.hashLength, salt: Buffer.from(kdf.salt, 'base64'), raw: true
    });
  },
  async encrypt(text, key) {
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    const data = Buffer.concat([cipher.update(Buffer.from(text, 'utf8')), cipher.final()]);
    return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
  },
  async decrypt(payload, key) {
    const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(payload.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]).toString('utf8');
  },
  async randomBase64(n) { return crypto.randomBytes(n).toString('base64'); },
  async uuid() { return crypto.randomUUID(); }
};

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
  if (fs.existsSync(file) && file.endsWith('.enc')) fs.copyFileSync(file, `${file}.bak`);
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
    if (fs.existsSync(`${file}.bak`)) fs.chmodSync(`${file}.bak`, 0o600);
  } catch (_) {}
}

/**
 * secretCodec: { encode(string) -> string, decode(string) -> string } para cifrar a password WebDAV
 * no disco (no Electron usa safeStorage/DPAPI). Por omissão guarda em claro.
 */
function createFileStorage({ vaultFile = getVaultFile(), secretCodec } = {}) {
  const settingsFile = path.join(path.dirname(vaultFile), 'settings.json');
  const codec = secretCodec || { encode: s => s, decode: s => s };
  const readJson = () => { try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { return {}; } };
  const writeJson = obj => writeAtomic(settingsFile, JSON.stringify(obj, null, 2));
  return {
    async readVault() { return fs.existsSync(vaultFile) ? fs.readFileSync(vaultFile, 'utf8') : null; },
    async writeVault(text) { writeAtomic(vaultFile, text); },
    async vaultLocation() { return vaultFile; },
    async readSettings() { const s = readJson(); delete s.secrets; return s; },
    async writeSettings(s) { const cur = readJson(); writeJson({ ...s, secrets: cur.secrets }); },
    async readSecret(name) {
      const v = readJson().secrets?.[name];
      if (!v) return null;
      try { return codec.decode(v); } catch { return null; }
    },
    async writeSecret(name, value) {
      const cur = readJson();
      cur.secrets = { ...(cur.secrets || {}) };
      if (value) cur.secrets[name] = codec.encode(value); else delete cur.secrets[name];
      writeJson(cur);
    }
  };
}

function createNodeEngine({ vaultFile, secretCodec, remote = webdav, onSyncStatus } = {}) {
  return createEngine({ crypto: nodeCrypto, storage: createFileStorage({ vaultFile, secretCodec }), remote, onSyncStatus });
}

module.exports = { getVaultFile, nodeCrypto, createFileStorage, createNodeEngine };
