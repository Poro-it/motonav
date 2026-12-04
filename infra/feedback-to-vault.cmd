@echo off
rem Nightly: copies MotoNav's bugs and wishes into the vault (Tasks\MotoNavFeedback).
rem Run by the Windows scheduled task "MotoNav feedback to vault" at 03:10.
cd /d E:\coding\moto-nav\app
node --env-file=..\.env.feedback scripts\feedback-to-vault.mjs >> "%TEMP%\motonav-feedback.log" 2>&1
