// Gera a pasta www/ usada pelo Capacitor a partir da mesma interface do desktop (src/renderer).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'www');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const copy = (from, name) => fs.copyFileSync(path.join(root, from), path.join(out, name || path.basename(from)));
copy('src/renderer/app.js');
copy('src/renderer/style.css');
copy('src/shared/vault-engine.js');
copy('src/shared/web-crypto.js');
copy('src/shared/webdav.js');
copy('mobile/platform-capacitor.js');
copy('node_modules/hash-wasm/dist/argon2.umd.min.js', 'argon2.js');

let html = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
// O Argon2 em WebAssembly precisa de 'wasm-unsafe-eval'.
html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/,
  `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data:;">`);
html = html.replace('<meta name="viewport" content="width=device-width, initial-scale=1.0">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">');
const scripts = ['argon2.js', 'web-crypto.js', 'webdav.js', 'vault-engine.js', 'platform-capacitor.js'].map(s => `<script src="${s}"></script>`).join('\n  ');
if (!html.includes('<script src="app.js"></script>')) throw new Error('index.html: não encontrei <script src="app.js">');
html = html.replace('<script src="app.js"></script>', `${scripts}\n  <script src="app.js"></script>`);
fs.writeFileSync(path.join(out, 'index.html'), html);
console.log('www/ gerado.');
