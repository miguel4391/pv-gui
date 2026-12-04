# Password Vault 2.0

Aplicação desktop (Windows) e Android para guardar passwords, comandos, URLs, tags e notas num cofre cifrado, com sincronização opcional por WebDAV.

## Segurança

- Argon2id para derivação da chave a partir da master password.
- AES-256-GCM para cifrar o conteúdo do cofre.
- Master password nunca é guardada.
- Cada gravação usa um IV aleatório.
- O ficheiro `vault.enc` e o backup são criados com permissões restritas quando suportado pelo sistema.
- Backup automático em `vault.enc.bak` antes de substituir o cofre.
- O renderer Electron não tem acesso direto ao filesystem ou ao módulo de criptografia.
- `contextIsolation` e `nodeIntegration: false` estão ativos.
- A sincronização só transfere o ficheiro já cifrado: o servidor nunca vê as passwords nem a master password.

## Instalação

Requer Node.js 20 ou superior.

```bash
npm install
npm start
```

## Testes

```bash
npm test
```

## Local do cofre

Por defeito: `vault.enc` na pasta onde a aplicação é iniciada.

Para definir outro local:

```bash
VAULT_FILE="/caminho/para/vault.enc" npm start
```

## Primeira utilização

No primeiro arranque, a aplicação pede uma master password com pelo menos 12 caracteres e cria o cofre.

Depois de desbloqueado é possível criar, editar, apagar, pesquisar e copiar credenciais e comandos.

## Sincronização entre dispositivos (WebDAV)

O mesmo `vault.enc` pode ser usado no PC e no tablet Android através de um servidor WebDAV
(Nextcloud, ownCloud, Koofr, pCloud, Synology, …).

1. No servidor, crie uma pasta (ex.: `Cofre`) e uma *app password* (Nextcloud: Definições → Segurança).
2. Na app, em **Definições → Sincronização (WebDAV) → Configurar** (ou no ecrã de bloqueio, em
   **Sincronização WebDAV…**), indique o endereço completo do ficheiro, por exemplo
   `https://cloud.exemplo.pt/remote.php/dav/files/UTILIZADOR/Cofre/vault.enc`, o utilizador e a app password.
3. Use exatamente o mesmo endereço nos outros dispositivos. Num dispositivo novo, configure a sincronização
   **antes** do primeiro desbloqueio: o cofre é descarregado do servidor.

Como funciona:

- Sincroniza ao desbloquear, depois de cada alteração, ao voltar à app e no botão **Sincronizar**.
- As alterações são juntadas entrada a entrada (ganha a edição mais recente; as entradas apagadas
  propagam-se). Alterações feitas offline são enviadas na sincronização seguinte.
- Cada envio usa `If-Match` (ETag), para nunca substituir alterações feitas entretanto noutro dispositivo.
- Se a master password for alterada num dispositivo, os outros pedem a nova password na sincronização
  seguinte (ou basta desbloqueá-los já com a nova).
- A password WebDAV fica cifrada com a proteção do Windows (DPAPI) no desktop e no armazenamento privado
  da app no Android. Por ser uma *app password*, só dá acesso a ficheiros, e o cofre está sempre cifrado.

## Android (tablet)

A app Android usa a mesma interface (`src/renderer`) dentro de [Capacitor](https://capacitorjs.com).
O motor do cofre (`src/shared/vault-engine.js`) é o mesmo do desktop. No Android, a cripto é feita com
Argon2id em WebAssembly e AES-256-GCM (WebCrypto), e o ficheiro gerado é compatível com o do desktop.

Requisitos: [Android Studio](https://developer.android.com/studio) (inclui o Android SDK e o JDK que o Gradle usa).

```bash
npm install
npm run mobile:build   # gera www/ a partir de src/renderer e copia para o projeto android/
npm run mobile:open    # abre o projeto no Android Studio
```

No Android Studio: ligue o tablet por USB (com a depuração USB ativa) e carregue em **Run**. Para gerar
um APK: **Build → Generate Signed App Bundle / APK…**.

Depois de alterar a interface ou o motor, volte a correr `npm run mobile:build`.

Notas de segurança no Android: capturas de ecrã bloqueadas (`FLAG_SECURE`), backups automáticos desligados
e o cofre guardado no armazenamento privado da app.

## Estrutura

- `src/shared/vault-engine.js`: lógica do cofre e da sincronização (partilhada)
- `src/shared/web-crypto.js`: cripto em WebCrypto + Argon2 WASM (Android)
- `src/shared/webdav.js`: cliente WebDAV (partilhado)
- `src/vault-core.js`: cripto nativa e ficheiros (desktop)
- `mobile/platform-capacitor.js`: `window.vaultAPI` para Android
- `android/`: projeto Android Studio gerado pelo Capacitor
