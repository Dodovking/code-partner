# CodePartner

Gemeinsamer Coding-Assistent für **Java, Python, Lua und SQL** – als Windows-Desktop-App, komplett auf Deutsch.
Du schreibst Code, besprichst ihn mit der KI, prüfst jeden Vorschlag als Vorher/Nachher-Vergleich und gibst
ganze Aufgaben an Agenten ab, die in einer eigenen Kopie arbeiten. Deine Dateien ändern sich nur, wenn du zustimmst.

## Installation (Windows 10/11)

PowerShell öffnen und ausführen:

```powershell
irm https://raw.githubusercontent.com/Dodovking/code-partner/main/scripts/install.ps1 | iex
```

Das Skript installiert bei Bedarf Git und [Ollama](https://ollama.com), lädt passende lokale Modelle für deinen Rechner
und startet den Installer der neuesten Version. Alternativ den Installer direkt unter *Releases* herunterladen.

## Was CodePartner kann

| Bereich | Funktionen |
|---|---|
| Editor | VS-Code-Editor (Monaco), graue Vorschläge beim Tippen (Tab übernimmt), Syntaxprüfung für Java/Python/Lua (tree-sitter) und SQL (SQLite), Randhinweise (z. B. SQL-Injection, fehlende Fehlerbehandlung, doppelte Funktionen, Lua-Globale), Schnellkorrekturen |
| Rechtsklick auf Code | Erklär mir das · Mach das schneller · Verbessern · Fehler finden · Tests schreiben · Kommentieren · Frage zur Auswahl · Als Aufgabe delegieren · SQL auf Test-Kopie |
| Assistenten-Panel | Chat mit Wissen über das ganze Projekt, Vorschläge als Diff (rechte Seite vor dem Übernehmen bearbeitbar), Befehle per Klick ins Terminal, Stil- und Projektgedächtnis („MERKEN“), Lernmodus |
| Aufgaben-Board | Wartet → Läuft → Rückfrage → Bereit zur Prüfung → Fertig; jede Aufgabe in eigenem Git-Branch/Worktree, parallel, Live-Protokoll, automatische Tests, Feedback-Runden, Übernehmen per Klick, Konflikte pro Datei lösen, Zurücknehmen |
| Sicherheit | Kritische Befehle (Löschen, Force-Push …) und SQL (DROP, DELETE …) brauchen Bestätigung; SQL läuft zuerst auf einer Test-Kopie; vor echten DB-Änderungen wird gesichert; alles ist über Git-Versionen rückgängig zu machen |
| Unten | Probleme-Liste, integriertes Terminal, SQL-Test mit Abfrageplan und Index-Tipps |

## KI-Modelle

Standard ist **lokal über Ollama** – kostenlos und ohne dass Code den Rechner verlässt. Empfohlen:
`qwen2.5-coder:7b`/`14b` für Chat und Aufgaben, `qwen2.5-coder:1.5b` für die grauen Vorschläge,
`qwen3:4b-instruct` für schwächere Rechner. Unter ⚙ Einstellungen lassen sich Gemini, OpenAI, Claude, OpenRouter und
DeepSeek mit eigenem API-Schlüssel zuschalten (Schlüssel werden verschlüsselt gespeichert).

## Entwicklung

```bash
npm ci
npm start          # bauen und starten
npm run typecheck
npm test           # Unit-Tests
npm run e2e        # Ende-zu-Ende mit lokalem Ollama-Modell (ohne Oberfläche)
npm run dist:win   # Windows-Installer nach release/
```

Aufbau: `src/core` (Projekt, Git, Sprachen, KI, Assistent, Aufgaben – ohne Electron, testbar), `src/main`
(Electron-Hauptprozess, IPC), `src/renderer` (React-Oberfläche). Ein Tag `v*` baut per GitHub Actions den Installer
und veröffentlicht ihn als Release.
