# Architecture

```mermaid
flowchart LR
  TMS[(Dellivery TMS)] -->|NDR and shipment| A[Agent]
  A <--> C[Customer web chat]
  A -->|confirmed write| TMS
  A <--> S[(JSON store)]
  O[Ops console] <--> S
  A -.masked text, optional.-> L[Gemini classifier]
  E[Eval endpoints] --> A
```

## Components
| File | Role |
|---|---|
| `src/server.js` | HTTP endpoints, console auth, reminder timer, polling |
| `src/agent.js` | Conversation state and actions |
| `src/nlu.js` | Language, intent, date, slot and pincode rules |
| `src/templates.js` | Fixed replies in 4 languages |
| `src/tms.js`, `src/tmsMap.js` | TMS client and API mapping |
| `src/mask.js` | PII masking |
| `src/store.js` | JSON persistence |

## Data model
    conversations[id] = {
      id, awb, name, phone, address, reason, lang,
      state: open | resolved | human | closed | opted_out,
      slots, pending: { action, params },
      messages: [{ from, text, at }],
      timeline: [{ at, type, detail }],
      outcome, startedAt, resolvedAt, reminded
    }
    optOut[sha256(phone)] = true

## Safe writes
1. The customer confirms before an outcome is written (STOP is written at once).
2. The client reads the shipment and skips the write if already applied.
3. It sends an `Idempotency-Key`.
4. After a failure it re-reads before retrying, so a lost response does not cause a second write.

## Trade-offs
| Choice | Gain | Cost |
|---|---|---|
| Rules and templates, LLM only as fallback | Predictable, no invented promises | Misses free-form phrasing |
| JSON file instead of a database | No setup | Lost on redeploy, single instance only |
| In-memory TMS keys and locks | Keys never stored | A restart stops pending writes |
| Web chat instead of WhatsApp | Fast to build and test | No real channel delivery |
