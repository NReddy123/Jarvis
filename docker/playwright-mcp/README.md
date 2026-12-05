# Playwright MCP Persistent Profile (SSO / MFA)

Jarvis runs `@playwright/mcp` with `--user-data-dir ./data/chromium-profile` so corporate SSO cookies and MFA sessions survive across scheduled runs.

## First-Time Sign-In (Windows)

1. Launch Playwright MCP once in headed mode or open Chromium with the same profile directory:
   ```powershell
   npx -y @playwright/mcp@latest --user-data-dir .\data\chromium-profile
   ```
2. Sign in to your timesheet portal (completing corporate SSO / MFA).
3. Close the browser cleanly—cookies stay persisted in `.\data\chromium-profile` (which is `.gitignore`d).
4. Whenever SSO expires later, `jarvisd` detects the login redirect, marks the run `waiting_auth`, and notifies you in the agent's thread instead of storing any passwords.
