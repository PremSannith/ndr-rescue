# Discovery note (updated from client brief, kick-off transcript, and TMS sandbox)

## Stakeholders & Users
- **Ritu Malhotra** — Head of Last-Mile Operations, Dellivery (sponsor; owns RTO reduction and cost target)
- **Fatima** — NDR desk lead (40-person desk in Gurugram; handles escalations and takeovers)
- **Karan** — TMS engineer (owns NDR feed, write-back API, rate limits, and idempotency)
- **End customers** — COD shoppers across India (English, Hinglish/Roman script in north India, Hindi script for older customers in UP/Bihar, Tamil in Tamil Nadu)
- **Brands** — D2C shippers losing margin to RTO freight (churning over RTO rates)

## Today (the problem)
- About **18%** of COD shipments fail on the first delivery attempt (NDR).
- A **40-person NDR desk in Gurugram** calls customers manually from a spreadsheet.
- They reach only about **35%** of customers, usually after the courier has already marked the shipment for return.
- Each RTO costs the brand **INR 150 to 200** in two-way freight; brands are leaving over RTO rates.

## Pilot goals
- Reach every NDR customer **within 30 minutes** of the failed attempt, on chat, in their language.
- Fix what can be fixed: a new delivery slot (`morning`, `afternoon`, `evening`), a corrected address (house number, landmark, serviceable pincode), or switching COD to prepaid (TMS sends the payment link).
- Write the confirmed outcome back into the TMS so the courier app shows it on the next run.
- Give the ops desk a single console to see every conversation, take over any case, and track rescued count and cost per rescued shipment.

## Success metrics (4-week pilot targets)
- **RTO rate** on pilot brands: down from **31% to below 24%** (ideally measured against a holdout handled manually).
- **Re-attempt delivery success**: **above 70%**.
- **Median time to resolve**: **under 2 hours**.
- **Cost per rescued shipment**: **under INR 10** (finance justification threshold raised by Ritu).
- **Safety / quality**: zero duplicate or wrong writes, opt-out compliance, no unauthorized promises.
- **Measurement note**: "Rescued" in the console reflects a confirmed customer outcome, not confirmed delivery; actual re-attempt delivery must be tracked separately.

## Operational & technical constraints
- **TMS NDR feed**: Poll `GET /v1/ndr?status=open&page=1&per_page=50` (webhooks exist but drop events, so polling is required).
- **Rate limit & reliability**: **30 req/min per key** (`429` + `Retry-After`). Service is slow and returns random `5xx` — retry safely.
- **Idempotency**: Always send an `Idempotency-Key` header on writes; retrying without it caused duplicate courier runs last quarter (couriers get penalised).
- **Re-attempt window**: Today to **3 days ahead (IST)**, **no Sundays**, required slot in `morning`, `afternoon`, or `evening`.
- **Address updates**: Collect house number (`line1`), landmark, and 6-digit pincode. Validate pincode via `GET /v1/pincodes/{pincode}` before writing (TMS returns `422 NOT_SERVICEABLE` for unserviceable pincodes).
- **NDR reason codes** (pilot pack, 2,000 events): `CUSTOMER_NOT_REACHABLE` (757), `ADDRESS_ISSUE` (462), `FUTURE_DELIVERY_REQUESTED` (270), `CUSTOMER_REFUSED` (266), `COD_NOT_READY` (245).
- **Promises**: Never promise refunds, discounts, or free delivery (a prior 10% discount offer was billed back by the brand).
- **Tone & escalation**:
  - Abusive customers → end politely.
  - "I never ordered this" → do not argue; mark RTO if they insist.
  - No reply → **one reminder**, then hand off to ops (no spam).
- **Opt-out & Legal**: If a customer says `STOP`, call `POST /v1/shipments/{awb}/opt-out` and never message them again.
- **Privacy & Legal**: No customer phone numbers or addresses may appear in third-party AI / LLM logs.

## Scope
WhatsApp-style web chat, 4 languages (English, Hindi, Hinglish, Tamil), reschedule / address update / prepaid switch request / RTO, ops console with takeover and manual reply, TMS write-back.

## Non-scope
Real WhatsApp Business onboarding, payment collection (TMS sends the payment link), voice calls, refunds or discounts.

## Risks & known implementation gaps
- **Flaky TMS & lost responses**: mitigate with read-before-write, `Idempotency-Key`, and re-read before retry.
- **Misread intent**: require explicit confirmation before any write.
- **PII exposure**: mask before logging/LLM; keep console token-protected.
- **Remaining code gaps vs. brief/sandbox**:
  - `src/nlu.js` still accepts dates up to 7 days out and does not extract `slot` or reject Sundays.
  - `GET /v1/pincodes/{pincode}` pre-check is not yet wired into `src/agent.js`.
  - `POST /v1/shipments/{awb}/opt-out` write-back is not yet wired into `src/agent.js` (`test/flow.test.js` currently asserts zero writes on `STOP`).
  - No-reply conversations send one reminder but do not yet auto-transition to `human`.
  - Console does not yet track cost per rescued shipment (INR 10 target).
  - JSON file storage resets on redeploy; TMS API keys stay in memory only, so a restart ends live writes.
  - Hindi and Tamil templates need review by a native speaker.
