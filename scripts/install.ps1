# CodePartner – Installation für Windows 10/11
# Aufruf (PowerShell):  irm https://raw.githubusercontent.com/Dodovking/code-partner/main/scripts/install.ps1 | iex
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Schritt($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }
function Hat($cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function WingetInstall($id, $name) {
  if (-not (Hat 'winget')) { Write-Warning "winget fehlt – bitte $name selbst installieren."; return }
  winget install --id $id -e --silent --accept-package-agreements --accept-source-agreements | Out-Null
}

Schritt 'Git prüfen (für Aufgaben, Versionen und Rückgängig)'
if (Hat 'git') { Write-Host 'Git ist vorhanden.' } else { WingetInstall 'Git.Git' 'Git' }

Schritt 'Ollama prüfen (lokale KI, kostenlos)'
if (Hat 'ollama' -or (Test-Path "$env:LOCALAPPDATA\Programs\Ollama\ollama.exe")) { Write-Host 'Ollama ist vorhanden.' } else { WingetInstall 'Ollama.Ollama' 'Ollama' }
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User') + ";$env:LOCALAPPDATA\Programs\Ollama"

Schritt 'Passende Modelle wählen'
$ramGb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
$vramGb = 0
try { $vramGb = [math]::Round(((Get-CimInstance Win32_VideoController | Measure-Object AdapterRAM -Maximum).Maximum) / 1GB) } catch {}
try { $n = (& nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>$null | Select-Object -First 1); if ($n) { $vramGb = [math]::Round([int]$n / 1024) } } catch {}
if ($vramGb -ge 20) { $chat = 'qwen2.5-coder:32b' } elseif ($vramGb -ge 10 -or $ramGb -ge 32) { $chat = 'qwen2.5-coder:14b' } elseif ($vramGb -ge 6 -or $ramGb -ge 16) { $chat = 'qwen2.5-coder:7b' } else { $chat = 'qwen3:4b-instruct' }
$ergaenzung = if ($vramGb -ge 6) { 'qwen2.5-coder:1.5b' } else { 'qwen2.5-coder:0.5b' }
Write-Host "Arbeitsspeicher: $ramGb GB, Grafikspeicher: $vramGb GB -> Chat: $chat, Tab-Vorschläge: $ergaenzung"

if (Hat 'ollama') {
  Schritt "Modelle herunterladen (einmalig, kann dauern)"
  try { Start-Process ollama -ArgumentList 'serve' -WindowStyle Hidden -ErrorAction SilentlyContinue } catch {}
  Start-Sleep -Seconds 3
  ollama pull $ergaenzung
  ollama pull $chat
} else { Write-Warning 'Ollama nicht gefunden – Modelle kannst du später in CodePartner unter Einstellungen laden.' }

Schritt 'Python prüfen (zum Starten deiner Programme)'
$py = Get-Command python -ErrorAction SilentlyContinue
if ($py -and $py.Source -notlike '*WindowsApps*') { Write-Host 'Python ist vorhanden.' } else { WingetInstall 'Python.Python.3.12' 'Python' }

Schritt 'Optional: Java und Lua'
if (-not (Hat 'java')) { Write-Host 'Java fehlt. Installation: winget install EclipseAdoptium.Temurin.21.JDK' }
if (-not (Hat 'lua')) { Write-Host 'Lua fehlt. Installation: winget install DEVCOM.Lua' }

Schritt 'CodePartner herunterladen'
$rel = Invoke-RestMethod 'https://api.github.com/repos/Dodovking/code-partner/releases/latest' -Headers @{ 'User-Agent' = 'CodePartner-Installer' }
$asset = $rel.assets | Where-Object { $_.name -like 'CodePartner-Setup-*.exe' } | Select-Object -First 1
if (-not $asset) { throw 'Kein Installer im neuesten Release gefunden.' }
$ziel = Join-Path $env:TEMP $asset.name
Invoke-WebRequest $asset.browser_download_url -OutFile $ziel
Schritt 'Installer starten'
Start-Process $ziel -Wait
Write-Host "`nFertig! Starte CodePartner über das Startmenü." -ForegroundColor Green
