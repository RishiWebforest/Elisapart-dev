# Module: hr (employees and departments)

First slice built on 23 Nov 2026 for a demo, out of roadmap order (`../../../../../../docs/plans/demo-employees-tasks.md`). Build step 3 follows the plan `../../../../../../docs/plans/employees.md` (approved 1 Dec 2026) in three parts; all three parts are built (1 Dec 2026): the full record (E-12 to E-18), the personnel file (PF-1 to PF-8), onboarding, offboarding and representation (ON, OF, RE, RS) below. The planned change of home hotel (UT-1, UT-2) moved out of the step.

## What it owns

| Table | Belongs to | Notes |
|---|---|---|
| `departments` | The group (no `unit_id`, no row-level security) | Central list: code, name, `active` (in the list or taken out, rule E-11). Listed in master data (SA-08) as a list with a table of its own |
| `unit_departments` | A hotel | Which departments the hotel has switched on |
| `employees` | The group (no `unit_id`, no row-level security) | Master data. **Never read it without `visibleAssignments`** (see E-1 and E-8) |
| `employee_units` | A hotel | Effective-dated `[effective_from, effective_to)`: hotel, department, function (a master value, E-10); one row is the home hotel |
| `working_time_models` | The group (side table of the master list `working-time-model`, key `value_id`) | Weekly minutes, workdays, default leave of a model. Kept on Master data (SA-08) with the right that keeps the value (`working-time.service.ts`) |
| `employee_terms` | The group, as `employees` | Working conditions by date, `[effective_from, effective_to)`, no overlap per person (exclusion). Values are copied from the model when set (E-12) |
| `employee_salaries` | The group, as `employees` | Monthly gross in cents by date, no overlap. Only `record.ts` (`conditionsOf`, through the field rules) and `conditions.service.ts` read it |
| `employee_bank_accounts` | The group, as `employees` | Append-only (no update or delete for the app role); the newest row from today on counts |
| `employee_own_changes` | A hotel (home hotel at the time; row-level security) | What the person changed themselves (phone, address, bank: only the last four characters) until someone marks it seen |
| `personnel_documents` | A hotel: the one that holds the file, the home hotel (row-level security) | A document of a person's personnel file: type (a personnel type of the list `document-type`), visibility (no default), source, official since, removed. One file each through the place `PersonnelDocument/file`; never deleted |
| `fixed_substitutes` | A hotel (row-level security) | A person's fixed substitute in a hotel, by account; one at a time (exclusion `fixed_substitutes_one`) |
| `representations` | A hotel (row-level security) | A period in which a substitute acts for a person; scheduled, active, ended or cancelled; one running per person and hotel (exclusion `representations_one`) |
| `representation_items` | A hotel (row-level security) | What was taken over (or done) in a representation |
| `return_summaries` | The person (`app.is_me`; anyone may write one) | What the person reads on return |
| `department_heads` | A hotel (row-level security) | Who heads a department of a hotel from a day; one head per department at a time (exclusion `department_heads_one_head`); never deleted |

`users.employee_id` links an account to its employee (foreign key since this slice; the database allows it for internal accounts only). The rights engine reads it as `principal.employeeId`.

## Rules

