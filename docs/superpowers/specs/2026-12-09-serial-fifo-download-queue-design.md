# Serial FIFO Download Queue Design

## Intent
Absorb bursts of media-download links without starting several downloads at once. The API and the bot each own an independent in-memory FIFO queue and execute exactly one download job at a time.

## Goals
- Preserve FIFO order after jobs enter each queue.
- Keep one active job per process, with a default maximum of 1,000 waiting jobs.
- Make queue saturation explicit instead of dropping work silently.
- Keep non-download bot commands and unrelated API endpoints outside these queues.
- Keep the existing download providers, fallback order, streaming behavior, and temporary-file cleanup unchanged.

## Non-goals
- Persist queued jobs across restarts.
- Add Redis, a database, retries, cancellation endpoints, or a queue dashboard.
- Serialize all incoming WhatsApp messages or every API operation.

## Approaches
1. **Service-level FIFO in both projects (chosen):** the API queues its public download routes and dispatches at most one reverse-download agent task; the bot queues its Downloader calls and the playlist's direct API download path. This protects both direct API users and bot-triggered downloads while leaving unrelated work untouched.
2. Serialize the whole bot message handler: rejected because unrelated commands would wait behind media downloads.
3. Queue only in the bot: rejected because callers can use the public API without the bot and still create concurrent work.

## Limits and failure behavior
Each queue uses a configurable `DOWNLOAD_QUEUE_LIMIT` with a default of 1,000 waiting jobs (the active job is not counted as waiting). When the API queue is full, the new request receives HTTP 429 with a clear JSON error. The bot reports the queue-full error through its existing command error handling. A failed job must not stop later jobs from running.

## Lifecycle
Queues are process-local and in-memory. A process restart discards its waiting jobs; this is explicit and accepted for this change.
