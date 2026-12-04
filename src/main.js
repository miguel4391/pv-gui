const { app, BrowserWindow, ipcMain, dialog, clipboard, shell, safeStorage } = require('electron');
const path = require('path');
const { createNodeEngine } = require('./vault-core');

// A password WebDAV fica cifrada com a proteção do sistema operativo (DPAPI no Windows).
const secretCodec = {
  encode: s => safeStorage.isEncryptionAvailable() ? 'safe:' + safeStorage.encryptString(s).toString('base64') : 'plain:' + s,
  decode: v => v.startsWith('safe:') ? safeStorage.decryptString(Buffer.from(v.slice(5), 'base64')) : v.replace(/^plain:/, '')
};

let mainWindow;
const engine = createNodeEngine({
  secretCodec,
  onSyncStatus: status => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('sync:status', status); }
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 620,
    backgroundColor: '#f5f7fb',
    title: 'Password Vault',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// Os erros passam para o renderer com o código (ex.: REMOTE_PASSWORD) no início da mensagem.
function handle(channel, fn) {
  ipcMain.handle(channel, async (...args) => {
    try { return await fn(...args); }
    catch (e) { throw new Error(e.code ? `[${e.code}] ${e.message}` : e.message); }
  });
}

handle('vault:status', () => engine.status());
handle('vault:unlock', (_, password) => engine.unlock(password));
handle('vault:create', (_, password) => engine.create(password));
handle('vault:lock', () => engine.lock());
handle('vault:list', () => engine.list());
handle('vault:search', (_, q) => engine.search(q));
handle('vault:get', (_, id) => engine.get(id));
handle('vault:add', (_, data) => engine.add(data));
handle('vault:update', (_, id, data) => engine.update(id, data));
handle('vault:delete', (_, id) => engine.remove(id));
handle('vault:copy', async (_, id, field) => { clipboard.writeText(await engine.getSecret(id, field)); return true; });
handle('vault:change-master', (_, currentPassword, newPassword) => engine.changeMaster(currentPassword, newPassword));
handle('settings:get', () => engine.getSettings());
handle('settings:set', (_, changes) => engine.setSettings(changes));
handle('sync:get-config', () => engine.getSyncSettings());
handle('sync:set-config', (_, cfg) => engine.setSyncSettings(cfg || {}));
handle('sync:disable', () => engine.disableSync());
handle('sync:test', (_, cfg) => engine.testSync(cfg || {}));
handle('sync:now', (_, password) => engine.sync({ password }));
handle('system:open-url', async (_, url) => { if (!/^https?:\/\//i.test(url)) throw new Error('URL inválido.'); await shell.openExternal(url); return true; });
handle('system:confirm-delete', async (_, title) => { const result = await dialog.showMessageBox(mainWindow, { type: 'warning', buttons: ['Cancelar', 'Apagar'], defaultId: 0, cancelId: 0, title: 'Apagar entrada', message: `Apagar "${title}"?`, detail: 'Esta operação não pode ser anulada.' }); return result.response === 1; });

app.whenReady().then(() => { createWindow(); app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); }); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { engine.lock(); });
