# fmg-lib

`fmg-lib` is a **Bun-first, headless TypeScript library** for deterministic world generation.
It is a clean extraction/fork of Azgaar’s Fantasy Map Generator (FMG), with a separate modern UI layer built on top.

## What it’s for

- `generateWorld(config)` as a simple programmatic API
- deterministic world generation by seed
- compact, versioned world data for storage, replay, and server-side use
- typed-array-first data structures
- a core library with no DOM, SVG, or jQuery dependencies
- a UI that stays separate from the generation runtime

## Current status

The core generator and UI shell both exist.
The repo is in an **active migration / parity-hardening phase**:

- the physical world pipeline is in place
- optional human-geography layers are implemented
- serialization and regression tests exist
- a SolidJS + Canvas UI is available
- parity harnesses compare local output with upstream FMG

## Roadmap

Near-term work is focused on:

1. **Closing the remaining parity gaps**
   - cultures, burgs, states, routes, religions
   - RNG / naming replay details
   - downstream audit mismatches

2. **Improving the UI review flow**
   - render parity views
   - screenshot drift checks
   - stable review modes

3. **Harden the library contract**
   - schema stability
   - serialization compatibility
   - deterministic regression coverage
   - performance baselines

4. **Keeping the migration maintainable**
   - narrow worktrees and focused tasks
   - up-to-date docs and reports

For a dated snapshot of the repo state, see:

- `docs/state-of-repo-2026-04-13.md`

## Useful commands

- `bun run parity:oracle` — refresh the upstream oracle snapshot
- `bun run parity:check` — run parity checks
- `bun run check` — typecheck + tests
- `bun run check:ui` — UI guardrails + UI checks

## More docs

- `docs/architecture.md`
- `docs/migration-plan.md`
- `docs/todo.md`
- `docs/usage.md`
- `docs/schema-compatibility.md`
