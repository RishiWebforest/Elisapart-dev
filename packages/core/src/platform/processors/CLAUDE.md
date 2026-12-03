# platform/processors: the processor register (slice 2h part 2, 30 Nov 2026)

PLAT-74 · SA-28 Processor register (a tab of "Interfaces"). Plan: `../../../../../../docs/plans/shared-services-2h.md` (rules PR-1 to PR-6, decisions D-4, D-5). Flow: `docs/flows/17-system-status-processors-interfaces.md`.

## What it owns

- `processors`: every outside service that receives personal data, one register for the whole group: name (unique without regard to case), kind (`PROCESSOR_KINDS`), provider, purpose, which data, place of processing, the agreement's date, the next review, the state (`DOCUMENTED`, `DOCUMENTATION_MISSING`, `RETIRED`), `core_key` for the three services the portal needs to run. Group table: read and written only at group level (`prisma/sql/processors-interfaces.sql`). Never deleted.
- Its two documents, the data processing agreement and the privacy information, are files on the processor: the file place `Processor` with the purposes `agreement` and `privacy` (`platform/files/places.ts`): one PDF each, replaced by a new version, kept by the file service as files of Central (the first `CENTRAL` unit; without one there is nowhere to keep them and the page says so). Only holders of `admin.processors_manage` see or add them.
- `core.ts`: `CORE_PROCESSORS` (hosting, e-mail delivery, push delivery), written at deploy by `seedCatalogue`, once each (`ON CONFLICT (core_key) DO NOTHING`), without a provider's name. They start "documentation missing".
- `processors.service.ts`: `listProcessors`, `processorDetail`, `saveProcessor` (a new service under the id the page made), `changeProcessor` (fields, `retired`), `refreshProcessorState` (called after a change and by the file place when a document is added or removed).

## Rules

| Rule | Where | Error |
|---|---|---|
| PR-1: name, kind, purpose and which data are needed; provider, place and next review are optional; the name is unique | `clean`, `saveProcessor`, `changeProcessor` | `VALIDATION_ERROR` 400, `DUPLICATE` 409 |
| PR-2: documented means both documents and the agreement's date; the view names what is missing (`missing`). Nobody sets the state by hand | `refreshProcessorState`, `viewOf` | – |
| PR-3: a document is replaced by a new version; nothing is deleted | the file place (`many: false`) | – |
| PR-4: a service is retired, not deleted; a core service, or one an active interface uses, cannot be retired | `changeProcessor` | `PROCESSOR_IN_USE` 409 |
| PR-5: the next-review day reminds who keeps the register, once per day set (`processors.review`) | `monitorBackups` in `platform/backups` (the hourly watch) | – |
| PR-6: `admin.processors_manage` at group level; every change is in the audit log (`Processor`) | every function | `PERMISSION_DENIED` 403 |
| D-5: a service that is no longer documented switches off the interfaces that send personal data to it, except core services | `refreshProcessorState` | – |

## Tests

`packages/core/tests/processors-interfaces.test.ts`, `apps/web/tests/processors-interfaces-routes.test.ts`, `apps/web/e2e/interfaces-processors.spec.ts`.

## After review 04 (1 Dec 2026)

- PR-2 as corrected: a document counts once its virus check is done (`CLEAN`, or `NOT_SCANNED` where no scanner runs). While it is checked the view names it under `checking` and the register page looks again by itself; the place's `onChanged` refreshes the state when the check finishes or a version is taken out.
- `refreshProcessorState(tx, by, id)` takes who acts (a person or the system: a document removed for a virus).
- An interface switched off because its service lost its documents gets its own history entry (`InterfaceConnection`, reason "its service is no longer documented").
- X-19: "Add" sent twice at once is one service.

## Review 05 fixes (1 Dec 2026; F-26)

A renewed document whose new version waits for its check still counts by its earlier, checked version (`documentsOf`): the service stays documented and its interfaces stay on.

## Review 08 fixes, part 4 (3 Dec 2026; F-09)

`refreshProcessorState` locks the service row before it reads the documents and the date, so a save of the service and the end of a document's virus check work out the state one after the other (each alone used to conclude "documentation missing"). Probe P-PS (12 rounds).
