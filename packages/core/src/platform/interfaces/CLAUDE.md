# platform/interfaces: the interfaces of the portal (slice 2h part 2, 30 Nov 2026)

PLAT-50, PLAT-06 · SA-12 Interfaces. Plan: `../../../../../../docs/plans/shared-services-2h.md` (rules IF-1 to IF-8, decisions D-1 to D-3, D-5). Flow: `docs/flows/17-system-status-processors-interfaces.md`.

## What it owns

- `registry.ts`: `INTERFACES`, the list in code. An interface exists because it is registered here: key, name and purpose (German and English), `core` (the portal cannot run without it), `sendsPersonalData`, the core processor it belongs to, and `check()` (never throws: a failure is an answer). Today the four built services: `email`, `push`, `file-storage`, `virus-scan`, all core.
- `interface_connections`: one row per interface, for the group (`unit_id` null) or a hotel: on or off, `AUTOMATIC` or `MANUAL`, the health from the last check (`OK`, `ERROR`, `UNKNOWN`), how it runs here (`runs_as`: the adapter's name), last check, last success, last error and its cleaned text, failed checks in a row, when the outage was told, its processor. The rows of the list are written at deploy (`seedCatalogue`). Row-level security: a group row is read by whoever may see interfaces, a hotel's row in its hotel; written at group level.
- The trigger `interface_connections_processor` (`app.check_interface_processor`): an interface that sends personal data and is not core cannot be switched on unless its processor is documented (`PROCESSOR_NOT_DOCUMENTED`).
- `interfaces.service.ts`: `listInterfaces`, `interfaceDetail`, `checkInterfaces` (the job `interfaces.check`, every minute; checks what is due by `interfaces.check.intervalMinutes`), `checkInterfaceNow`, `changeInterface`, `interfaceState` (for a module that depends on an interface).

## Adding an interface (a later module)

1. One entry in `INTERFACES` with its `check()`; `core: false`; `sendsPersonalData` as it is.
2. Its row: group-wide rows come from `seedCatalogue`; a hotel's row is written by the module when the hotel sets the interface up. It starts switched off when it sends personal data.
3. Its service in the processor register (`processor_id`), documented before it is switched on.
4. Where the module needs the interface: `interfaceState(tx, key, unitId)`; when `usable` is false, show `AutomationUnavailable` (`apps/web/components/errors/automation-unavailable.tsx`) and offer the manual way.
5. The name of a new adapter (`runs_as`) gets a text `interfaces.runs-<name>` on SA-12.

## Rules

| Rule | Where | Error |
|---|---|---|
| IF-1: an interface exists because code registers it | `registry.ts` | – |
| IF-2: each active, automatic interface is checked every `interfaces.check.intervalMinutes` (5); the check talks to the service outside any transaction | `checkInterfaces` | – |
| IF-3: the state shown: inactive, manual, error, not checked yet, active | `stateOf` | – |
| IF-4: after `interfaces.failure.notifyAfterConsecutive` (2) failed checks in a row the outage is told once (`interfaces.outage`), and its end once (`interfaces.restored`): to system administration; for a hotel's interface to who may see interfaces there | `applyCheck` | – |
| IF-5: no page waits for an interface | the job; `interfaceState` reads the row | – |
| IF-6: "Check now" | `checkInterfaceNow` | `PERMISSION_DENIED` 403 |
| IF-7: on, off, manual only for interfaces that are not core; switching on needs a documented processor when personal data is sent | `changeInterface`, the trigger | `INTERFACE_CORE` 409, `PROCESSOR_NOT_DOCUMENTED` 422, `VERSION_CONFLICT` 409 |
| IF-8: seeing `admin.interfaces_view` (in any hotel), changing `admin.interfaces_manage`; changes are in the audit log (`InterfaceConnection`) | every function | `PERMISSION_DENIED` 403 |

The reason of a failed check is kept through `scrub` (no address, id or quoted value). A real failure while sending or storing is not counted here: it is an error on System status.

Not built yet (decision D-2; with the first interface that synchronises data): freshness per data feed and "data may be outdated", the log of synchronisation runs, schedules an admin can change, a value entered by hand.

## Tests

`packages/core/tests/processors-interfaces.test.ts`, `apps/web/tests/processors-interfaces-routes.test.ts`, `apps/web/e2e/interfaces-processors.spec.ts`.

## After review 04 (1 Dec 2026; rules X-18, IF-9)

- Seeing: a group service for whoever may see interfaces in some hotel; a hotel's own interface only where the reader holds `admin.interfaces_view` (`seesIn`). The processor of an interface is shown to who keeps the register (`admin.processors_manage`), not to everyone with some group-wide grant.
- Changing and "Check now": `admin.interfaces_manage` held group-wide (`manages`): the rows are written at group level. A holder for single hotels gets `PERMISSION_DENIED` (was a database error). When a hotel's own interface arrives (build step 11), who manages it there is decided with it.
- IF-9: "Check now" only on an interface that is switched on and automatic (`INVALID_STATE` 409 otherwise).
