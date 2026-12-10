@echo off
cd /d "%~dp0"
if not exist node_modules call npm install
if not exist public\assets\ts\manifest.json call npm run assets
node scripts\launch.mjs
