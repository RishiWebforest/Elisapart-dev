# Module: hr (employees and departments)

First slice of build step 3, built on 23 Nov 2026 for a demo and out of roadmap order (`../../../../../../docs/plans/demo-employees-tasks.md`). Screens ADM-19 and ADM-20 in a thin form. The full plan for step 3 is still to be written; where it decides differently, a migration follows.

## What it owns

| Table | Belongs to | Notes |
|---|---|---|
| `departments` | The group (no `unit_id`, no row-level security) | Central list: code, name. Only renamed here; deactivating comes with master data (SA-08) |
| `unit_departments` | A hotel | Which departments the hotel has switched on |
| `employees` | The group (no `unit_id`, no row-level security) | Master data. **Never read it without `visibleAssignments`** (see E-1) |
| `employee_units` | A hotel | Effective-dated `[effective_from, effective_to)`: hotel, department, function; one row is the home hotel |

`users.employee_id` links an account to its employee (foreign key since this slice; the database allows it for internal accounts only). The rights engine reads it as `principal.employeeId`.

## Rules

| Rule | Where | Error |
|---|---|---|
| E-1: an employee is visible through an assignment in a hotel where the reader holds `hr.employee_view`; scope "own" = the employee linked to the reader's account. Row-level security hides other hotels' assignments, so a hotel director sees a floater but not the other hotel's row | `loadVisible`, `listEmployees` (both use `scopeFilter` on `employee_units`) | `NOT_FOUND` 404 |
| Master data, exit date and the account link are changed with the right in the **home hotel**. Someone who sees the person only through another hotel may not change them | `forChange` | `RECORD_OUT_OF_SCOPE` 403 |
| E-2: employee number unique in the group | unique index + check | `EMPLOYEE_NUMBER_TAKEN` 409 |
| E-3: one assignment per person and hotel at a time; one home hotel at a time | exclusion constraints `employee_units_no_overlap`, `employee_units_one_home`, and a check in `addAssignment` | `PERIOD_OVERLAP` 409 |
| E-4: the department must be switched on in the hotel | `activeDepartment` (hotel locked first) and the composite foreign key | `DEPARTMENT_NOT_IN_HOTEL` 422 |
| E-5: exit date not before entry; setting it → `EXIT_SCHEDULED`, cancelling → `ACTIVE` | `setExitDate`, `cancelExit` | `VALIDATION_ERROR` 400, `INVALID_STATE` 409 |
| E-6: an account belongs to at most one employee, and only an internal one | `linkAccount`, `users_employee_id_key`, `users_employee_only_internal` | `ACCOUNT_ALREADY_LINKED` 409, `ACCOUNT_NOT_INTERNAL` 422 |
| E-7: a department with current or future employees cannot be switched off for the hotel | `switchInUnit` | `DEPARTMENT_IN_USE` 409 |
| Department code unique | unique index | `DEPARTMENT_CODE_TAKEN` 409 |

Rights used (none added): `hr.employee_view`, `hr.employee_create`, `hr.employee_edit`, `hr.offboarding_manage` (exit date), `hr.unit_transfer` (add a hotel), `admin.master_data_central` (add, rename a department), `admin.master_data_local` (switch per hotel), `admin.users_manage` (link an account).

## Locks

Every change to one employee starts with `lockEmployee` (row lock on `employees`), then reads. Writes that depend on a hotel's departments take `lockUnit` before reading the department, the same lock `setUnitDepartment` takes, so "switch off" and "assign someone" cannot pass each other.

## History

`recordHistory(tx, 'Employee', id)` reads the audit entries of the record (assignments carry the employee as root). Entries are written with the home hotel (or the assignment's hotel) as `unit_id`, so a hotel reads its own entries under row-level security.

## Not built yet (step 3)

Salary, bank details, working conditions, time-clock PIN, personnel file, onboarding, offboarding with the deactivation job (an employee past their exit date stays "exit scheduled"), change of home hotel, department heads (the engine's `headedDepartments` is still empty, so a department head sees only their own record), changes made by the employee, the function as a central list value (free text now), local departments of a hotel.

## Tests

`tests/employees.test.ts` (24). Other test files that need "this account is an employee" use `createEmployeeRecord()` from the factories.
