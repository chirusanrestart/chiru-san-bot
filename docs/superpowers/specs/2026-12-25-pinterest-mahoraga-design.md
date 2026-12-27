# Pinterest batch sends with Mahoraga

## Intent

Make the WhatsApp test bot's .pin command retrieve a caller-selected number of Pinterest images and deliver them without blocking the Node.js event loop or sending multiple image messages at the same time. The bot should learn a conservative send interval from real send outcomes and retain that learning across restarts.

## User-facing behavior

- Syntax: .pin <search terms> [count].
- The default count is 20.
- The optional count must be an integer from 1 through 100. Requests above 100 are rejected with a clear message.
- Example: .pin najimi osana 60.
- The command reports the requested/available results and a final sent count.

## Design

- Keep the existing Pinterest scraper and its current URL, redirect, MIME-type, and 8 MiB image validation.
- Use one process-wide FIFO queue for Pinterest image jobs. Each job downloads one image and then awaits its WhatsApp send before the next job starts. This also serializes work from overlapping .pin commands.
- Keep network operations asynchronous. The cooldown uses an asynchronous timer; it must not use synchronous waits.
- Extend the existing Mahoraga profile with a persisted recommendedIntervalMs for task type pinterest-send.
- Interval bounds: 100 ms minimum, 3000 ms maximum, 500 ms initial value, 100 ms adjustment step.
- A send failure, high CPU/memory pressure, or a send duration over 1.5 times its previous moving average increases the interval. Four stable successful observations decrease it by one step.
- Use the existing media-cache SQLite persistence. Existing Mahoraga profiles without interval fields remain readable and receive defaults.
- Failed image downloads or sends are skipped; the batch continues and reports its final count.

## Approaches considered

1. Extend Mahoraga and add a shared serial queue. This reuses the existing environment-aware SQLite profiles and keeps the one-at-a-time send guarantee.
2. Add a separate Pinterest-only adaptive controller and storage record. This duplicates persistence and adaptation logic already present in Mahoraga.
3. Adapt parallel send concurrency. This conflicts with the explicit requirement to send one image at a time and risks overlapping WhatsApp sends.

**Chosen:** Approach 1. It preserves the existing engine, gives all concurrent .pin calls one shared send lane, and adapts pacing without parallelizing sends.

## Constraints and non-goals

- No new runtime dependencies.
- Do not change the existing Whatsmeow runtime, Baileys behavior, or unrelated command handlers.
- Do not connect the Ruby scraper to Pinterest in this change.
- Do not bypass Pinterest CDN validation, redirect validation, MIME checks, or the 8 MiB per-image limit.
- Do not claim a result count larger than the scraper actually returns.
- The queue is process-local; it does not coordinate separate bot processes.

## Verification

- Tests cover count parsing and the 1..100 boundary, shared FIFO serialization, adaptive cooldown timing, Mahoraga interval adaptation, and persistence across engine recreation.
- Run the targeted Node test files and the project's JavaScript syntax check before claiming completion.
