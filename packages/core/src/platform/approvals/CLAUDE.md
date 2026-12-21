# platform/approvals: My Approvals (slice 2e part 3, 27 Nov 2026)

PLAT-35 · COM-13 My Approvals, COM-14 Approval decision. Plan: `../../../../../../docs/plans/shared-services-2e.md` (rules AP-1 to AP-7, decisions D-9 to D-11). Flow: `docs/flows/11-tasks-and-approvals.md`.

## What it owns

`approval_requests` (central or a hotel's; row-level security as on master data: everyone reads the group's and their hotels' rows, a group row is written at group level, a hotel's in the hotel; never deleted): source, record (`entity_type`, `entity_id`), kind (`DECISION`), summary, who asked and when, status (`FOR_APPROVAL`, `APPROVED`, `REJECTED`, `RETURNED`, `CANCELLED`), the source's own word for the outcome, who decided and when, reason, "decided for" (substitutes, step 3, empty). One open request per record and kind (unique index `approval_requests_open_key`).

- `sources.ts`: `APPROVAL_SOURCES`. One entry per kind: the right that decides (group level or in the request's hotel), the record type, whether who asked may decide too (AP-6). Two: `masterdata.local-value` (`admin.master_data_central`, group level) and, since step 6 part 3, `time.correction` (`time.correction_decide` in the hotel, by department, never to the person, module `time`).
- `approvals.service.ts`: `openApproval`, `closeApproval`, `cancelApproval`, `renameApproval`, `moveApproval` (in the source's transaction), `listApprovals`, `getApproval`, `countApprovals` (the session overview's `approvalCount`), `mayDecide`.
- Routes: `approvals` (GET, `source`, `cursor`), `approvals/:id` (GET). Deciding goes through the source's own route.
- Screen: `apps/web/app/(app)/approvals/` (COM-13 with the drawer COM-14; a list value opens the review sheet of SA-08). Menu entry `approvals` (`platform/navigation/pages.ts`, `anyOf` the sources' rights), a count in the sidebar, the header and "More".

## Rules

| Rule | Where | Error |
|---|---|---|
| AP-1: a request is written in the transaction that makes something wait and closed in the one that decides it | the source calls `openApproval` / `closeApproval` / `cancelApproval` | – |
| AP-2: My Approvals lists the open requests whose source's right the reader holds (in the request's hotel, or at group level), newest first, by kind, with counts | `listApprovals`, `countApprovals` | – |
| AP-3: deciding is the source's rule, with its version; two decisions at once: one wins, the other is "already decided" | the source (`reviewMasterValue`: `ALREADY_DECIDED` before the version check) | `ALREADY_DECIDED`, `VERSION_CONFLICT` 409 |
| AP-4: a record that no longer waits (a value deactivated) cancels its request; COM-14 shows "no longer needed" | `cancelApproval` | `INVALID_STATE` 409 from the source |
| AP-5: who may decide is told when a request arrives (`approvals.requested`, group "Approvals", cannot be switched off; recipients `groupHolders` or `holders`); who asked is told the outcome by the source (`masterdata.value.reviewed`) | `openApproval` | – |
| AP-6: who asked does not decide unless the source allows it (`ownAllowed`; the list-value review does) | the source | `OWN_REQUEST_NOT_ALLOWED` 403 |
| AP-7: task reviews stay in My Tasks | – | – |
| A request is read by who may decide its source, in any state | `getApproval` | `NOT_FOUND` 404 |
| T-39 (step 6 part 3): a source `byDepartment` is listed, counted, opened and told by the record's department (`unit_department_id`): with the right for the whole hotel (ALL) every one, with DEPARTMENT those of the departments the reader heads today. A source `notToSubject` never reaches the person it is about (`subject_employee_id`), whoever asked: also one the portal opened (`openApproval` with no context: asked by nobody, the system as actor). The fan-out asks the same through `getApproval` (`mayDecide` with the request's place). The source `time.correction` is both | `decidable`, `mayDecide`, `openApproval` | `NOT_FOUND` 404 |
| Review 11 F-07 (R-4): a source with a `module` is listed, counted, opened and told only in hotels where that module is usable for the reader (`moduleAvailability`: Live; a pilot open to them; Test or a closed pilot only for who manages modules); where it is off the request opens with `may.decide` false. `time.correction` names `time` | `usableUnits`, `getApproval` | `NOT_FOUND` 404 |
| Review 11 F-16: an open request routed by department follows its record to another department, in the source's transaction | `moveApproval` | – |

## Adding a source (a later module)

1. An entry in `APPROVAL_SOURCES` (key, right, level, record type, `ownAllowed`; `byDepartment` and `notToSubject` where it is routed by department and never to its person, with `unitDepartmentId` and `subjectEmployeeId` given to `openApproval`).
2. In the module's own transactions: `openApproval` where the record starts to wait, `closeApproval` where it is decided (status and the module's word for the outcome), `cancelApproval` where it no longer waits.
3. The right in the `anyOf` of the `approvals` page; the kind's text in `approvals.kind-…` and the filter in `approvals-list.tsx`; the drawer for the kind in `ApprovalDecision`; the kind's word in `KIND_OF` and in the text of `approvals.requested`.

Lock order: the source's own locks first (a master list), then the request row (`openOf` takes it `FOR UPDATE`).

## Tests

`packages/core/tests/time-approvals.test.ts` (step 6 part 3: by department, never the person, told the same way, closed and cancelled), `packages/core/tests/approvals.test.ts` (5: written with the value, seen by who reviews, closed by the review, two reviews at once, deactivated and reactivated, the migration's statement), `packages/core/tests/masterdata.test.ts` (the review answers `ALREADY_DECIDED`), `apps/web/tests/approvals-routes.test.ts`, `apps/web/e2e/approvals.spec.ts`.

## Not built yet

Substitutes and "decided for", per-person assignment rows (step 3); approve / reject / return with a comment for the later kinds (with their modules); due dates and reminders on requests.
