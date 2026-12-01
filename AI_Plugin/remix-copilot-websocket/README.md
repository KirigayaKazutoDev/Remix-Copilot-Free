# Remix Copilot – WebSocket

Eigenständiger Remix-WebSocket-Host mit optionalem lokalem Chatfenster. `@remix-project/plugin-ws` stellt den Remix-Plugin-Client auf einer `ws`-Verbindung bereit; der Copilot-Host verwendet denselben Client für `read_current_file`, `write_file` und `compile_contract`. HTTP für das Begleit-UI und WebSocket für Remix sind separate Loopback-Listener.

## Voraussetzungen und Installation

- Node.js `^20.19.0` oder `>=22.12.0`
- Remix IDE sowie ein angemeldetes GitHub-Copilot-Konto/Copilot-CLI

```powershell
gh auth login
gh auth status
npm install
npm run build
npm start
```

Melde dich mit `gh auth login` bei dem GitHub-Konto an, das Copilot-Zugriff hat; `gh auth status` muss dieses Konto anzeigen. Die Anmeldung in Remix oder VS Code wird nicht automatisch an den lokalen Node-Prozess weitergereicht. Das SDK nutzt zuerst `COPILOT_GITHUB_TOKEN`, danach `GH_TOKEN`/`GITHUB_TOKEN`; ohne diese Variablen versucht es die lokale GitHub-CLI-Anmeldung. Bei Authentifizierungsfehlern kannst du das Token im PowerShell-Fenster setzen, bevor du den Host startest:

```powershell
$env:COPILOT_GITHUB_TOKEN = & 'C:\Program Files\GitHub CLI\gh.exe' auth token
npm start
```

Token niemals ausgeben, teilen oder committen. Bei `gh` nicht gefunden installiere zuerst GitHub CLI. Standard-Adressen: Remix-WebSocket `ws://127.0.0.1:3003`, Chat-UI `http://127.0.0.1:3002/`. Ports lassen sich mit `WS_PORT` und `HTTP_PORT` ändern. Der Host bindet nur an `127.0.0.1`.

> Hinweis: `@github/copilot-sdk` ist auf npm als veraltet gekennzeichnet; die aktuelle Nachfolgeveröffentlichung heißt `@microsoft/copilot-sdk`. Dieses Projekt nutzt absichtlich das angeforderte `@github/copilot-sdk` und dessen `sendAndWait`-API.

## Remix verbinden

1. Starte den Server und öffne das Plugin Manager Panel in Remix.
2. Wähle **Connect to a Local Plugin** und erstelle das Profil:
   - **Name:** `remix-copilot-websocket`
   - **Display name:** `Copilot WebSocket`
   - **URL:** `ws://127.0.0.1:3003`
   - Falls Remix nach dem Verbindungstyp fragt: **WebSocket**; Position: Seitenpanel.
3. Bestätige und aktiviere das Plugin. Im Server-Terminal muss `Remix-Plugin-WebSocket verbunden.` erscheinen.
4. Öffne `http://127.0.0.1:3002/` in einem Browser-Tab, um Prompts an Copilot zu senden. Das UI zeigt Fehler an, wenn Remix nicht verbunden ist.

Remix-Versionen mit expliziter Profilverwaltung können denselben Connector als lokales Pluginprofil eintragen. Verwende dabei die WebSocket-URL (nicht die HTTP-UI-Adresse). Der Connector sendet das Plugin-Protokoll direkt an Remix; es gibt keinen zusätzlichen HTTP-Proxy.

`remix-plugin-profile.json` dokumentiert die Felder `name`, `displayName`, `url`, `description` und `version`. Es ist eine Profilreferenz für den lokalen Plugin-Dialog, kein automatischer Import. Standardmäßig akzeptiert der WS-Listener die aktuellen Remix-Web-Ursprünge sowie `file://` für die Remix-IDE-Desktop-App. Für eine selbst gehostete IDE kannst du die erlaubten Browser-Origin-Werte über `ALLOWED_ORIGINS` als kommagetrennte Liste setzen.

**Sicherheit:** `file://` ist kein eindeutiger Origin pro Datei. Es wird hier benötigt, damit die Desktop-App die lokale WebSocket-Verbindung aufbauen kann. Der Plugin-Host bindet nur an `127.0.0.1`; lasse ihn trotzdem nur laufen, wenn du ihn verwendest, und öffne keine unbekannten lokalen HTML-Dateien, während er aktiv ist.

Wenn Remix eine WebSocket-Verbindung mit **403** ablehnt, hat der Server-Origin-Allowlist den `Origin`-Header des Browsers nicht zugelassen. Der genaue abgewiesene Origin wird im Server-Terminal ausgegeben. Trage genau diesen Origin (ohne abschließenden Schrägstrich oder Pfad) vor dem Serverstart ein, zum Beispiel in PowerShell:

```powershell
$env:ALLOWED_ORIGINS = "https://dein-remix-host.example"
npm start
```

Mehrere Origins kannst du kommasepariert angeben. Die Variable muss im selben PowerShell-Fenster gesetzt werden, in dem `npm start` läuft. Stoppe vorher einen bereits laufenden Plugin-Server und starte ihn nach der Änderung neu.

Nach dem WebSocket-Handshake fragt der Host automatisch `fileManager.getCurrentFile` und – wenn eine Datei geöffnet ist – `fileManager.readFile` an, damit Remix den Dateizugriff zur Freigabe vorlegen kann. Bestätige den Dialog in Remix. Wenn keine Datei ausgewählt ist, zeigt das Begleit-UI diesen Zustand an; öffne dann eine Datei im Remix-Editor, bevor du nach ihrem Inhalt fragst. `fileManager.writeFile` wird erst angefragt, wenn du Copilot ausdrücklich um eine Dateiänderung bittest. Bei Verbindungsabbruch schlagen Tool-Aufrufe mit einer klaren Fehlermeldung fehl; nach erneutem Aktivieren kann Remix die Verbindung neu aufbauen.

## Betrieb

- Health-Check: `http://127.0.0.1:3002/api/health`
- `npm run build` baut das Begleit-UI und prüft TypeScript.
- Beenden mit `Ctrl+C`; Copilot-Session, SDK-Client und beide Listener werden geschlossen.

Der Prompt-Endpunkt wartet mit `session.sendAndWait({ prompt })` auf die finale Nachricht. Das SDK bietet zusätzlich `assistant.message_start`/`assistant.message_delta`-Events für Streaming; die Begleit-UI zeigt hier die vollständige Antwort nach Abschluss.
