# Chiru Whatsmeow Engine Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Establish a reproducible Chiru-maintained Whatsmeow fork and a stable Go-to-Node compatibility bridge without changing the production WhatsApp transport.

**Architecture:** Continue from the existing `migration/whatsmeow` work. Keep the upstream Whatsmeow source under `whatsmeow/`, add only Chiru-specific Go extensions and a bridge executable, and preserve the existing Node command layer and message normalizer. Reuse the transport contract already proven by the local Go test project instead of inventing a second IPC mechanism.

**Tech Stack:** Go 1.26.0 / toolchain 1.27.5 (from upstream at the pinned base), Whatsmeow, Node.js ESM, node:test, GitHub Actions, Android NDK.

**Spec:** `docs/superpowers/specs/2026-12-23-chiru-whatsmeow-engine-design.md`

## Global Constraints

- Use `migration/whatsmeow` as the versioned Chiru baseline; it is seven commits ahead of `main` and already contains `whatsmeowCompat.js`, tests, an Android build workflow, and earlier migration documentation.
- The existing workflow anticipates Go source under `whatsmeow/`; preserve that layout unless inspection of the existing local test project proves a different established layout that should be retained.
- Upstream base observed on 2026-12-23: `tulir/whatsmeow@64f7de68a738bd9960b30bad8072fb460454f478`; re-check upstream before implementation and record any newer selected pin.
- The selected upstream `go.mod` declares `go 1.26.0` and `toolchain go1.27.5`; do not silently downgrade the toolchain.
- Preserve the MPL-2.0 notices and required source obligations for modified Whatsmeow files.
- Do not alter or reuse the Baileys auth database. Keep the production transport on Baileys until explicit cut-over approval.
- Do not introduce a new IPC protocol before inspecting the working local Go test project and its current bridge.
- The current Android workflow targets ARMv7 and ARM64; keep both build targets unless device evidence changes the supported matrix.

## Review Focus

- A dirty or untracked local Go test checkout: inventory it and preserve every existing change before importing upstream.
- A missing or mismatched Go module path/toolchain: verify `go.mod`, `go.sum`, `go version`, and `go test ./...` before adding Chiru code.
- Android CGO/NDK cross-compilation: prove both existing Android matrix targets instead of inferring support from a Linux build.
- Bridge process termination and malformed input: test cancellation, timeouts, invalid requests, and clean shutdown.
- Node event-shape drift: run existing compatibility tests and retain the message key, participant, sender, timestamp, and message payload.

---

### Task 1: Inventory and reconcile the existing migration and local Go test project

**Files:**
- Read: `.github/workflows/go-android.yml`
- Read: `src/services/whatsmeowCompat.js`
- Read: `tests/whatsmeowCompat.test.js`
- Read: all existing files under `whatsmeow/` in the local checkout, if present
- No files modified in this task.

**Interfaces:**
- Produces: a recorded baseline containing the local checkout path, current branch/commit, dirty-file list, Go module path, Go/toolchain versions, bridge transport and request contract, executable entry point, and supported targets.
- The existing Node event shape remains the output contract of `normalizeWhatsmeowMessage(event)`.

- [ ] **Step 1: Record the Git working state**

Run from the existing Go test checkout:

```bash
git status --short --branch
git log -8 --oneline --decorate
git remote -v
```

Expected: branch, recent commits, remotes, and all local modifications are visible before any edit.

- [ ] **Step 2: Inventory the Go project and bridge**

Run:

```bash
find . -maxdepth 4 -type f \( -name 'go.mod' -o -name 'go.sum' -o -name '*.go' -o -name '*.sh' \) -print | sort
grep -RInE 'json.Decoder|json.Encoder|stdin|stdout|unix|socket|http.ListenAndServe|net.Listen' --include='*.go' .
go version
go env GOOS GOARCH CGO_ENABLED
```

Expected: the existing bridge mechanism and source layout are identified. Do not assume JSON Lines, HTTP, or a socket until the code proves it.

- [ ] **Step 3: Verify the current Go project without changing it**

Run:

```bash
go test ./...
go build ./...
```

Expected: baseline pass, or a written record of the pre-existing failure. Do not fix unrelated failures in this task.

- [ ] **Step 4: Reconcile with the versioned Chiru migration branch**

Compare the local checkout to `chirusanrestart/chiru-san-bot:migration/whatsmeow`. Preserve the branch's existing compatibility normalizer, tests, migration workflow, and all local Go work. If the local checkout cannot be identified or read, stop before creating replacement source or overwriting local work.

- [ ] **Step 5: Commit the inventory**

Save the verified path/commit/bridge findings in the migration notes. No product code is changed by this task.

### Task 2: Establish the pinned Whatsmeow fork under the existing Go build path

**Files:**
- Create or preserve: `whatsmeow/go.mod`
- Create or preserve: `whatsmeow/go.sum`
- Create or preserve: upstream Whatsmeow source files under `whatsmeow/`
- Preserve: `whatsmeow/LICENSE` and all upstream copyright headers
- Test: Go package tests under `whatsmeow/`

**Interfaces:**
- Produces: module `go.mau.fi/whatsmeow` at the selected upstream commit, with Chiru changes kept as small, reviewable patches.
- Produces: a reproducible `go test ./...` and `go build ./...` from the `whatsmeow/` directory.

