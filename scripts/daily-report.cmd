@echo off
rem Daily job report: scores the last 24 hours of job alerts and emails the matches.
rem Run by Windows Task Scheduler (see README: "Job report and live alerts"). Output goes to data\logs\daily-report.log.
cd /d "%~dp0.."
if not exist data\logs mkdir data\logs
echo ==== %date% %time% >> data\logs\daily-report.log
call npm run -s report -- --email >> data\logs\daily-report.log 2>&1
