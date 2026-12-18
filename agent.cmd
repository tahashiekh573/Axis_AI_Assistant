@echo off
rem Axis AI Assistant launcher "agent". Usage: agent [start|stop|restart|status|logs|index|help] [-Build] [-Open]
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\agent.ps1" %*
