# Elisapart portal

Code rules: `AGENT.md` (read it before changing code). Project knowledge lives one level up, in the Elisapart workspace:

- `../CLAUDE.md`: how we work (plan first, never push or deploy, spec is read-only).
- `../docs/ARCHITECTURE.md`: how the system fits together. `../docs/plans/`: approved and pending plans.
- `../docs/STATUS.md`, `../docs/DECISIONS.md`, `../docs/KNOWN-ISSUES.md`: keep them current in the same session as the change.
- `../docs/flows/`: business flows, states and error codes. `../design/frames.json`: where each screen is in Figma.

Each module in `packages/core/src/modules/<domain>/` has its own `CLAUDE.md`.