| Rule | Where | Error |
|---|---|---|
| E-1 (corrected 26 Nov 2026, review 03 F-04): an employee is visible through an assignment in a hotel where the reader holds `hr.employee_view`, if that assignment runs or is planned (it has not ended before today) or is the home assignment; scope "own" = the employee linked to the reader's account. A hotel the person has left no longer opens the record. An `endAssignment` that takes the person out of the actor's sight is kept, and its answer carries `gone: true` | `visibleAssignments` (`visible`), used by `loadVisible` and `listEmployees` | `NOT_FOUND` 404 |
| E-8 (review 03, F-03): of a visible person the reader gets the assignments and the history entries of the hotels where they may view employees, no other. "Any role in the hotel" (row-level security) is not enough. Each assignment carries `mayEdit`: the right to edit in that row's hotel, which is what the server asks for | `visibleAssignments` (`shown`), `detailOf`, `recordHistory(…, unitIds)` | – |
| E-9 (review 03, F-10): a corrected entry date may not lie after the start of any assignment of the person, in any hotel. One assignment that still starts on the old entry date moves along | `updateEmployee` with `assignmentSpan` | `VALIDATION_ERROR` 400 (field `entryDate`, reason `after_assignment`) |
| Master data, exit date and the account link are changed with the right in the **home hotel**. Someone who sees the person only through another hotel may not change them | `forChange` | `RECORD_OUT_OF_SCOPE` 403 |
| E-2: employee number unique in the group | unique index + check | `EMPLOYEE_NUMBER_TAKEN` 409 |
| E-3: one assignment per person and hotel at a time; one home hotel at a time | exclusion constraints `employee_units_no_overlap`, `employee_units_one_home`, and a check in `addAssignment` | `PERIOD_OVERLAP` 409 |
| E-4: the department must be switched on in the hotel | `activeDepartment` (hotel locked first) and the composite foreign key | `DEPARTMENT_NOT_IN_HOTEL` 422 |
| E-5: exit date not before entry; setting it → `EXIT_SCHEDULED`, cancelling → `ACTIVE` | `setExitDate`, `cancelExit` | `VALIDATION_ERROR` 400, `INVALID_STATE` 409 |
| E-6: an account belongs to at most one employee, and only an internal one that is not deactivated. Linking and removing the link both need the account in the actor's area (`admin.users_manage`) | `linkAccount`, `users_employee_id_key`, `users_employee_only_internal` | `ACCOUNT_ALREADY_LINKED` 409, `ACCOUNT_NOT_INTERNAL` 422, `ACCOUNT_NOT_ACTIVE` 422, `NOT_FOUND` 404 |
| E-7: a department with current or future employees cannot be switched off for the hotel | `switchInUnit` | `DEPARTMENT_IN_USE` 409 |
| Department code unique | unique index | `DEPARTMENT_CODE_TAKEN` 409 |
| E-10 (slice 2a, decision D-7): an employee's function is a value of the master list `employee-function` (`employee_units.function_value_id`): a central value or one of the assignment's hotel, active when it is chosen. A value the assignment already has stays when something else changes, also after it was deactivated. Requests send `functionValueId`; answers carry it and the name as `functionTitle`; the history names functions by name | `assertValueUsable` (it takes the list's lock shared, after the employee and the hotel) in `createEmployee`, `changeAssignment`, `addAssignment` | `VALIDATION_ERROR` 400 (field `functionValueId`, reason `not_in_list` or `not_active`) |
| E-11 (slice 2a, decision D-8): a department is taken out of the central list, or back into it, with `admin.master_data_central` and a view of the employees of every hotel. Out is refused while a hotel has it switched on with current or future employees; hotels that had it switched on without anyone lose it in the same step; a department that is out cannot be switched on | `setDepartmentActive`; routes `admin/departments/:id/deactivate`, `reactivate` | `DEPARTMENT_IN_USE` 409 (detail: how many hotels), `INVALID_STATE` 409, `PERMISSION_DENIED` 403 |

**Build step 3, part 1 (the record):**

| Rule | Where | Error |
|---|---|---|
| E-12: working conditions are dated. The first entry starts on the entry date; a change from a later day ends the running row the day before; the same day corrects the row in place; a day before today needs a reason (kept as the row's note and in the history). Model values are copied, so a later change of the model changes nobody. A model without values cannot be chosen | `changeTerms` (`placeDated`), `usableModel` | `VALIDATION_ERROR` (`effectiveFrom.first_from_entry`, `before_entry`; `reason.required`; `workingTimeModelId.no_values`, `not_in_list`, `not_active`) |
| E-13: leave left empty is the model's default; a different value is marked "set for this person" (`annualLeaveOverridden`) | `changeTerms` | – |
| E-14: salary is entered with `hr.salary_edit`, shown through the protected field `hr.employee.salary` (`hr.salary_view`; every reveal logged); others get `hiddenText` and `entered`. The history entry carries `sensitivity: 'hr.employee.salary'`. On My profile the person's own salary comes only with "Show" (`revealMySalary`, logged) | `changeSalary`, `conditionsOf`, `revealMySalary` | `PERMISSION_DENIED` 403 |
| E-15: bank details from today or later with `hr.bank_edit`; the IBAN checksum is checked (`normalIban`). Everyone who sees the record gets the last four characters; the holder and "Show" (`revealBank`, logged) need `hr.bank_view` or are the person's own | `changeBank`, `revealBank` | `VALIDATION_ERROR` (`iban.invalid`, `effectiveFrom.past`), `PERMISSION_DENIED` |
| E-16: the person changes their own phone and address (`updateOwnContact`) and bank details from today (`changeOwnBank`, marked for payroll) with `hr.profile_edit_own` (scope own: `ownerEmployeeIds`). Each change is a row in `employee_own_changes` and the message `hr.employee.own-change` to who edits employees in the home hotel (and who sees bank details, for a bank change). Who may edit the record sees the rows and marks them seen | `updateOwnContact`, `changeOwnBank`, `noticeOwnChange` | `VERSION_CONFLICT`, `NOT_FOUND` (no employee linked) |
| E-17: a department head from today or later (`admin.master_data_local` in the hotel); the person works in the hotel that day, is not deactivated and is not the setter (review 06); one head at a time. The head ends from a day; ending it on its first day withdraws it (rows are never removed). The engine reads the heads into `headedDepartments` (`loadHeadedDepartments`), so a right with the scope "department" reaches the people of that department; the account's `rights_version` is raised on every change | `setDepartmentHead`, `endDepartmentHead`, `engine/load.ts` | `PERIOD_OVERLAP` 409, `VALIDATION_ERROR` (`effectiveFrom.past`, `employeeId.not_in_hotel`, `employeeId.self_named`, `effectiveTo.before_start`), `INVALID_STATE` |
| E-18: an exit date before today needs a reason; it may not lie before the start of an assignment; "Add hotel" cannot start on or after the exit date | `setExitDate`, `addAssignment` | `VALIDATION_ERROR` |
| X-19: a change under the page's id sent twice is one change (the employee lock serialises them); an id of another person's row answers "not found"; a head id of a hotel the caller cannot see answers "not found" (`sameIdAgain`) | the services above | `NOT_FOUND` |

**Build step 3, part 2 (the personnel file, `personnel.service.ts`):**

| Rule | Where | Error |
|---|---|---|
| PF-1: a document is made with a personnel type (`document_types.personnel`) and an explicit visibility (`EMPLOYEE_VISIBLE` or `INTERNAL`); its one file follows through the ordinary upload into `PersonnelDocument/file` (`onPersonnelFileLinked` sets the file and gives it the document's type and the category `personnel-file`). An internal document needs the right to see internal documents, a disciplinary one `hr.disciplinary_manage` | `createPersonnelDocument`, `personnelType` | `VALIDATION_ERROR` (`documentTypeId.not_personnel`, `visibility.required`), `PERMISSION_DENIED` |
| PF-2, PF-3: a document is seen by its own rule (`accessTo`): who views personnel files with scope "all" in the hotel; an internal one only with `hr.personnel_file_internal_view` (field `hr.file.internal`), a disciplinary one only with `hr.disciplinary_view` (field `hr.file.disciplinary`); the person sees only what is marked for them, a disciplinary one too when marked (R5, `shownToSubject` in the field rules); the payroll office its own certificates. The file place asks the same rule, so viewer, download, pictures and search follow it. Opening an internal or disciplinary document (`personnelDocument`) is written to the access log; a download is logged by the file service | `accessTo`, `personnelDocumentForFiles`, `personnelDocument` | `NOT_FOUND` 404 |
| PF-4: the person files their own document (`hr.documents_upload_own`; not disciplinary), visible to them; they remove it ("remove from this record") until it is official. It becomes official when who manages the file marks it or changes its type or visibility | `createOwnDocument`, `updatePersonnelDocument`, the place's `manage`/`fixed` | `PERMISSION_DENIED`, `VERSION_CONFLICT` |
| PF-5: the payroll office (`payroll.documents_upload` in the holding hotel, module payroll live) files a certificate (type `lohnbuero-bescheinigung`, visible to the person); who manages the file is told (`hr.personnel.certificate`) | `fileCertificate`, `onPersonnelFileLinked` | `PERMISSION_DENIED`, `MODULE_NOT_LIVE` |
| PF-8: the retention scan lists the files of the personnel documents of people who left, from the exit date, by `personnel-file` (3 years); a file also on another record is not due | `runRetentionScan` (platform/retention) | – |
| A file leaving its document (removed, or a virus) removes the document (`onPersonnelFileUnlinked`); removed documents leave the lists, their history stays | `onPersonnelFileUnlinked` | – |
| X-19: the same id twice is one document (the employee lock serialises them); another person's or another hotel's id answers "not found" | `again`, `sameIdAgain` | `NOT_FOUND` |

The personnel types are seeded by their codes (`STARTER_PERSONNEL_TYPES` in `platform/files/catalogue.ts`) and kept on Master data like any document type (personnel, sensitivity, required at onboarding). A document's history is its own (record type `PersonnelDocument`), not the employee's: who sees the employee does not learn of a disciplinary document.

**Build step 3, part 3 (`lifecycle.service.ts`, `representation.service.ts`; the hourly job `hr.tick`):**

| Rule | Where | Error |
|---|---|---|
| ON-1: a new employee starts in onboarding. The checklist is worked out from the record: account, invitation sent (account invited or active), role in the home hotel, working time, leave, salary (Central), each document type required at onboarding | `createEmployee`, `checklistOf`, `onboardingOf` | – |
| ON-2: an item that does not apply is marked so with a reason (not the working time, leave or salary); "Finish onboarding" only when every item is done or does not apply (`hr.employee_create` in the home hotel); an exit date set during onboarding keeps it open | `markOnboardingItem`, `finishOnboarding` | `CHECKLIST_INCOMPLETE` 422, `VALIDATION_ERROR` (`key.not_skippable`), `INVALID_STATE` |
| ON-3: when only the salary is missing, who enters salaries in the home hotel is told once | `runLifecycleTick` (`notifyOnce`) | – |
| OF-1: offboarding shows the exit, the day of deactivation (`hr.offboarding.deactivationDelayDays` after it) and what is open in the home hotel: confirmations, tasks, roles, representations by the person; the checks of steps 6 and 7 say so | `offboardingOf` | – |
| OF-2: `hr.offboarding.alertDaysBefore` (28, 7) days before the exit, with something open, who manages offboarding in the home hotel is told, once per lead time | `runLifecycleTick` | – |
| OF-3: the job deactivates the person after the delay: the account (sessions end, links stop, reason OFFBOARDING), role assignments, fixed substitute entries, representations; the status "deactivated". Nothing is deleted | `deactivate`, `runLifecycleTick` | – |
| OF-4: deactivate at once with a reason (`hr.offboarding_manage` and `admin.users_manage` in the home hotel: the Super Admin by default) | `deactivateNow` | `PERMISSION_DENIED`, `VALIDATION_ERROR` |
| OF-5: "Cancel exit" returns to active, or to onboarding when it was never finished; after the deactivation it is refused | `cancelExit` | `INVALID_STATE` |
| RE-1: a fixed substitute per person (account) and hotel, from today on, by `admin.substitutes_manage`; the substitute works in that hotel; a new one ends the running one where it starts | `setFixedSubstitute`, `endFixedSubstitute` | `SUBSTITUTE_NOT_IN_HOTEL` 422, `PERIOD_OVERLAP` 409 |
| RE-2: a representation by hand for a period (the fixed substitute or another person of the hotel); a start within a minute is now; it starts and ends at its times (hourly job), is ended early, or is extended (review 06) | `startRepresentation`, `endRepresentation`, `extendRepresentation`, `runRepresentationTick` | `PERIOD_OVERLAP`, `INVALID_STATE` |
| RE-3: while it runs, the engine gives the substitute the person's rights in that hotel from a fixed list, marked `actingFor` (`DELEGABLE_RIGHTS` in `engine/load.ts`, review 05 fixes, decision 5b: an allow-list, a right a later module adds passes only when added there); starting and ending raise the substitute's rights version | `representationSources` | – |
| RE-4: the person's open tasks are listed on the substitute's Home; "Take over" makes the substitute responsible (it stays after the return) and is noted as an item | `myRepresentations`, `takeOverTask` | `NOT_FOUND`, `INVALID_STATE` |
| RS-1, RS-2: when a representation that ran ends with something taken over, the person gets a return summary, shown before Home until confirmed; one reminder `returnSummary.remindAfterHours` after it was first shown | `close`, `myReturnSummary`, `acknowledgeReturnSummary`, `runRepresentationTick` | – |

Lock order: the employee, then the person (`deactivate` → `endSessionsOf`; since review 09 the deactivation takes the head rows, then the person and the people of their representations lowest id first, then ends the heads: see "Review 09 fixes"); the representation (shared), then the task row (`takeOverTask`, since review 08 F-21; it read the representation after the task before); the substitute's account, then the representation row, before it is closed, ended, extended or started (review 06 F-10, review 07 F-04).

The record page shows the parts through `conditionsOf` (`record.ts`), with the employee already visible to the reader. The list shows today's working-time model.

Rights used (none added): `hr.employee_view`, `hr.employee_create`, `hr.employee_edit`, `hr.offboarding_manage` (exit date), `hr.unit_transfer` (add a hotel), `hr.salary_view`, `hr.salary_edit`, `hr.bank_view`, `hr.bank_edit`, `hr.profile_edit_own`, `hr.personnel_file_view`, `hr.personnel_file_manage`, `hr.personnel_file_internal_view`, `hr.disciplinary_view`, `hr.disciplinary_manage`, `hr.documents_upload_own`, `payroll.documents_upload`, `admin.master_data_central` (add, rename a department; central model values), `admin.master_data_local` (switch per hotel; department heads; a hotel's own model values), `admin.users_manage` (link an account). The protected field of job ticket and job bike was removed (step 3, decision 6): they are plain fields of the working conditions.

## The list

`listEmployees` takes `sort` from `EMPLOYEE_SORTS` (`name`, `number`, `status`; `-` in front for descending) and answers a page beyond the last with the last (rules LS-1, LS-2). The department filter finds the people who are in the department today or will be, not those who left it (review 03, F-11). In the search `%` and `_` are plain characters (F-12). A department id that is not one finds nobody; an employee id that is not one is "not found".

## Locks

`setDepartmentActive` locks the hotels that have the department switched on (lowest id first), then the department; `setUnitDepartment` takes the department's lock shared when it switches on, so "out of the list" and "switch on" cannot pass each other.

Every change to one employee starts with `lockEmployee` (row lock on `employees`), then reads; this holds for the working conditions, salary, bank details and the person's own changes too (see the table in `AGENT.md`). Writes that depend on a hotel's departments take `lockUnit` before reading the department, the same lock `setUnitDepartment` takes, so "switch off" and "assign someone" cannot pass each other.

## History

`recordHistory(tx, 'Employee', id, limit, unitIds)` reads the audit entries of the record (assignments carry the employee as root). Entries are written with the home hotel (or the assignment's hotel) as `unit_id`; the record passes the hotels whose assignments the reader got, so a hotel reads its own entries and nothing of another hotel (E-8).

## The one read across hotels

`assignmentSpan(tx, employeeId)` in `shared.ts` (E-9) counts the person's assignments in all hotels and returns the earliest start. It switches the caller's transaction to system scope for that single query and back, because the home hotel does not see the other hotels' rows and the employee is locked in that transaction. It hands out a count and a date, never a row. Approved with the fix plan for review 03; do not copy the pattern without asking (`AGENT.md` §9).

## Picking

`listLinkableAccounts(ctx, employeeId, { q, cursor, limit })` answers a part of the free internal accounts with `nextCursor` (rule PK-1); it searches name and address.

## Not built yet (step 3, parts 2 and 3)

The planned change of home hotel (UT-1, UT-2) with the move of the personnel file, moved out while building; the reminder before a sensitive right ends (RE-5); representation started by an approved absence (step 7). Local departments of a hotel. A department head does not see more tasks: department tasks moved out (step 3, decision 4).

## Tests

`tests/employees.test.ts`, `tests/review-03-employees.test.ts`, `tests/employees-record.test.ts` (part 1, with the person export); `tests/personnel-file.test.ts` (part 2); `tests/lifecycle.test.ts`, `tests/representation.test.ts` (part 3); the function as a list value and the migration that made it one in `tests/masterdata.test.ts`. A test names a function with `functionValue('Rezeption')` from the factories. Other test files that need "this account is an employee" use `createEmployeeRecord()` from the factories.

## Review 04 and review 03 F-21, small points (fix round of 1 Dec 2026)

- `listDepartments` answers `may.takeOut`: who may take a department out of the central list is who keeps it and sees the employees of every hotel, the rule `setDepartmentActive` applies. The Departments tab offers the button by it.
- The first "switch on" of a department in a hotel writes its history entry under the hotel's own row (it carried the department's id).
- `addAssignment` ("Add hotel") needs the transfer right in the new hotel and the edit right in the home hotel, as the screen asks. An assignment id that belongs to another person answers `NOT_FOUND`; the same request twice at the same moment is one assignment (X-19).
- `changeAssignment` takes the list of functions (shared) after the hotel and answers `VERSION_CONFLICT` when a merge moved the row meanwhile (MD-10).
- Tests: `review-03-employees.test.ts` ("review 04 and review 03 F-21: small points around employees").

## Review 05 fixes, part 1 (1 Dec 2026)

- F-01: salary and bank details are asked in the person's home hotel only; who cannot see it gets the replacement text (the field check has no fallback to "any hotel"; `anyUnit` only for IP addresses). The three tables of working conditions, salaries and bank details carry row-level security (`app.employee_in_scope`: an assignment in a hotel of the scope, or the person).
- F-03: the person export's files: their own records; what they filed for others is named, not included.
- F-04: a warning is managed (removed, replaced, changed) only with `hr.disciplinary_manage`; its subject reads only.
- F-06: a substitute is an internal, active colleague of the hotel for the whole period (`platform/rights/works-in.ts`); the engine passes rights only while the substitute still works there and the person is active. A representation needs an end, at most `representation.maxDays` (60).
- F-07: an exit for a person with roles beyond the actor's area needs `admin.users_manage` over that account; an exit whose deactivation day has passed needs it in the home hotel. The job ends only the roles in the hotels the person leaves and deactivates the account only when no role remains. `reactivateEmployee` (route `POST /admin/employees/:id/reactivate`) brings a deactivated employee back.
- Rule X-21 with its test `tests/rule-second-way.test.ts`.

## Review 05 fixes, part 2a: representation (1 Dec 2026)

- F-08 (decision 5b): the rights that pass are the list `DELEGABLE_RIGHTS` in `platform/rights/engine/load.ts` (tasks, approvals of purchasing and mandatory notices, comments, files, reading notices); nothing sensitive, no audit search, no export. A right a later module adds passes only when added there.
- F-09: nobody names themselves as substitute, fixed or in a representation (`VALIDATION_ERROR`, reason `self_named`); "covers tasks and approvals: no" passes no task or approval right (5d); a right the person is denied for some people does not pass. RE-5: giving a sensitive right for a time needs `admin.delegation_sensitive_grant` (`grantRightTx`); the holder and who gave it are reminded `rights.sensitiveGrant.remindHoursBefore` hours before it ends (`runSensitiveGrantReminders`, in the job `hr.tick`; event `account.rights.sensitive-ending`).
- F-10 (decision 5e, rule X-21): `close` is the one way a representation ends (by hand, the job, offboarding, the Users page, ending a role): summary, rights renewed, the history names an early end. `endRepresentationsWhereGone(tx, userId, now, actor)` ends what a person who left a hotel or was deactivated had there, ends their fixed-substitute entries today or withdraws those that had not started, and gives the open tasks a gone substitute took over back to the person. The hourly job also ends a running representation whose person or substitute is no longer there; each row in its own transaction, a failing row kept as an error (`representationsFailed`).
- F-11: taking over a task refuses its reviewer and moves its reminders; the history names "for whom" (`actingForUserId`). Generally: a write let through by a represented person's right puts that person on the audit entry (`engine/acting.ts`).
- F-22 (representation part): the tab works in the person's home hotel only; a reader who does not see it gets "managed by the home hotel" and no actions (`managedElsewhere`; a change answers `RECORD_OUT_OF_SCOPE`).
- F-23: one return summary per representation (unique key on the person and the representation).
- F-36: a fixed substitute set today is corrected the same day and one planned for later is withdrawn (`fixed_substitutes.withdrawn_at`; a withdrawn entry holds no period); ending one never reopens an ended entry; the picker offers only whom the server accepts; the tab needs `admin.substitutes_manage` (`may.representation` on the record); the return summary comes before other pages (`hasPendingReturnSummary`; since review 07 F-05 asked in `requirePageSession` on every page, a menu click included; Home and the task pages stay open); the task links open the task (`readsTaskThroughRepresentation`, asked by the tasks module after its own rule).
- Migration `review_05_representation`. Tests: the probes A2, C3, C4, C4b, C6, C9, C10, C11 and two rows of `rule-second-way.test.ts`.

## Review 05 fixes, part 2b: department heads, onboarding and offboarding, the job (1 Dec 2026)

- F-12: a head reaches the people who are in the department today or later (`ASSIGNMENT_RULE.departmentWhere`), not those who moved out. Being head ends with the head's assignment in that hotel (`endAssignment`), with deactivation, and when the department is switched off; a department switched on again starts without a head (`heads.ts`, `endHeads`). The engine counts a head only while the head works in that hotel today. Linking or unlinking an account renews its rights.
- Decision 15: setting a head gives the account the employee and department-head profiles in that hotel when it lacks them (`giveHeadProfiles`; role assignments with source `DEPARTMENT_HEAD` and the head row as `source_id`). Ending the head leaves them to the rights page.
- F-35: a head set by mistake is withdrawn on its first day (an empty period; the check allows `effective_to = effective_from`); the Offboarding check "rights and roles" counts rights given by hand too; the offboarding alert counts only what is open (acknowledgments, tasks, representations), not roles; "deactivate now" for the last Super Admin answers `LAST_SUPER_ADMIN` in a plain sentence.
- F-21: the job `hr.tick` handles each person in a transaction of their own and goes on after one fails (`lifecycleFailed`, kept as an error); the deactivation reads the person again under the lock and leaves an exit that was cancelled or moved meanwhile.
- F-22: onboarding and offboarding are worked out for the home hotel only; a reader who does not see it gets `managedElsewhere` and no actions.
- Migration `review_05_heads`. Tests: probes B2, B3a, B3b, B3c, C2; `employees-record.test.ts` (a head withdrawn on its first day; the two profiles).

## Review 05 fixes, part 3a: the employee record (1 Dec 2026)

- F-13: working-time models open for who keeps a hotel's lists: "used by" counts a model's rows in `employee_terms` through the person's assignments (`hotelThroughEmployee` in the list's `uses`). A hotel's own model is added and given its values there. Reading a model's values needs a right of the list; the value's row is locked, so two first saves at once give one model.
- F-14 (decision 10): the newest bank entry wins (`currentBankRow` orders by when a row was entered); an office entry planned for later that the person's own change came after never counts, and the office is told (`hr.employee.own-change` with `bank: replaced`). The record shows a planned change with its day (`bank.planned`). The account holder is revealed through the field rules and logged like the IBAN.
- F-15: the salary sheet reads amounts as the screen's language writes them (`parseAmount` in `apps/web/lib/format.ts`) and shows the amount before saving; anything else is refused.
- F-16: a corrected entry date takes the first working-conditions row and the first salary row along when they start on the old entry date (`moveFirstRows`), and refuses when they were changed since. The exit date is checked against the assignments of every hotel (`assignmentSpan` now also answers the latest start).
- F-33: workdays and leave with more decimals than kept are refused (`decimals`); the IBAN length is checked per country (`IBAN_LENGTHS`); working conditions, salary and bank details are refused for a deactivated person (`INVALID_STATE`) and after the exit date (`after_exit`); "change from a date" opens with the person's values; the salary is revealed, and logged, only on the record's view (`detailOf(…, { view: true })`, the answers to changes hold it back); "Show" on My profile names a salary that starts later; the person's own record leaves out the office's notes; the employee list filters by today's model (`workingTimeModelId`, also in saved views).
- Tests: probes B1, B4, B5a, B5b (its set-up follows decision 10), B7a, B7b, B10a, B10b; `review-05-fixes-record.test.ts` for the reported points; `apps/web/tests/amount-format.test.ts`.

## Review 05 fixes, part 3b: the personnel file and the history (1 Dec 2026)

- F-17 (decision 8): the History panel and the audit search leave out entries about a personnel document the reader may not open (`readsPersonnelDocument`, asked by `presentEntries`); the reason of a change whose value is hidden (a salary) is hidden with it, and the search does not read such a reason.
- F-18: a document no longer marked for the person closes its open "read and understood" requests to them (`cancelForFile` with the person), a new version does not ask them again (`askAgainForVersion`), and its validity reminders are planned again without them.
- F-19: on a personnel document the file viewer follows the personnel rules: being the uploader gives nothing of its own (the place's `manage` decides: who manages the file, or the person while their upload is not official); the type is changed in the personnel file only; asking others to confirm needs `hr.personnel_file_manage` there.
- F-20 (PF-6): validity reminders of a personnel document go to the person while it is marked for them (link "My documents") and to who manages the file in its hotel (link to the personnel file); without the person the series is kept under the system account and goes to the managers only (`file-reminders.ts`; a reminder's answer may name `recipients` and `also`).
- F-34: opening an internal or disciplinary document is logged in the viewer too (`logPersonnelDocumentOpen`); a document whose file never arrived is removed a day later by the hourly clean-up of uploads (`removeDocumentsWithoutFile`); the personnel file tab needs the right to view personnel files in the home hotel (`may.personnelFile`); merging a document type moves the personnel documents (`uses` of the list); a removed document's history stays readable (`personnelDocument(…, { evenRemoved })` for the history); a personnel document's file is not in search; the person's own export leaves out access lines about documents not shown to them (decision 9).
- F-40 (seed): a personnel type is matched by its code or by the name of a central value made by hand before; that value becomes a personnel type, and "Abmahnung" is marked disciplinary.
- Tests: probes B8, B9, D2a, D2b, D2c, D3a, D3b, D4, D5; `review-05-fixes-personnel.test.ts`; one row of `rule-second-way.test.ts`.

## Review 05 fixes, part 5 (1 Dec 2026)

- Decision 17 (E-19): the employee list's row carries `hotelCount`, how many hotels the person works in today, also those the reader does not see, through the one approved read across hotels (`assignmentSpan` now also answers `hotelsNow`, a count only). The list shows "in n hotels" when the reader sees fewer.

## Review 06 fixes, part 1: department heads and the exit date (2 Dec 2026)

- F-01 (review 06 decision 2; fixes decision 3): `giveHeadProfiles(tx, ctx, head)` gives the employee and department-head profiles through `assignRoleTx` (with `loadTarget`), so every rule of the rights page applies: the right to manage rights in that hotel, not oneself, the account in the setter's area, sensitive rights held, an identity check for them. A refusal is caught at a savepoint: the head is set, the profile is not given, the answer carries `profilesPending: true`, and the holders of `admin.rights_manage` in the hotel get `hr.department.head-profiles` (link to the person's rights page). The roles keep source `DEPARTMENT_HEAD` with the head row as `source_id`. Nobody makes themselves head (`VALIDATION_ERROR`, `employeeId.self_named`).
- Decision 6: a head withdrawn on or before its first day (an empty period, by hand, by deactivation or by switching the department off) takes the profiles it gave back (`takeHeadProfilesBack`); an ended head leaves them to the rights page. `endHeads` takes the time (`now`) for that.
- F-03: the Departments tab never shows a withdrawn head (the first head with a real period is shown); taking a department out of the central list ends its heads in every hotel (`setDepartmentActive`); a deactivated employee, or one whose exit lies before the head's first day, cannot be made head (`INVALID_STATE`).
- F-02 (decision 3): the exit date's check "beyond the actor's area" counts rights given by hand (GRANT, running or planned) as well as roles; any exit date before today needs `admin.users_manage` in the home hotel ("deactivate now" within the delay); the deactivation revokes the rights given by hand in the hotels left (`revoke_reason` OFFBOARDING), as it ends the roles there. A deny stays.
- Tests: probes H1a to H5, E1 to E3; three rows of `rule-second-way.test.ts`; `employees-record.test.ts` (head set by a director: profiles wait; by the Super Admin: given and taken back); browser flow in `step-3-people.spec.ts`.

## Review 06 fixes, part 2: representation and the same moment (2 Dec 2026)

- F-15 (decision 9): `extendRepresentation` (route `POST /admin/representations/:id/extend`, `{ version, endsAt }`) gives a running or planned representation a later end, with `admin.substitutes_manage` in its hotel. The whole period from the start stays within `representation.maxDays`; both people work in the hotel until the new end. Written to the history. ADM-24 has "Extend" on each running or planned row. Errors: `VALIDATION_ERROR` (`endsAt.before_current`, `endsAt.too_long`, `principalUserId.not_in_hotel`), `SUBSTITUTE_NOT_IN_HOTEL`, `VERSION_CONFLICT`, `INVALID_STATE` (over), `PERMISSION_DENIED`.
- F-17 (W4): starting a representation checks the person stood in for like the substitute: an internal, active account with a role in the hotel for the whole period (`VALIDATION_ERROR`, `principalUserId.not_in_hotel`).
- F-11: "works in this hotel" (`platform/rights/works-in.ts`) counts a role until its end (`valid_to`, or `ended_at` set for a later day) and roles back to back as one stretch; the hourly job asks it for now, naming someone for the whole period.
- F-10 (W2): `close` locks the substitute's account before the representation row, the order of deactivating the substitute (lock table in `AGENT.md`).
- Tests: probes W1 to W4; `review-06-fixes-representation.test.ts` (extend, with a reader who directs another hotel and works in this one; the person stood in for); browser flow in `step-3-people.spec.ts`.

## Review 06 fixes, part 3: personnel file, audit, bank details (2 Dec 2026)

- F-13 (decision 8, with review 05 decision 10): the bank entry that counts on a day is the latest start up to that day among the entries not replaced; an office entry is replaced when the person's own change was entered after it and starts no later, or a newer entry has the same start (`bankRows` in `record.ts`). The record shows a replaced plan (`bank.replaced`, "Replaced: …"); the office is told on the person's own change as before.
- F-19 (X-19): working conditions and salary under the id of another hotel's row answer `NOT_FOUND` (`sameIdAgain`), as bank details do.
- F-18: correcting the entry date moves the first salary row only with `hr.salary_edit` in the home hotel, and the history entry names the moved rows (`termsFrom`, `salaryFrom` with the salary's sensitivity); the exit ends roles and hand-given rights only in the hotels whose assignment still ran on the exit day (or today for "deactivate now"); the job `hr.tick` runs its three parts each by itself (`runHrTick` in `tick.ts`, a failed part is kept as an error). "Reactivate" says what is left to do (account, roles, head). The person's own bank change on a deactivated record was reported as accepted; the test here showed it refused, but only because that leaver lost every right (review 07, F-13 found the case that was accepted; fixed in review 07 fixes, part 1).
- Tests: probes E4, E5; `review-06-fixes-small.test.ts`.

## Review 06 fixes, part 4 (2 Dec 2026)

Migration `review_06_fixes`: working conditions, salaries and bank details are read through an assignment in a hotel of the scope that runs, is planned or is the home one (`app.employee_in_scope`), not one ended long ago (F-18); a personnel document's file linked onto another record before the review 05 round leaves that record (F-16). Tests: `review-06-fixes-small.test.ts`, `migrations-on-data.test.ts`.

## Review 06 fixes, part 5 (2 Dec 2026)

- F-17: taking over a task reads the representation under a share lock, so ending it at the same moment waits and names the task in the return summary, or the take-over sees it ended (`review-06-fixes-representation.test.ts`).
- F-20: "in n hotels" for a page of the list is one query (`hotelsNowOf`, the same approved read across hotels as `assignmentSpan`, a count only).

## Review 07 fixes, part 1: the exit date and leavers (2 Dec 2026)

- F-01 (review 07 decision 3): the exit date's check "beyond the actor's area" is `holdsBeyond(tx, ctx, 'hr.offboarding_manage', accountId)` from `platform/rights/visibility.ts`, the Users page's own rule (roles and granted rights, running or planned, so a planned end counts); beyond it, `assertUserVisible` with `admin.users_manage` as before. No copy left in `employees.service.ts`.
- F-02 (decision 2): `deactivate` counts "deactivate now" from today and the job from the exit day. A hotel whose assignment runs that day is left with everything held there; a hotel whose assignments all ended before it is left too, except roles and rights created after the last of them ended (`created_at` before the end day ends them). Roles and rights with a planned end count (`openAssignment`, `openGrant`), and so does "what remains" before the account is deactivated.
- F-13: `forOwnChange` refuses a deactivated record (`INVALID_STATE`): no own contact or bank change after the person was deactivated, also when the account stays active through a wider role.
- F-15 (exit points): an exit date before the first day of a planned head is refused (`INVALID_STATE`), as a head after the exit is; an exit whose deactivation day is today or earlier (a past date, or today with a delay of 0) needs `admin.users_manage` in the home hotel and is refused for oneself (`INVALID_STATE`).
- Tests: probes P-E1 to P-E4 (`review-07-a.test.ts`; P-E3's role is dated from the start of the assignment, decision 2, with a control for a role given after the person left); `review-07-fixes.test.ts` (the F-15 exit points).

## Review 07 fixes, part 2: department heads (2 Dec 2026)

- F-03 (review 07 decision 4): the profiles belong to "head of a department in this hotel", not to one head. Withdrawing a head (`takeHeadProfilesBack`) takes them back only when no other head of the same person in that hotel runs or is planned; otherwise their `source_id` moves to that head (history entry "tied to the head of another department") and nothing is taken back. `giveHeadProfiles` counts a profile as held only from the new head's first day: one another head gave for a later day is withdrawn and given again from that day, through the same rules (refused: it stays as it was and the admins are asked); one given by hand for a later day is left to the rights page and the admins are asked.
- F-15 (head points): the "access still missing" message opens the person's rights page (the Info Board maps `hr.*` messages to their `href`); a waiting push of it is checked against `admin.rights_manage`, as the fan-out does, not the session right (`canSeeRecord` gets the event and its values); it is not sent once its head was withdrawn (`headId` in its values); the same request sent again answers `profilesPending` as the first did (`headProfilesWaiting`). Did not reproduce: "the message goes out for a failure the admins cannot fix". `giveHeadProfiles` reaches the rights page's rules only for an active internal account that is not the setter, and every refusal left there (the right to manage rights, the area, sensitive rights, the identity check) is one a rights admin can resolve.
- Tests: probe P-H1 (`review-07-a.test.ts`); `review-07-fixes.test.ts` (a first head planned for later; the person told; the link; the waiting push under the rights right; the repeated request; the withdrawn head).

## Review 07 fixes, part 3: representation, pickers and lock orders (2 Dec 2026)

- F-04: the hourly job takes the substitute's account, then the representation row, before it starts or ends one (the order of `close`, "End" and "Extend").
- F-10: `endRepresentation` (also cancelling one not started) compares the version under those locks, so an "Extend" saved meanwhile answers `VERSION_CONFLICT` instead of being undone.
- F-17: the substitute picker (ADM-24) and the apartments picker (ADM-59) count a role that ends on a later day (`openAssignment`), as `worksIn` does on the server.
- F-16, each pair run at the same moment for 6 to 8 rounds (`review-07-fixes.test.ts`): four deadlocked and are fixed: a password sign-in against a password change and a passkey sign-in against removing that passkey (auth: the person is locked before the password or passkey row); two people deactivated with the same substitutes in opposite order (`endRepresentationsWhereGone` closes by substitute, then id); switching a department off against deactivating its head (`lockEmployee` is `FOR NO KEY UPDATE`, and `deactivate` ends the person's heads first, before their roles). Two did not deadlock in any round and are left: the exit against revoking a right given by hand, and a repeated take-over against ending the substitute's role.
- Tests: probes P-W1, P-W2 (`review-07-b.test.ts`); `review-07-fixes.test.ts` (the pickers; the grant cache; the six pairs).

## Review 07 fixes, part 4: bank details (2 Dec 2026; F-20)

`replacedByRow(tx, employeeId, rowId)` (`record.ts`) answers the office entries a new bank row replaced by itself, by the rule of `bankRows`. The person's own change says "replaced" only for what it replaced (a second own change no longer repeats it); an office entry that replaces another office entry with the same start tells whoever entered the first (`hr.employee.bank-replaced`, link to the record). Tests: `review-07-fixes.test.ts`.

## Review 07 fixes, part 5 (2 Dec 2026)

- F-08 (decision 7): `personnelFile` asks `hr.personnel_file_view` in the holding hotel (as `may.personnelFile` does) before it answers; it used to rely on the database scope, so a director of another hotel who also works in this one opened an empty file. Found by `tests/review-07-two-hotels.test.ts`, which asks every read and write of salary, bank details, the personnel file, onboarding, offboarding and representation with a reader of two hotels next to a reader of one.

## Review 08 fixes, part 1: a leaver's shifts (3 Dec 2026)

- F-01 (decision 2): `setExitDate` (from the day after the exit), `deactivate` ("deactivate now" from today, the job after the exit day) and `endAssignment` (that hotel, from its end day) remove the person's draft shifts through `roster/leavers.ts` `releaseShiftsOf`, after the employee lock. Across hotels it switches the transaction to system scope for that one person's shifts, as `assignmentSpan` does for its read (plan decision 3 of the review 08 fix round, the explicit yes of 3 Dec 2026); with a hotel (the assignment's end) in the caller's scope.
- OF-1: the offboarding checks have "shifts" (`futureShiftCount`): the person's shifts after the exit day in every hotel, a number only; it counts as open for the offboarding alert (OF-2).

## Review 08 fixes, part 4 (3 Dec 2026)

- F-07 (decision 6): `deactivateNow` asks the exit date's area check (`holdsBeyond`, then `assertUserVisible` with `admin.users_manage`), and `deactivate` reads and ends the person's assignments, heads, roles, shifts and representations in every hotel (`acrossHotels` in `shared.ts`, the scope switch of `assignmentSpan`, approved for one leaving person's rows).
- F-21: `deactivate` takes the person and the people of their representations (`lockPersonAndSubstitutes`, highest id first; lowest id first since review 09, F-09) after the heads and before any role or right; withdrawing a head that ties its profiles to another head takes the person first; `takeOverTask` takes the representation (shared) before the task.
- F-19 (regression of review 07): when a head is set, a profile counts as held only when it runs at the head's start without an end; one that ended earlier today is given again, one that ends later leaves the profile waiting for the admins.
- F-20: a deactivated record refuses the person's own document upload (`INVALID_STATE`).
- Tests: probes P-DN, P-LX, P-MR, P-HP, P-OU; `review-08-fixes.test.ts` (part 4: the tie move and the take-over with `holdThen`).

## Review 09 fixes (16 Dec 2026)

- Part 0, F-06 (fixes decision 1): the substitute picker (`substituteCandidates`, ADM-24) lists the hotel's own people first (a role in this hotel), then the accounts whose role over several hotels covers it, each by name, 30 in all; a search finds everyone. Group-wide accounts (the Super Admins) work in every hotel by `worksInUnit`, so they stay offered, after the colleagues. Probe P9-SP (`review-09-c.test.ts`).

- Part 4, F-09 (decision 7): the person's lock takes the lowest id first everywhere. `lockPersonAndSubstitutes` sorts lowest first (review 08 had chosen highest first, which met the rights page, the principal then the substitute, in a deadlock: probe P9-LD; P-MR plays the new order). `deactivate` takes the person's head rows first without writing them (`lockHeadRows` in `heads.ts`, the order of switching a department off), then the person and the people of their representations, and only then ends the heads: ending a head writes the account row (its rights version), which took the person's lock before the others (probe P9-HD, whose head now has the higher id). Tests: probes P9-LD, P9-HD (`review-09-c.test.ts`), P-MR (`review-08-e.test.ts`).

## Build step 6, part 1: the clock-in PIN (17 Dec 2026)

- T-4: `deactivate` ("deactivate now" and the job) revokes the person's clock-in PIN (`revokePinOf` from `modules/time/shared.ts`, reason `OFFBOARDED`), after the employee lock, the order of `assignPin`; the history entry of the deactivation names `kioskPin` when one was active. Until then the PIN works on the exit day and for a last clock-out (`whoWorks`; review 09, section 12).
- The PIN itself is the time module's (`modules/time/CLAUDE.md`): `assignPin` writes its history on the employee (field `kioskPin`, never the PIN). The PIN card on ADM-20 (`pinCardOf`) came with slice 1c-2.
- ON-1 (slice 1c-2): the checklist has the item `kiosk-pin` ("Stempel-PIN vergeben", by the hotel, may be marked "does not apply") only where the home hotel's time module is not OFF (`timeClockOn` in `modules/time/shared.ts`); it is done while the person has an active PIN (`hasActivePin`). A missing PIN keeps ON-3's "only the salary is missing" message back, like any other open item.

## Review 10 fixes, part 3 (18 Dec 2026)

- F-04: `deactivate` closes the person's open time-clock sessions in every hotel at the moment of deactivation (`closeSessionsOfLeaver` from `modules/time/leavers.ts`, inside `acrossHotels`, after the shifts); the history entry names `openTimeSessions` when it closed one. The hourly job leaves a due deactivation while a published shift of the person runs, in any hotel (`shiftRunningFor`), and deactivates on its first run after the shift's planned end. Tests: probe P10-DX (`review-10-pin.test.ts`), "fix round part 3" (`review-10-tick.test.ts`). Review 11 F-34 (R-8): it also waits, at any delay (0 included), until the end of the last shift planned on the exit day, in any hotel, even one not begun yet (`shiftRunningFor` with the exit day); F-30: the leaver's hotels are closed in a fixed order (by id), so two deactivations take the hotels' number counters in the same order (probes P11-32, P11-27).
