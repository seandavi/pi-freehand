# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).
pi shows entries newer than the installed version after an update, so write them for users.

## [Unreleased]

## [0.1.0] - 2026-12-05

### Added

- Published on npm as `@seandavi/pi-freehand` (the unscoped `pi-freehand` is an unrelated package).
- Freehand mode for pi (`--freehand` or `PI_FREEHAND=1`): one `bash` tool and Freehand's runtime prompt, adapted.
- A meter line after every turn: turn, context, tokens and cache share, cost, budget, elapsed time, depth.
- Usage roll-up from nested `pi -p` runs through `[freehand:usage]` markers on stdout and stderr, counted once per
  child and recorded in pi's own usage totals.
- Dollar and token budgets passed down to children, reported or enforced (`PI_FREEHAND_BUDGET_HARD=1`).
- `PI_FREEHAND_MAX_DEPTH` to refuse tools below a depth.
- `PI_FREEHAND_PRICE_AS` to estimate cost for zero-rate models.
- Documentation: frontier models only; why history stays append-only (prompt cache); how usage rolls up.

### Fixed

- Pricing a zero-rate model with `PI_FREEHAND_PRICE_AS` no longer writes the estimate into the message's own usage
  (pi-ai's `calculateCost` mutates its argument), so pi's footer and saved session keep the provider's figures.

[Unreleased]: https://github.com/seandavi/pi-freehand/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/seandavi/pi-freehand/releases/tag/v0.1.0
