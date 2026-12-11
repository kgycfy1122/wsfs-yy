@echo off
cd /d "%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoExit -Command "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new(); $OutputEncoding = [Console]::OutputEncoding; npm run export 2>&1 | Tee-Object -FilePath export-run.log; Write-Host ('Exit code: ' + $LASTEXITCODE)"
