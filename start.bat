@echo off
chcp 65001 >nul
title G7 Manager v2 - Chinh thuc
cd /d "%~dp0"
echo Dang cai dat thu vien (chi can lan dau)...
python -m pip install -q -r requirements.txt
echo Khoi dong G7 Manager v2 tai http://localhost:8080
start "" http://localhost:8080
python -m uvicorn server:app --host 0.0.0.0 --port 8080
pause
