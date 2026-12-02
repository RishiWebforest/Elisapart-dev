// Employees and departments (build step 3).
export {
  createDepartment,
  endDepartmentHead,
  listDepartments,
  renameDepartment,
  setDepartmentActive,
  setDepartmentHead,
  setUnitDepartment,
} from './departments.service';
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
export {
  changeBank,
  changeOwnBank,
  changeSalary,
  changeTerms,
  myEmployeeRecord,
  noticeOwnChange,
  normalIban,
  revealBank,
  revealMySalary,
  updateOwnContact,
} from './conditions.service';
export type { BankDetails, BankInput, OwnContactInput, TermsInput } from './conditions.service';
export type { BankView, EmployeeConditions, HeadshipView, OwnChangeView, SalaryView, TermsView } from './record';
export { setWorkingTimeModelValues, workingTimeModelValues, workingTimeModelsFor, WORKING_TIME_LIST } from './working-time.service';
export type { WorkingTimeModelOption, WorkingTimeModelView, WorkingTimeValues } from './working-time.service';
export {
  createOwnDocument,
  createPersonnelDocument,
  fileCertificate,
  myDocuments,
  personnelDocument,
  personnelFile,
  updatePersonnelDocument,
  PERSONNEL_PLACE,
} from './personnel.service';
export type {
  CreatedDocument,
  MyDocuments,
  NewPersonnelDocument,
  PersonnelDocumentChange,
  PersonnelDocumentView,
  PersonnelFile,
  PersonnelSource,
  PersonnelType,
  PersonnelVisibility,
} from './personnel.service';
export {
  deactivateNow,
  finishOnboarding,
  reactivateEmployee,
  markOnboardingItem,
  offboardingOf,
  onboardingOf,
  runLifecycleTick,
} from './lifecycle.service';
export type { LifecycleTick, Offboarding, OffboardingCheck, Onboarding, OnboardingItem, OnboardingKey } from './lifecycle.service';
export {
  acknowledgeReturnSummary,
  endFixedSubstitute,
  endRepresentation,
  extendRepresentation,
  EXCLUDED_AREAS,
  myRepresentations,
  myReturnSummary,
  hasPendingReturnSummary,
  readsTaskThroughRepresentation,
  endRepresentationsWhereGone,
  representationOf,
  runRepresentationTick,
  setFixedSubstitute,
  startRepresentation,
  substituteCandidates,
  takeOverTask,
} from './representation.service';
export type {
  FixedSubstituteInput,
  FixedSubstituteView,
  MyRepresentation,
  PersonRef,
  RepresentationInput,
  RepresentationPage,
  RepresentationTick,
  RepresentationView,
  ReturnSummaryView,
} from './representation.service';
export { runHrTick } from './tick';
