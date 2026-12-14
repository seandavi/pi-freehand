# Notes for coding agents

- Run `just check` (or `npm run check`) before you finish; it is what CI runs.
- Pure logic lives in `src/*.ts` other than `index.ts` and is unit-tested in `test/units.test.ts`. `src/index.ts`
  only wires pi events to it; test it through `test/fake-pi.ts`.
- Keep the model-facing side minimal: no new prompt text, tools or reminders without an issue that justifies them.
- The `[freehand:usage]` marker crosses process and version boundaries: add fields, do not rename them.
- `calculateCost` from pi-ai mutates the usage it is given; always pass a copy.
- `scripts/smoke.sh` and `scripts/smoke-codemode.sh` spend real money (cents). Run them only when asked or when
  changing marker I/O or tool-result handling.
