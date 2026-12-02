# platform/masterdata: master data (slice 2a part 3, 26 Nov 2026)

PLAT-61, PLAT-62, PLAT-63 · SA-08 Central master data, ADM-79 Local master data, COM-30 picking a value. Plan: `../../../../../../docs/plans/shared-services-2a.md` (rules MD-1 to MD-9, decisions D-7 to D-9).

## What it owns

| Table | Belongs to | Notes |
|---|---|---|
| `master_lists` | The group | The catalogue of lists. Written from `lists.ts` when migrations run (`seedCatalogue`); the app role only reads it |
| `master_values` | Central (`unit_id` empty) or one hotel | Row-level security as on `settings`: everyone reads the central values and those of their hotels; a central value is written at group level only, a hotel's value in that hotel. The app role cannot delete |

- `lists.ts`: `MASTER_LISTS`. `department` (`OWN_TABLE`: it has its table and screen under Employees, and is listed here with a link) and `employee-function` (`GENERIC`, local additions allowed and reviewed). A module adds its list here and names in `uses` the table and column that carry a value (MD-9).
- `masterdata.service.ts`: `listMasterLists`, `listMasterValues`, `getMasterValue`, `createMasterValue`, `updateMasterValue`, `deactivateMasterValue`, `reactivateMasterValue`, `reviewMasterValue`, `pickMasterValues`, and `assertValueUsable` for a module that stores a value.
- Routes (`apps/web/app/api/v1/`): `master-lists` (GET), `master-lists/:key/values` (GET), `master-values/:id` (PUT create, GET, PATCH), `master-values/:id/deactivate`, `reactivate`, `review` (POST), `pick/values` (GET).
- Screens: `apps/web/app/(app)/settings/master-data/` (SA-08) and `admin/master-data/` (ADM-79, the menu's "Hotel settings"), both drawn by `components/masterdata/master-data.tsx`.

## A value

Central or local (`is_local` = it has a hotel). `code` is made from the name once and never shown. `label` is the German name, `labels.en` the English one. `synonyms` only on central values. A local value has `central_mapping_id`: the central value it counts as in group reports.

Review state of a local value (`review_status`): `NOT_REQUIRED` (central values, and lists without review) → `PENDING` at creation → `MERGED`, `KEPT_LOCAL` or `ADOPTED` by the review. These names replace the data model's `ACCEPTED` / `REJECTED`: the design has three outcomes, and "rejected" fits none of them.

| From | To | Where | Who |
|---|---|---|---|
| – | active (`PENDING` for a local value of a reviewed list) | `createMasterValue` | Central: `admin.master_data_central`; a hotel: `admin.master_data_local` there |
| active | deactivated | `deactivateMasterValue` (also the merge of a review) | The same right for the value's place |
| deactivated | active | `reactivateMasterValue` (not after a merge: the name is the central value's now) | The same |
| `PENDING` | `MERGED` (and deactivated), `KEPT_LOCAL`, `ADOPTED` (and central) | `reviewMasterValue`, with a reason | `admin.master_data_central` |

## Rules

| Rule | Where | Error |
|---|---|---|
| MD-1: central values with `admin.master_data_central`; a hotel's values with `admin.master_data_local` in that hotel, only in lists that allow local values. Reading the screens needs one of the two | `assertReads`, `forChange`, `createMasterValue` | `PERMISSION_DENIED` 403, `LOCAL_NOT_ALLOWED` 422; another hotel: `NOT_FOUND` 404 (a list asked for another hotel: `UNIT_OUT_OF_SCOPE` 403) |
| MD-2: names are unique in a list and place, whatever the case, also against the English names and, among central values, the synonyms. A central name may not repeat the name of an active local value (review that one instead; detail code `local`) | `assertNamesFree`, unique index `master_values_label_key` | `VALUE_NAME_TAKEN` 409 |
| MD-3: a local value needs an active central value of the same list as its mapping | `createMasterValue`, `centralTarget`, trigger | `CENTRAL_MAPPING_REQUIRED` 422, `VALIDATION_ERROR` 400 (field `centralMappingId`) |
| MD-4: a local name that is a central name, English name or synonym is refused; the answer's detail carries the central value's id (`code`) and name (`message`) | `assertNamesFree`; the trigger `master_values_check` for name and synonyms | `SYNONYM_OF_CENTRAL` 409 |
| MD-5: never deleted. A deactivated value is not offered (`pickMasterValues`) and stays on old records. A replacement is an active value of the same list: a central one, or one of the same hotel | `deactivateMasterValue` | `INVALID_STATE` 409, `VALIDATION_ERROR` 400 (field `replacedById`) |
| MD-6: a central value that active local values belong to needs a central replacement; all its local values are mapped to it then | `deactivateMasterValue` | `VALUE_HAS_MAPPINGS` 409 (detail code = how many) |
| MD-7: a local value is usable while it waits (D-9). The review ends one of three ways, with a reason, once; a second review (also at the same moment) is told it was decided already (slice 2e, AP-3) | `reviewMasterValue` | `ALREADY_DECIDED` 409, `INVALID_STATE` 409, `VALIDATION_ERROR` 400 (field `note`, `mergeIntoId`) |
| MD-8: every change takes the list's lock (`lockMasterList`), reads the value again and checks the version | `forChange`, `createMasterValue` | `VERSION_CONFLICT` 409 |
| MD-9: "used" counts the rows of the list's `uses`; a merge moves them to the central value | `usedCounts`, `reviewMasterValue` | – |
| PK-1: picking is searched and paged on the server; anyone with a role in the hotel may read its values | `pickMasterValues` | `NOT_FOUND` 404 for another hotel or a list without values here |

## In the database (`prisma/sql/master-data.sql`)

Checks: local means "has a hotel"; a local value has a mapping, a central one has none; `active` and `deactivated_at` go together. Trigger `master_values_check`: the mapping is a central value of the same list; a replacement is a value of the same list; the name of an **active** local value is no central name or synonym (a merged local value keeps its name, which is the central value's synonym on purpose).

## Callers and side effects

- My Approvals (slice 2e, `../approvals/CLAUDE.md`): a local value created waiting opens a request (`openApproval`), the review closes it (`closeApproval`, outcome MERGED, KEPT_LOCAL or ADOPTED), deactivating cancels it and reactivating a value still waiting opens a new one; a rename changes its summary.
- Every change writes an audit entry (`MasterValue`): a central value group-level, a hotel's value in the hotel's name, so the hotel reads a review and its reason in the value's history.
- `seedCatalogue` (deploy) writes `master_lists`.
- The employee function is the first user of a list (rule E-10 in `modules/hr`): `employee_units.function_value_id`, named in the list's `uses`. "Used" on a value counts assignments; a merge moves them. The migration `employee_function_value` made one central value of every function text that existed.

## Tests

`packages/core/tests/masterdata.test.ts` (28: the rules, the departments rule E-11, the function as a value, the migration's own statements on sample texts), `apps/web/tests/masterdata-routes.test.ts` (6), `apps/web/e2e/master-data.spec.ts` (2 browser flows).

## Pitfalls

- "Used" and a merge see the rows the actor's scope sees. The central right is held group-wide by the Super Admin, who sees every hotel; a custom holder with fewer hotels would count and move only those.
- When a value is adopted as central, another hotel may hold a local value of the same name: it stays, and that hotel is not told (notifications come with 2b).
- `assertValueUsable` takes the list's lock shared; a caller that holds other locks takes them first (employee, hotel, …, then the list).
- `LOCAL_NOT_ALLOWED` has no test: no generic list without local values exists yet.
- Not built: telling the hotel about a review (2b), the date a value was last used (needs each module's records), a central admin adding a value for one hotel from SA-08 (the hotel adds it under "Hotel settings").

## After review 04 (1 Dec 2026; rule X-18)

Which hotels' own values a reader gets is `reachOf(ctx)`: every hotel for who keeps the central lists (`admin.master_data_central`), otherwise the hotels where they keep the hotel's lists (`admin.master_data_local`); never every hotel they hold some role in. It cuts the list without a hotel named, the counts of the catalogue, the "mapped local values" of a central value and the count of uses. One value: a reader who keeps no lists anywhere gets 403, one who keeps another hotel's gets 404.

## Review 04, small points (rule MD-10; fix round of 1 Dec 2026)

- A merge adds the hotel's word to the central value as a synonym only once no other hotel uses that word as an active value of its own (a local name may not repeat a central name or synonym, so that value could no longer be changed). The word is added when the last such value is merged.
- A value that is out of use (deactivated, or merged) is not changed: `updateMasterValue` answers `INVALID_STATE`. A merged value is never brought back (`reactivateMasterValue`: `INVALID_STATE`); a hotel's value comes back only onto a central value that is in use (`VALIDATION_ERROR`, field `centralMappingId`).
- Central has no local values: `createMasterValue` with Central as the hotel answers `NOT_AVAILABLE_FOR_UNIT_TYPE` 422.
- The name check looks at central values first, so the answer for a word that is both a central synonym and an old value of the hotel is always "use the central value" (it used to depend on the order of the rows).
- A change of an employee's department looks at the function again under the list's lock (`changeAssignment` in `modules/hr`): a merge moves assignments without the employee's lock, and the change could write the merged value back.
- Tests: `masterdata.test.ts` ("review 04: small points of master data"), `review-03-employees.test.ts` (the merge against a department change, a dozen rounds).

## Review 05 fixes (1 Dec 2026)

- F-13: "used by" of the working-time models counts through the person's assignments (`hotelThroughEmployee`). F-34: merging a document type moves the personnel documents too (`uses`).
- F-38: a hotel's value that is out of use (not merged) can get a new central value (`updateMasterValue` with `centralMappingId` only) when the one it counted as was switched off, and then be brought back.

## Review 06 fixes, part 3 (2 Dec 2026; F-07, decision 5)

A document type is not merged into a central type of another sensitivity or personnel mark while records use it (`INVALID_STATE`, detail `mergeIntoId.other_sensitivity` with the number of records). Probe A3.
