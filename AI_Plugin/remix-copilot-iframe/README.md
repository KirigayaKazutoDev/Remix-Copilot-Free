# Remix Copilot – Iframe

Lokales Remix-Seitenpanel mit einem Node.js-Host für `@github/copilot-sdk`. Das Frontend wird vom selben Loopback-Server ausgeliefert; Chat- und Remix-Tool-Aufrufe bleiben damit Same-Origin. Die SDK-Tools `read_current_file`, `write_file` und `compile_contract` werden über eine lokale Tool-Bridge vom Iframe ausgeführt.

## Voraussetzungen und Installation

- Node.js `^20.19.0` oder `>=22.12.0` (Voraussetzung der aktuellen SDK-Linie)
- Remix IDE im Browser sowie ein angemeldetes GitHub-Copilot-Konto/Copilot-CLI
- Falls noch nicht geschehen:
```plain
npm install -g @github/copilot
```
oder
```plain
& "$env:LOCALAPPDATA\Microsoft\WindowsApps\winget.exe" install --id GitHub.cli --exact
```
ausführen, um die Copilot-CLI zu installieren
- Paket installieren und Frontend bauen:

```powershell
Set-Location .\AI_Plugin\remix-copilot-iframe
& 'C:\Program Files\GitHub CLI\gh.exe' auth login
& 'C:\Program Files\GitHub CLI\gh.exe' auth status
npm install
npm run build
npm start
```

Melde dich mit `gh auth login` bei dem GitHub-Konto an, das Copilot-Zugriff hat; `gh auth status` muss dieses Konto anzeigen. Die Anmeldung in Remix oder VS Code wird nicht automatisch an den lokalen Node-Prozess weitergereicht. Das SDK nutzt zuerst `COPILOT_GITHUB_TOKEN`, danach `GH_TOKEN`/`GITHUB_TOKEN`; ohne diese Variablen versucht es die lokale GitHub-CLI-Anmeldung. Falls der automatische Login wie bei `No GitHub OAuth token or Copilot HMAC key provided` nicht greift, setze das Token nur für dieses PowerShell-Fenster (nicht in eine Datei):

```powershell
$env:COPILOT_GITHUB_TOKEN = & 'C:\Program Files\GitHub CLI\gh.exe' auth token
npm start
```

Token niemals ausgeben, teilen oder committen. Bei `gh` nicht gefunden installiere zuerst GitHub CLI. Der Server bindet ausschließlich an `127.0.0.1:3001`; `PORT` kann den lokalen HTTP-Port ändern.

> Hinweis: `@github/copilot-sdk` ist auf npm als veraltet gekennzeichnet; der Nachfolger wird unter `@microsoft/copilot-sdk` veröffentlicht. Diese Variante behält das vom Auftrag verlangte Paket und dessen `sendAndWait`-Session-API bei.

## Remix verbinden

1. Öffne `http://127.0.0.1:3001/` im Browser und prüfe, ob die Iframe-Seite antwortet.
2. Öffne Remix in einer Umgebung, die ein lokales HTTP-Iframe zulässt. Browser blockieren gemischte Inhalte ggf., wenn Remix selbst über HTTPS läuft.
3. Öffne im Plugin Manager **Connect to a Local Plugin** und erstelle ein Profil mit:
   - **Name:** `remix-copilot-iframe`
   - **Display name:** `Copilot`
   - **URL:** `http://127.0.0.1:3001/`
   - **Position/Location:** Seitenpanel (falls die Remix-Version danach fragt)
4. Bestätige das Profil. Das Plugin erscheint in der Seitenleiste; dort Chat-Prompts eingeben.

Bei jeder Chat-Nachricht liest das Iframe die aktuell ausgewählte Datei frisch über `fileManager.getCurrentFile` und `fileManager.readFile` und übergibt Pfad und Inhalt als Kontext an den ausgewählten Anbieter. Die Datei wird damit an GitHub Copilot oder – bei Auswahl von Ollama – an den lokalen Ollama-Server übermittelt. Dateien über 120.000 Zeichen werden nicht als Prompt-Kontext gesendet.

Beim Laden des Panels prüft das Plugin den Dateizugriff; mit **Remix-Zugriff anfragen** kannst du die Prüfung erneut starten. Beide Anbieter können die Remix-Werkzeuge `read_current_file`, `write_file` und `compile_contract` verwenden. Ollama fordert Werkzeuge über sein natives Tool-Calling an; die Iframe-Bridge führt sie in Remix aus und gibt das Ergebnis an Ollama zurück. Nach `write_file` wird die Datei frisch gelesen und der neue Inhalt zurückgegeben. Änderungen werden nur geschrieben, wenn der Benutzer ausdrücklich darum bittet. Remix kann für Datei- und Compilerzugriffe Berechtigungen abfragen; Fehler werden an den jeweiligen Anbieter zurückgegeben.

## Ollama lokal verwenden

1. Installiere Ollama und starte den lokalen Server. Standardmäßig erwartet das Backend die Ollama-API unter `http://127.0.0.1:11434`.
2. Lade mindestens ein Modell herunter, zum Beispiel mit `ollama pull qwen3:8b` (Modellname nach Bedarf anpassen).
3. Wähle im Plugin **Ollama (lokal)**. Die verfügbaren Modelle werden geladen; **↻** aktualisiert die Liste nach `ollama pull` oder `ollama rm`.
4. Wähle das gewünschte Modell und sende deinen Prompt. Ohne erreichbaren Ollama-Server oder ohne geladene Modelle wird die Sende-Schaltfläche deaktiviert.

Das Backend ruft Ollama direkt von Node.js aus auf; ein Browser-CORS-Proxy ist dafür nicht erforderlich. Ollama-Konversationen behalten lokal im Iframe die letzten 20 Nachrichten. Der ausgewählte Remix-Dateiinhalt wird bei jeder Anfrage aktuell eingelesen und mitgesendet. Wenn ein Ollama-Modell Tool-Calling unterstützt, kann es außerdem weitere Dateien lesen, ausdrücklich angeforderte Änderungen schreiben und Solidity-Verträge kompilieren. Das Backend begrenzt eine Anfrage auf 12 Tool-Aufrufe und 8 Tool-Runden.

`remix-plugin-profile.json` enthält die lokalen Profilfelder (`name`, `displayName`, `url`, `description`, `version`) als Referenz für den Dialog **Connect to a Local Plugin**. Die Datei ist kein IDE-Import, sondern dokumentiert dieselben Werte im JSON-Format.

## Betrieb

- Health-Check: `http://127.0.0.1:3001/api/health`
- `npm run build` baut die Browserdateien und prüft die TypeScript-Typen.
- Beenden mit `Ctrl+C`; dabei werden eine gestartete Copilot-Session und der Client geschlossen.

Die Implementierung nutzt `session.sendAndWait({ prompt })` für eine vollständige Antwort pro HTTP-Aufruf. Die SDK stellt außerdem typisierte Session-Events wie `assistant.message_start` und `assistant.message_delta` für inkrementelles Streaming bereit; die UI dieses Projekts benötigt dafür keinen dauerhaften Stream.
