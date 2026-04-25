# State of the Repo — 2026-04-13

## Summary

`fmg-lib` is a Bun-first, headless TypeScript extraction of Azgaar's Fantasy Map Generator (FMG).
The repo is now in an **active migration / parity-hardening phase**: the core world generator exists, the UI shell exists, and the remaining work is mostly about closing the last deterministic mismatches in downstream human-geography layers and render review flows.

## What this repo is trying to become

- A deterministic `generateWorld(config)` API
- A compact, versioned `WorldGraphV1` output model built around typed arrays
- A separate modern UI layer that uses the library without inheriting FMG's browser/global architecture
- A parity-driven migration where upstream FMG is used as the oracle during extraction, not as a runtime dependency

## What is already in place

### Core library

- Bun-native generation entrypoint (`generateWorld`)
- strict TypeScript setup
- normalized / validated generation config
- deterministic physical pipeline:
  - grid
  - heightmap
  - feature bands
  - landmasses
  - waterbodies
  - land-only packed graph
  - climate
  - hydrology-lite
  - biomes
- optional human layers:
  - cultures
  - burgs
  - states
  - routes
  - provinces
  - religions
  - military / markers / zones
- compact serialization and deserialization
- deterministic and structural tests

### UI layer

- Separate `ui/` workspace
- SolidJS app shell
- Canvas renderer
- adapter layer from `WorldGraphV1` to render-ready data
- review modes for terrain / render parity
- screenshot and drift tooling
- UI tests and build/typecheck scripts

### Parity harnesses

- terrain parity checks
- physical parity checks
- downstream parity checks
- render parity and screenshot drift checks against upstream FMG

## Current progress

### Strong / already near target

- Terrain / heightmap / coastline work is close to stable
- Core world schema and serialization are implemented
- UI shell and review tooling are functional
- The repo has a large test and harness surface for regression detection

### Still actively being worked on

- Exact downstream parity for cultures / burgs / states / routes / religions
- Exact replay of certain RNG and naming paths in political generation
- Render parity review fidelity for packed-geometry / layer-stack comparisons
- Tightening the last mismatches surfaced by the downstream harness

## Signals from the current branch state

- The main branch contains fresh local edits in parity harnesses, political generation, serialization, and UI rendering code.
- There are many feature worktrees, most of them focused on narrow parity ports or audits.
- Issue tracking shows a healthy number of tasks already closed, with a smaller set still in progress.
- The active work is precision work, not architecture work.

## How to think about the roadmap

The roadmap is best understood in layers:

1. **Finish the last exact-parity blockers**
   - cultures / burgs / states / routes / religions
   - downstream audit gaps
   - render parity cleanup

2. **Keep the UI honest**
   - review mode fidelity
   - screenshot drift reporting
   - stable, deterministic render surfaces

3. **Preserve library quality**
   - strict schema stability
   - deterministic tests
   - serialization compatibility
   - performance budgets on larger maps

4. **Maintain migration hygiene**
   - docs stay current
   - parity reports stay current
   - worktree branches stay scoped and reviewable

## Working norms

- Prefer headless, explicit, deterministic code paths
- Keep dense world data in typed arrays
- Use parity harnesses as validation tools during migration
- Keep UI concerns separated from the library core
- Update tests and reports whenever behavior changes

## Quick references

- Main docs: `README.md`
- Architecture: `docs/architecture.md`
- Migration plan: `docs/migration-plan.md`
- Roadmap / todo: `docs/todo.md`
- Latest parity report: `artifacts/parity/latest-report.json`
- Downstream parity report: `artifacts/parity/downstream-harness-report.json`
- UI screenshots and drift reports: `screenshots/`