- [ ] **Step 1: Check the selected upstream commit and toolchain**

Run:

```bash
git fetch https://github.com/tulir/whatsmeow.git main
git show --no-patch --format='%H %cI %s' 64f7de68a738bd9960b30bad8072fb460454f478
```

Expected: the selected base and any newer upstream commit are recorded before import. Keep the pinned commit from the approved design unless a newer commit is deliberately selected and documented.

- [ ] **Step 2: Import only the upstream source needed for the fork**

Populate `whatsmeow/` from the selected upstream commit, or reconcile the existing local source tree without replacing it blindly. Preserve upstream module identity and license notices. Keep Chiru-specific edits in distinct commits.

- [ ] **Step 3: Verify the upstream baseline before custom patches**

Run from `whatsmeow/`:

```bash
go test ./...
go build ./...
```

Expected: all upstream package tests pass and the module compiles before Chiru-specific protocol changes.

- [ ] **Step 4: Commit the clean fork baseline**

```bash
git add -- whatsmeow
git commit -m "vendor pinned Whatsmeow source for Chiru fork"
```

### Task 3: Add the Chiru engine wrapper without changing the established bridge transport

**Files:**
- Create if absent: `whatsmeow/internal/chiru/engine.go`
- Create if absent: `whatsmeow/internal/chiru/engine_test.go`
- Preserve or modify only the actual bridge entry point found in Task 1.
- Create if absent: `whatsmeow/cmd/chiru-whatsmeow/main.go`
- Modify: `src/services/whatsmeowCompat.js` only when the existing event contract needs a documented additive field.
- Create if absent: `src/services/whatsmeowSocket.js`
- Create if absent: `tests/whatsmeowSocket.test.js`

**Interfaces:**
- Go: `type Engine struct` owns the connected `*whatsmeow.Client`; `NewEngine(client *whatsmeow.Client) *Engine` constructs the wrapper; `Close() error` closes resources.
- Node: `createWhatsmeowSocket(bridge)` exposes only the Baileys-shaped socket methods actually used by current Chiru commands.
- The bridge transport and wire protocol are inherited from the verified local project, not chosen anew here.

- [ ] **Step 1: Add unit tests for engine construction and shutdown**

Test a nil client, a valid fake/test client boundary, repeated shutdown, and clean error propagation without opening a WhatsApp session.

- [ ] **Step 2: Implement the minimal Go engine wrapper**

Keep the wrapper focused on lifecycle and delegation. Do not duplicate upstream Whatsmeow methods or create a parallel session store.

- [ ] **Step 3: Add Node socket contract tests**

Test request-to-bridge mapping, structured bridge errors, timeouts, and event forwarding using a fake bridge. Cover the exact socket methods used by the existing command handler; do not implement unused Baileys APIs.

- [ ] **Step 4: Implement the Node compatibility socket**

Adapt the bridge discovered in Task 1 to the test-defined socket contract. Preserve `normalizeWhatsmeowMessage(event)` and its existing tests.

- [ ] **Step 5: Run focused and full compatibility tests**

Run:

```bash
node --test tests/whatsmeowCompat.test.js tests/whatsmeowSocket.test.js
npm run test:compat
```

Expected: all message-normalization and socket-contract tests pass; the production startup path remains unchanged.

### Task 4: Make the Android/Linux build reproducible

**Files:**
- Modify: `.github/workflows/go-android.yml`
- Create if needed: `whatsmeow/cmd/chiru-whatsmeow/main.go`
- Modify: `whatsmeow/go.mod` only when required by the pinned source or bridge.
- Test: Go build matrix and existing Node compatibility workflow.

**Interfaces:**
- Produces: a named Go engine binary for Android ARMv7 and ARM64.
- Produces: a Linux build used by supported Linux hosts.

- [ ] **Step 1: Verify official GitHub Action versions**

Check the current official release/support status for checkout, setup-go, setup-android, and upload-artifact actions. Update only compatible stable versions; do not bump an action solely because a larger major version exists.

- [ ] **Step 2: Change the Go workflow to build the actual bridge executable**

Replace the current silent `go.mod`-missing skip with an explicit failure when the Go module or expected executable is absent. Build the actual command package, not `.` if the root is the Whatsmeow library package.

- [ ] **Step 3: Verify Linux compilation**

Run from `whatsmeow/`:

```bash
go test ./...
go build ./cmd/chiru-whatsmeow
```

Expected: tests and bridge build pass.

- [ ] **Step 4: Verify Android ARMv7 and ARM64 artifacts**

Run the GitHub Actions workflow for both existing matrix targets. Expected: both artifacts are generated, non-empty, and executable on their matching test targets. Record runtime tests separately from cross-compilation.

- [ ] **Step 5: Commit the foundation milestone**

Commit only the fork, bridge, tests, and workflow changes belonging to this task.

---

## Completion gate

The foundation is complete only when the actual local Go test project has been reconciled, the fork is reproducibly pinned, the existing bridge contract is preserved, Node socket tests pass, and both Android build artifacts are verified. This plan does not authorize switching the production bot away from Baileys.
