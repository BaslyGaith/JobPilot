@echo off
rem Double-clique sur ce fichier pour lancer JobPilot.
cd /d "%~dp0"
if not exist node_modules (
  echo Installation des dependances...
  call npm install
)
start "" http://127.0.0.1:3210
node src\server.js
pause
