# Chiru Whatsmeow Engine: plan index

**Approved design:** `docs/superpowers/specs/2026-12-23-chiru-whatsmeow-engine-design.md`

**Implementation baseline:** `chirusanrestart/chiru-san-bot:migration/whatsmeow` (seven commits ahead of `main` as inspected on 2026-12-23). That branch already contains the message normalizer, its tests, the migration notes, and an Android workflow scaffold. The Go source directory is not yet present in that versioned branch; inspect and reconcile the existing local Go test project before creating or moving files.

## Execution order

1. **Foundation:** `2026-12-23-whatsmeow-engine-foundation.md`
   Pin/reconcile the Go fork, inspect and reuse the working bridge, establish the Node socket contract, and verify Linux + Android builds.
2. **Independent protocol features after foundation:**
   - Reactions: `2026-12-23-whatsmeow-reactions.md`
   - Sticker packs: `2026-12-23-whatsmeow-sticker-packs.md`
   - FigSom: `2026-12-23-whatsmeow-figsom.md`
3. **Production cut-over last:** `2026-12-23-whatsmeow-cutover.md`

The feature plans produce independently testable deliverables. They may be implemented one at a time; do not begin cut-over until all feature acceptance gates pass.

## Safety rails

- No production transport switch during the foundation or feature work.
- Never allow Baileys and Whatsmeow to use the same account/session simultaneously.
- Preserve the Baileys auth store and all bot data for rollback.
- No Baileys dependency removal until every direct import has been replaced and the complete acceptance matrix passes.
- A successful compile or protobuf round-trip does not prove server-side sticker-pack or FigSom delivery.
- Measure the complete Node + Go process pair on the same device and workload before making performance claims.

## Branch state

- Planning documents are committed on `feat/chiru-whatsmeow-engine`, created from `main`.
- Existing implementation scaffolding remains on `migration/whatsmeow`.
- The planning branch has not been merged into the migration branch or `main`. Implementation should continue from `migration/whatsmeow`, after the local Go test project has been reconciled.
