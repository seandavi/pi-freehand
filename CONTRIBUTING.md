# Contributing to pi-freehand

Thanks for helping. This guide covers how to propose a change, how to set up, and what a pull request needs to be
merged. By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Ways to help

- **Report a bug** with the [bug template](https://github.com/seandavi/pi-freehand/issues/new?template=bug.yml).
  Include the pi version (`pi --version`), the command you ran, the environment variables you set, and the meter or
  marker lines you saw.
- **Suggest a feature** with the [feature template](https://github.com/seandavi/pi-freehand/issues/new?template=feature.yml).
  Say what you are trying to do, not just the change you want; there may be a smaller way.
- **Improve the docs.** Small fixes can go straight to a pull request.
- **Add tests**, especially for edge cases in marker parsing, budgets and pricing.

For anything bigger than a small fix, **open an issue first** so we can agree on the approach before you spend time
on it. Design discussion belongs in the issue; the pull request is for the code.

## Setup

You need Node ≥ 22.19, npm, and optionally [`just`](https://github.com/casey/just).

```bash
git clone https://github.com/seandavi/pi-freehand && cd pi-freehand
npm ci
just check        # or: npm run check
```

To try your checkout in pi:

```bash
pi -e ./src/index.ts --freehand          # this run only
just link                                # every pi process, including children; `just unlink` to undo
just smoke anthropic/claude-haiku-5-5    # a live parent → child run (needs credentials; costs < $0.01)
```

## Making a change

1. **Branch from `main`**: `git switch -c fix/short-description`.
2. **Keep the shape.** Logic goes in a pure module under `src/` (no pi imports, no state) with a unit test in
   `test/units.test.ts`. `src/index.ts` only holds state and connects pi events to those modules; test it through
   `test/fake-pi.ts` in `test/extension.test.ts`.
3. **Keep the model-facing side small.** The point of Freehand is that the model gets a short description and one
   tool. Changes that add prompt text, tools or runtime reminders need a strong reason in the issue.
4. **Keep the marker format compatible.** `[freehand:usage]` lines cross process and version boundaries. Add fields
   rather than renaming them; bump `v` only for a breaking change, and keep reading the old one.
5. **Run `just check`** (typecheck, Biome lint and format, Vitest). `just fix` applies formatting.
6. **Update `CHANGELOG.md`** under _Unreleased_ for anything a user would notice, and the README if behavior or
   configuration changed.

### Commits

- One logical change per commit, with a message that says **why** in the imperative: "Count a child's report once",
  not "fixed stuff".
- [Conventional Commits](https://www.conventionalcommits.org/) prefixes (`fix:`, `feat:`, `docs:`, `test:`,
  `chore:`) are welcome but not required.
- Reference the issue: `Fixes #12`.
- If an AI agent wrote part of the change, say so with a `Co-Authored-By:` trailer. Agent-written code is held to
  the same bar as any other, and the human opening the pull request is responsible for it.

## Pull requests

- Fill in the template. Small, focused pull requests are reviewed fastest.
- CI must be green on Node 22, 24 and 26.
- New behavior needs a test that fails without the change.
- Expect review comments; they are about the code, not you. Reply or push a fix; resolve a thread once it is
  addressed.
- Maintainers squash-merge, so the pull request title becomes the commit message on `main`.

## What reviewers look for

- Does it fit Freehand's idea: fewer decisions made for the model, not more?
- Is usage still counted exactly once, at every depth, including when a child is killed?
- Is it tested, including the failure path?
- Are the docs and changelog updated?

## Releases

`main` is always installable (`pi install git:github.com/seandavi/pi-freehand`). For a release, move _Unreleased_
entries under a new version in `CHANGELOG.md`, bump `version` in `package.json`, and tag `vX.Y.Z`. pi shows changelog
entries to users when the version increases.
