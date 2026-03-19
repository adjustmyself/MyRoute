# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

MyRoute is a Windows network routing management tool (網路路由管理工具) with a web UI. It allows users to configure dual-network setups where internal traffic (e.g., corporate LAN) routes through one interface and external/default traffic routes through another (e.g., USB tethering). The UI and all user-facing strings are in Traditional Chinese (zh-TW).

## Running

```bash
# Install dependencies
npm install

# Start the server (requires Administrator privileges for route commands)
npm start
# Or directly:
node server.js
```

The server runs on port 3456 and auto-opens `http://localhost:3456` in the browser.

**Important:** The app executes Windows `route add/delete` commands and PowerShell scripts, so it must run with Administrator privileges. Use `start.bat` for auto-elevation, or `install-task.bat` / `uninstall-task.bat` to manage a Windows scheduled task for auto-start on login.

## Architecture

Single-file Express server (`server.js`) + single-page frontend (`public/index.html`). No build step, no bundler, no framework.

**Backend (`server.js`):**
- Express app serving static files from `public/` and a REST API
- Uses Windows `route` CLI commands (via `child_process.exec`) to add/delete routes
- Uses PowerShell (`Get-NetIPConfiguration`) to enumerate network interfaces
- Persists configuration (selected interfaces, CIDR ranges, route status) to `config.json`

**Frontend (`public/index.html`):**
- Vanilla HTML/CSS/JS, no dependencies
- Communicates with backend via `fetch()` calls to `/api/*` endpoints

**API endpoints:**
- `GET /api/interfaces` — list network interfaces (PowerShell)
- `GET /api/config` / `POST /api/config` — read/write config
- `POST /api/apply` — add routes for internal CIDR ranges via internal gateway + default route via external gateway
- `POST /api/clear` — remove the added routes
- `GET /api/routes` — dump current Windows route table (`route print`)

## Key Details

- Config file (`config.json`) stores: `externalInterface`, `internalInterface`, `internalRanges` (CIDR array), `routeStatus`
- The `runRoute()` helper handles Big5/CP950 encoding issues from the Windows `route` command
- The `runPowerShell()` helper writes a temporary `.ps1` file and executes it with `-ExecutionPolicy Bypass`
- CIDR-to-subnet-mask conversion is done manually in `cidrToMask()`
- No tests, no linting, no TypeScript — this is a simple utility tool
