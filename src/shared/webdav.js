/*
 * Cliente WebDAV mínimo (GET/PUT com ETag) baseado em fetch.
 * No Electron corre no processo principal (fetch do Node); no Android o fetch é
 * encaminhado pelo CapacitorHttp (pedido nativo, sem restrições de CORS).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VaultWebDav = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TIMEOUT_MS = 20000;

  function basicAuth(user, pass) {
    const bytes = new TextEncoder().encode(`${user}:${pass}`);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return 'Basic ' + btoa(bin);
  }

  async function request(cfg, method, { body, headers = {} } = {}) {
    const h = { 'Cache-Control': 'no-cache', ...headers };
    if (cfg.username || cfg.password) h.Authorization = basicAuth(cfg.username || '', cfg.password || '');
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT_MS) : null;
    let res;
    try {
      res = await fetch(cfg.url, { method, headers: h, body, signal: ctrl?.signal, cache: 'no-store' });
    } catch (e) {
      throw new Error(e && e.name === 'AbortError' ? 'O servidor não respondeu a tempo.' : `Sem ligação ao servidor (${e.message || e}).`);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) throw new Error('Credenciais WebDAV rejeitadas pelo servidor.');
    return res;
  }

  function etagOf(res) { return res.headers.get('etag') || res.headers.get('ETag') || null; }

  async function get(cfg) {
    const res = await request(cfg, 'GET');
    if (res.status === 404) return { status: 'missing' };
    if (!res.ok) throw new Error(`Erro do servidor ao ler o cofre (HTTP ${res.status}).`);
    let body = await res.text();
    if (body && typeof body !== 'string') body = JSON.stringify(body);
    return { status: 'ok', etag: etagOf(res), body };
  }

  async function put(cfg, body, { etag, create } = {}) {
    const headers = { 'Content-Type': 'application/octet-stream' };
    if (create) headers['If-None-Match'] = '*';
    else if (etag) headers['If-Match'] = etag;
    const res = await request(cfg, 'PUT', { body, headers });
    if (res.status === 412) return { status: 'conflict' };
    if (res.status === 409) throw new Error('A pasta indicada no endereço WebDAV não existe no servidor. Crie-a primeiro.');
    if (!res.ok) throw new Error(`Erro do servidor ao gravar o cofre (HTTP ${res.status}).`);
    let newEtag = etagOf(res);
    if (!newEtag) {
      // Alguns servidores não devolvem ETag no PUT: pedir com HEAD.
      try { newEtag = etagOf(await request(cfg, 'HEAD')); } catch (_) { newEtag = null; }
    }
    return { status: 'ok', etag: newEtag };
  }

  return { get, put };
});
