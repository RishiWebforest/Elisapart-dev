// Employees and departments (ADM-19, ADM-20; first slice of build step 3).
export { createDepartment, listDepartments, renameDepartment, setDepartmentActive, setUnitDepartment } from './departments.service';
export type { CreateDepartmentInput, DepartmentList, DepartmentRow } from './departments.service';
export {
  addAssignment,
  cancelExit,
  changeAssignment,
  createEmployee,
  EMPLOYEE_SORTS,
  EMPLOYEE_STATUSES,
  endAssignment,
  getEmployee,
  linkAccount,
  listEmployees,
  listLinkableAccounts,
  setExitDate,
  updateEmployee,
} from './employees.service';
export type {
  AddAssignmentInput,
  EmployeeAssignment,
  ChangeAssignmentInput,
  CreateEmployeeInput,
  EmployeeDetail,
  EmployeeList,
  EmployeeMasterData,
  EmployeeQuery,
  EmployeeRow,
  EmployeeStatus,
  LinkableAccount,
} from './employees.service';
export type { HistoryEntry } from './shared';
