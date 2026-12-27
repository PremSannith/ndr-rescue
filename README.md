# NDR Rescue

NDR events -> agent -> web chat -> TMS write-back -> ops console.

## Run locally
    npm install
    cp .env.example .env
    npm run mock      # terminal 1
    npm start         # terminal 2, console at http://localhost:3000
    npm test

## Design
- Code, not the LLM, decides actions. Replies are fixed templates, so no invented promises.
- The LLM (optional) only classifies unclear messages, on masked text.
- Writes: read state, write, and re-read before any retry (handles lost responses).
- TMS API shape lives in `src/tmsMap.js`.

## Known limits
- `src/tmsMap.js` is assumed and not yet verified against the real sandbox.
- JSON file storage; resets on redeploy. TMS keys are held in memory, so a restart ends live writes.
- Rule-based language understanding; test on the pilot pack conversations.
- Dates limited to the next 7 days. Pincode check is format only.
