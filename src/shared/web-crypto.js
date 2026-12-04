/*
 * Implementação da cripto do cofre com WebCrypto + Argon2id em WASM (hash-wasm).
 * Produz exatamente o mesmo formato que a versão Node (argon2 nativo + crypto):
 * AES-256-GCM com IV de 12 bytes e tag de 16 bytes guardada à parte, tudo em base64.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VaultWebCrypto = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TAG_BYTES = 16;

  function toB64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function fromB64(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /** argon2id: função do hash-wasm (global hashwasm.argon2id no browser, require('hash-wasm').argon2id no Node). */
  function createWebCrypto({ subtle, getRandomValues, argon2id }) {
    return {
      async deriveKey(password, kdf) {
        const raw = await argon2id({
          password, salt: fromB64(kdf.salt),
          parallelism: kdf.parallelism, iterations: kdf.timeCost, memorySize: kdf.memoryCost,
          hashLength: kdf.hashLength, outputType: 'binary'
        });
        return subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
      },
      async encrypt(text, key) {
        const iv = getRandomValues(new Uint8Array(12));
        const out = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)));
        return { iv: toB64(iv), tag: toB64(out.subarray(out.length - TAG_BYTES)), data: toB64(out.subarray(0, out.length - TAG_BYTES)) };
      },
      async decrypt(payload, key) {
        const data = fromB64(payload.data), tag = fromB64(payload.tag);
        const joined = new Uint8Array(data.length + tag.length);
        joined.set(data); joined.set(tag, data.length);
        const plain = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(payload.iv) }, key, joined);
        return new TextDecoder().decode(plain);
      },
      async randomBase64(n) { return toB64(getRandomValues(new Uint8Array(n))); },
      async uuid() {
        if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
        const b = getRandomValues(new Uint8Array(16));
        b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
        const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
      }
    };
  }

  return { createWebCrypto };
});
