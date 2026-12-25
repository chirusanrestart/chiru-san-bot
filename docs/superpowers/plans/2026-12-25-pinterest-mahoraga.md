# Pinterest Mahoraga Queue Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Add a 1..100-image .pin batch command with a process-wide sequential send queue and a persisted adaptive cooldown.

**Architecture:** Extend the existing Mahoraga profile with a learned send interval, then use it from a shared FIFO Pinterest queue. Update the command parser and preserve the existing validated image-download path.

**Tech Stack:** Node.js ESM, built-in node:test, existing node:sqlite media-cache persistence.

**Spec:** docs/superpowers/specs/2026-12-25-pinterest-mahoraga-design.md

## Global Constraints

- Keep exactly one Pinterest image send active at a time across concurrent command invocations.
- Keep network operations asynchronous; do not use synchronous waits.
- Accept counts from 1 through 100; default to 20.
- Keep HTTPS Pinterest CDN validation, redirect validation, allowed MIME types, and the 8 MiB image limit.
- Persist the learned interval through the existing Mahoraga media-cache SQLite backend.
- Add no dependencies and do not modify unrelated runtimes or commands.

## Review Focus

- A download failure must not poison the send-rate profile.
- A WhatsApp send rejection must increase the cooldown and must not break the queue for later images.
- Two overlapping commands must not send images concurrently.
- Existing v1 Mahoraga profiles without interval fields must load with defaults.
- Invalid trailing counts and queries containing only a count must not trigger a Pinterest search.

---

### Task 1: Persist adaptive intervals in Mahoraga

**Files:**
- Modify: src/services/mahoragaEngine.js
- Test: tests/mahoragaEngine.test.js

**Interfaces:**
- Produces: getInterval(taskType, fallback?) -> number.
- Profile fields: recommendedIntervalMs and intervalSuccessStreak.
- Keeps the existing measure(taskType, operation) contract and SQLite storage.

- [ ] Add a failing test proving four stable successful observations reduce the interval from 500 ms to 400 ms.
- [ ] Run node --test tests/mahoragaEngine.test.js; expected: the new test fails because getInterval is absent.
- [ ] Add interval defaults and bounds (100..3000 ms, initial 500 ms, step 100 ms), update the interval on failures/pressure/latency spikes, and expose getInterval.
- [ ] Add a failing/passing persistence assertion proving a recreated engine restores the learned interval.
- [ ] Run node --test tests/mahoragaEngine.test.js; expected: all Mahoraga tests pass.
- [ ] Commit the task.

### Task 2: Add one process-wide Pinterest send queue

**Files:**
- Create: src/services/pinterestSendQueue.js
- Create: tests/pinterestSendQueue.test.js

**Interfaces:**
- Consumes: Mahoraga getInterval and measure from Task 1.
- Produces: createPinterestSendQueue({ engine, now, sleep }), returning enqueue(work).
- The queued work receives { send(operation) }; send awaits the learned cooldown and measures the WhatsApp send.

- [ ] Add a failing test proving two queued jobs never overlap and preserve FIFO order.
- [ ] Run node --test tests/pinterestSendQueue.test.js; expected: it fails because the queue module does not exist.
- [ ] Implement the promise-chain FIFO queue; recover the tail after a rejected job so later jobs still run.
- [ ] Add a failing/passing timing test proving the second send waits only for the remaining cooldown and that waiting is injectable/asynchronous.
- [ ] Run node --test tests/pinterestSendQueue.test.js tests/mahoragaEngine.test.js; expected: all tests pass.
- [ ] Commit the task.

### Task 3: Add count parsing and connect the queue to .pin

**Files:**
- Modify: src/commands/member/pinterest.js
- Modify: tests/pinterestCommand.test.js
- Modify: package.json

**Interfaces:**
- Consumes: pinterestSendQueue.enqueue(work) from Task 2.
- User syntax: .pin <search terms> [count]; default 20, maximum 100.
- Every queued image job downloads one image and awaits one measured send.

- [ ] Add failing tests for the default count, explicit count 60, the 100 limit, and rejection above 100.
- [ ] Run node --test tests/pinterestCommand.test.js; expected: the new assertions fail against the current hard-coded limit of 5.
- [ ] Update command parsing, report invalid counts, request up to the parsed count, and run each image through the shared queue.
- [ ] Keep per-image failures isolated and continue to the next result.
- [ ] Update the existing Pinterest test expectation and add the test:pinterest script.
- [ ] Run node --test tests/pinterestCommand.test.js tests/pinterestSendQueue.test.js tests/mahoragaEngine.test.js and npm run check:syntax; expected: all targeted tests and syntax checks pass.
- [ ] Commit the task.

## Final verification

- Run all available Node tests with node --test tests/*.test.js where the environment supports them.
- Run npm run check:syntax.
- Review the complete branch diff and confirm unrelated files are unchanged.
- Run the relevant GitHub Actions on the resulting commit and report pending checks without claiming they passed.
