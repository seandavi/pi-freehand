# pi-freehand tasks. `just` lists them.

default:
    @just --list

# Install dev dependencies
setup:
    npm ci

# Typecheck, lint and test: what CI runs
check: typecheck lint test

typecheck:
    npx tsc --noEmit

lint:
    npx biome check .

# Apply formatting and safe lint fixes
fix:
    npx biome check --write .

test *args:
    npx vitest run {{args}}

coverage:
    npx vitest run --coverage

# Link this checkout into ~/.pi/agent/extensions so every pi process (and its children) loads it
link:
    ln -sfn "$PWD" ~/.pi/agent/extensions/pi-freehand
    @echo "linked ~/.pi/agent/extensions/pi-freehand -> $PWD"

unlink:
    rm -f ~/.pi/agent/extensions/pi-freehand

# Live parent -> child run against a real model (spends a few cents). MODEL=provider/id to choose.
smoke model="":
    scripts/smoke.sh {{model}}

# Live check of child runs from codemode scripts, and of a bash-only run (spends a few cents)
smoke-codemode model="":
    scripts/smoke-codemode.sh {{model}}
