# Serial FIFO Download Queue Implementation Plan

> **For agentic workers:** Use this plan task-by-task. Each task follows test-first RED → GREEN and ends with verification.

**Goal:** Ensure the downloader API and Chiru bot process media-download jobs FIFO, one at a time, while preserving current download and fallback behavior.

**Architecture:** Add a small, dependency-free in-memory FIFO queue to each repository. The API applies it to public download endpoints and limits the reverse-agent hub to one active agent job; the bot applies a shared queue to Downloader calls and the playlist's direct API download path.

**Tech Stack:** Node.js ESM, `node:test`, existing GitHub Actions checks.

**Spec:** `docs/superpowers/specs/2026-12-09-serial-fifo-download-queue-design.md`

## Global Constraints
- Maximum active download jobs per process: exactly 1.
- Default waiting capacity: 1,000 jobs, configurable with `DOWNLOAD_QUEUE_LIMIT`.
- FIFO order applies to jobs as they are enqueued.
- Queue state remains in memory and is lost on restart.
- No dependency changes, database, Redis, broad message-handler serialization, provider changes, or unrelated refactors.
- Preserve existing YouTube/TikTok/Instagram provider and fallback order.

## Review Focus
- A failed job must reject only its own promise and the next queued job must still run.
- A client that disconnects while its API job waits must not start the download later.
- A full API queue must return 429 without starting the rejected job.
- Two or more connected reverse agents must never receive jobs concurrently.
- The playlist's direct API route must share the bot's queue with ordinary Downloader calls.

---

### Task 1: Serialize API download work

**Repository:** `chirusanrestart/melissa-downloader-api`

**Files:**
- Create: `download-queue.js`
- Create: `test/download-queue.test.js`
- Modify: `server.js`
- Modify: `download-agent-hub.js`
- Modify: `test/download-agent-hub.test.js`
- Modify: `Dockerfile`
- Modify: `.github/workflows/verify.yml`

**Interfaces:**
- `createDownloadQueue({ maxPending })` returns `enqueue(task)` and `getStatus()`.
- `enqueue(task)` returns the task result promise; rejects with code `DOWNLOAD_QUEUE_FULL` when waiting capacity is exhausted.
- `getStatus()` returns `{ pending, running }`.

- [ ] Write tests for FIFO order, maximum concurrency of one, continuing after a rejected job, and queue-full rejection.
- [ ] Run the focused tests and confirm the new queue contract fails before implementation.
- [ ] Implement the queue with a single drain loop.
- [ ] Queue `POST /download` and `POST /youtube/playlist/download`; skip a queued task if its response has already been destroyed.
- [ ] Return HTTP 429 and JSON error for queue saturation; expose queue status in `GET /health`.
- [ ] Change the reverse-agent hub so only one connected agent may hold an active job at a time; add a two-agent regression test.
- [ ] Add the new module to the Dockerfile copy list.
- [ ] Run `npm test` and the JavaScript syntax checks.

### Task 2: Serialize bot download work

**Repository:** `chirusanrestart/chiru-san-bot`

**Files:**
- Create: `src/services/downloadQueue.js`
- Create: `tests/downloadQueue.test.js`
- Modify: `src/services/downloader.js`
- Modify: `src/commands/member/playlist.js`
- Create: `.github/workflows/download-queue.yml`

**Interfaces:**
- `enqueueDownload(task)` uses one shared queue instance and returns the task result promise.
- `getDownloadQueueStatus()` returns `{ pending, running }`.
- `Downloader.download(url, options)` enters the shared FIFO before invoking its existing download implementation.

- [ ] Write tests for FIFO order, maximum concurrency of one, continuing after a rejected job, and queue-full rejection.
- [ ] Run the focused tests and confirm the new queue contract fails before implementation.
- [ ] Implement the queue with a default capacity of 1,000 waiting jobs, configurable through `DOWNLOAD_QUEUE_LIMIT`.
- [ ] Wrap the existing `Downloader.download()` implementation without changing its providers or fallback order.
- [ ] Wrap the playlist's direct `downloadYouTubePlaylistToFile()` call with the same queue so it cannot bypass ordinary downloads.
- [ ] Run `node --test tests/downloadQueue.test.js` and `npm run check:syntax`.
- [ ] Run the full `node --test` suite and record any unrelated baseline failures without changing provider code in this task.

### Final verification
- Inspect both branch diffs for unintended files or behavior changes.
- Confirm the API verification workflow and bot download-queue workflow pass.
- The full bot `node --test` run was attempted; an unrelated existing Portkey routing test currently fails with `PORTKEY_ROUTING_NOT_CONFIGURED` in CI. Keep that provider issue out of this queue change and report it.
- Do not merge either PR automatically.
