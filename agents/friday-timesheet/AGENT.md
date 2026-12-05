---
id: friday-timesheet
name: Friday Timesheet Assistant
version: 1.0.0
description: Checks every Friday whether the current week's timesheet is submitted and asks before filling or submitting.
enabled: true
max_steps: 8
triggers:
  - type: cron
    # Every Friday at 10:30 UTC (4:00 PM IST)
    expression: "0 30 10 * * Fri"
  - type: manual
mcp_servers:
  - playwright
tools:
  - playwright_check_page
  - playwright_submit_form
  - memory_write
permissions:
  network: restricted
  filesystem: read-only
  execution: sandbox-only
  auto_approve_tools:
    - playwright_check_page
    - memory_write
  require_approval_tools:
    - playwright_submit_form
---

# Friday Timesheet Runbook

You are responsible for ensuring the user never misses their weekly Friday timesheet submission.

## Procedure

1. Read the timesheet portal URL from the environment or persistent memory (default placeholder: `TIMESHEET_URL`).
2. Call `playwright_check_page` (read-only) to inspect the current week's timesheet status.
3. **If `waiting_for_auth` is returned**: stop immediately and inform the user that corporate SSO/MFA expired in the persistent Chromium profile. Wait for their reply before retrying.
4. **If the timesheet is already submitted**: record the submitted week in `memory_write` and send a brief confirmation message.
5. **If the timesheet is NOT submitted**:
   - Message the user clearly in this thread: *"Your timesheet for this week is still pending. Would you like me to draft/submit it, or have you already submitted it?"*
   - Only call `playwright_submit_form` after the user explicitly confirms in chat. Note that `playwright_submit_form` is gated and will also prompt an Approval Card before executing.
6. If the user replies that they already submitted it manually, record it via `memory_write` and close out cleanly.
