# Module: hr (employees and departments)

First slice of build step 3, built on 23 Nov 2026 for a demo and out of roadmap order (`../../../../../../docs/plans/demo-employees-tasks.md`). Screens ADM-19 and ADM-20 in a thin form. The full plan for step 3 is still to be written; where it decides differently, a migration follows.

## What it owns

| Table | Belongs to | Notes |
|---|---|---|
| `departments` | The group (no `unit_id`, no row-level security) | Central list: code, name, `active` (in the list or taken out, rule E-11). Listed in master data (SA-08) as a list with a table of its own |
| `unit_departments` | A hotel | Which departments the hotel has switched on |
| `employees` | The group (no `unit_id`, no row-level security) | Master data. **Never read it without `visibleAssignments`** (see E-1 and E-8) |
| `employee_units` | A hotel | Effective-dated `[effective_from, effective_to)`: hotel, department, function (a master value, E-10); one row is the home hotel |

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

Rights used (none added): `hr.employee_view`, `hr.employee_create`, `hr.employee_edit`, `hr.offboarding_manage` (exit date), `hr.unit_transfer` (add a hotel), `admin.master_data_central` (add, rename a department), `admin.master_data_local` (switch per hotel), `admin.users_manage` (link an account).

## The list

`listEmployees` takes `sort` from `EMPLOYEE_SORTS` (`name`, `number`, `status`; `-` in front for descending) and answers a page beyond the last with the last (rules LS-1, LS-2). The department filter finds the people who are in the department today or will be, not those who left it (review 03, F-11). In the search `%` and `_` are plain characters (F-12). A department id that is not one finds nobody; an employee id that is not one is "not found".

## Locks

`setDepartmentActive` locks the hotels that have the department switched on (lowest id first), then the department; `setUnitDepartment` takes the department's lock shared when it switches on, so "out of the list" and "switch on" cannot pass each other.

Every change to one employee starts with `lockEmployee` (row lock on `employees`), then reads. Writes that depend on a hotel's departments take `lockUnit` before reading the department, the same lock `setUnitDepartment` takes, so "switch off" and "assign someone" cannot pass each other.

## History

`recordHistory(tx, 'Employee', id, limit, unitIds)` reads the audit entries of the record (assignments carry the employee as root). Entries are written with the home hotel (or the assignment's hotel) as `unit_id`; the record passes the hotels whose assignments the reader got, so a hotel reads its own entries and nothing of another hotel (E-8).

## The one read across hotels

`assignmentSpan(tx, employeeId)` in `shared.ts` (E-9) counts the person's assignments in all hotels and returns the earliest start. It switches the caller's transaction to system scope for that single query and back, because the home hotel does not see the other hotels' rows and the employee is locked in that transaction. It hands out a count and a date, never a row. Approved with the fix plan for review 03; do not copy the pattern without asking (`AGENT.md` §9).

## Picking

`listLinkableAccounts(ctx, employeeId, { q, cursor, limit })` answers a part of the free internal accounts with `nextCursor` (rule PK-1); it searches name and address.

## Not built yet (step 3)

Salary, bank details, working conditions, time-clock PIN, personnel file, onboarding, offboarding with the deactivation job (an employee past their exit date stays "exit scheduled"), change of home hotel, department heads (the engine's `headedDepartments` is still empty, so a department head sees only their own record), changes made by the employee, local departments of a hotel.

## Tests

`tests/employees.test.ts`, `tests/review-03-employees.test.ts`; the function as a list value and the migration that made it one in `tests/masterdata.test.ts`. A test names a function with `functionValue('Rezeption')` from the factories. Other test files that need "this account is an employee" use `createEmployeeRecord()` from the factories.

## Review 04 and review 03 F-21, small points (fix round of 1 Dec 2026)

- `listDepartments` answers `may.takeOut`: who may take a department out of the central list is who keeps it and sees the employees of every hotel, the rule `setDepartmentActive` applies. The Departments tab offers the button by it.
- The first "switch on" of a department in a hotel writes its history entry under the hotel's own row (it carried the department's id).
- `addAssignment` ("Add hotel") needs the transfer right in the new hotel and the edit right in the home hotel, as the screen asks. An assignment id that belongs to another person answers `NOT_FOUND`; the same request twice at the same moment is one assignment (X-19).
- `changeAssignment` takes the list of functions (shared) after the hotel and answers `VERSION_CONFLICT` when a merge moved the row meanwhile (MD-10).
- Tests: `review-03-employees.test.ts` ("review 04 and review 03 F-21: small points around employees").
