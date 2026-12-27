# NDR Rescue

Reaches customers after a failed delivery on a WhatsApp-style web chat, confirms a fix and writes it back to the TMS.

Flow: TMS NDR -> agent -> web chat -> TMS write-back -> ops console. See ARCHITECTURE.md.

**Live link:** https://ndr-rescue-xr27.onrender.com/

## Setup
Needs Node 20 or later.

    npm install
    cp .env.example .env
    npm run mock      # terminal 1: fake TMS
    npm start         # terminal 2: http://localhost:3000
    npm test

For the real sandbox, set `TMS_BASE_URL` and `TMS_API_KEY` in `.env`.

| Variable | Purpose |
|---|---|
| `TMS_BASE_URL`, `TMS_API_KEY` | TMS connection |
| `CONSOLE_TOKEN` | Ops console password |
| `ENABLE_EVAL` | `true` enables the test endpoints |
| `REMINDER_MINUTES` | Wait before the reminder, then before human handoff |
| `POLL_SECONDS` | NDR polling interval, `0` is off |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Optional fallback classifier |

## Test login
The ops console asks for a token on first load. The token is shared privately in the submission, not stored in this repo.

## Test endpoints
- `POST /api/eval/conversations` with `{"awb", "tms_api_key"}`
- `POST /api/eval/conversations/{id}/messages` with `{"text"}`

## Feature status
| Item | Status |
|---|---|
| Discovery note (`docs/discovery.md`) | Done |
| TMS client: retries, backoff, rate limit, pagination, idempotent writes | Done |
| Conversation in English, Hindi, Hinglish, Tamil | Done, keyword based; Hindi and Tamil not reviewed by a native speaker |
| Write-back and per-shipment timeline | Done |
| Ops console: filters, chat view, takeover, metrics | Done (basic) |
| PII masking, no refund promises, STOP opt-out | Done (rule-based masking) |
| NDR polling | Built, off by default |
| Accuracy script for sample conversations | Script only, no accuracy reported |
| Cost per rescued shipment, per-brand config, voice call | Not built |

## Known limits
- JSON file storage resets on redeploy.
- TMS keys are held in memory, so conversations cannot write after a restart.
- "Rescued" means a confirmed customer choice, not a completed delivery.

## AI usage log
| Tool | Used for |
|---|---|
| Claude | Plan, first version of the code, tests and docs, setup guidance |
| Antigravity | Matching the code to the TMS sandbox, rule fixes, discovery note update, testing, git push |
| Gemini API (optional) | Runtime fallback classification on masked text, only if configured |
