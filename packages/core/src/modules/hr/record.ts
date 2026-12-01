// The parts of an employee record added in build step 3, part 1, as the record page and My profile read
// them: working conditions by date (E-12), salary (E-14) and bank details (E-15) by the field rules, what
// the person changed themselves and nobody has noticed yet (E-16), the departments the person heads (E-17).
// Read inside the caller's transaction, after the caller has made sure the reader may see the person.
import type { Tx } from '../../db/scope';
import { berlinDate, dayOf } from '../../platform/dates';
import { canReveal, protectFields, protectedField } from '../../platform/rights/engine/fields';
import type { AuthContext } from '../../platform/rights/engine/types';

export type Period = 'CURRENT' | 'FUTURE' | 'ENDED';

export interface TermsView {
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  period: Period;
  workingTimeModelId: string;
  workingTimeModel: string;
  workingTimeModelEn: string | null;
  weeklyMinutes: number;
  workdaysPerWeek: number;
  annualLeaveDays: number;
  /** The leave was set for this person and differs from the model's default (E-13). */
  annualLeaveOverridden: boolean;
  jobTicket: boolean;
  jobBike: boolean;
  changeNote: string | null;
}

export interface SalaryView {
  /** The salary that counts today and the next planned one; null when hidden or not entered. */
  current: { effectiveFrom: string; monthlyGrossCents: number } | null;
  next: { effectiveFrom: string; monthlyGrossCents: number } | null;
  /** The replacement text when the reader may not see the salary (AUTH-13). */
  hiddenText: string | null;
  /** A salary is entered (a reader without the right sees "entered", not the amount; OQ-64). */
  entered: boolean;
}

export interface BankView {
  /** The last four characters of the IBAN: for everyone who sees the record (step 3 decision 7). */
  last4: string;
  /** With the bank right, or the person themselves; revealed through the field rules and logged (F-14). */
  holder: string | null;
  effectiveFrom: string;
  source: 'EMPLOYEE' | 'ADMIN' | 'IMPORT';
  /** F-14: a change planned for a later day (the last four characters and the day). */
  planned: { last4: string; effectiveFrom: string } | null;
}

export interface OwnChangeView {
  id: string;
  field: 'PHONE' | 'ADDRESS' | 'BANK';
  at: string;
  /** For a bank change: marked for payroll's next month. */
  payrollRelevant: boolean;
  newValue: Record<string, unknown>;
}

export interface HeadshipView {
  id: string;
  unitId: string;
  unitShortName: string;
  unitDepartmentId: string;
  departmentName: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  version: number;
}

export interface EmployeeConditions {
  terms: TermsView[];
  salary: SalaryView;
  bank: BankView | null;
  ownChanges: OwnChangeView[];
  headships: HeadshipView[];
}

const english = (labels: unknown): string | null => {
  const value = (labels as { en?: unknown } | null)?.en;
  return typeof value === 'string' && value.trim() ? value : null;
};

export function periodOf(from: Date, to: Date | null, today: string): Period {
  if (dayOf(from) > today) return 'FUTURE';
  if (to && dayOf(to) <= today) return 'ENDED';
  return 'CURRENT';
}

/** The working conditions of a person, oldest first. */
export async function termsOf(tx: Tx, employeeId: string, today: string): Promise<TermsView[]> {
  const rows = await tx.employeeTerms.findMany({
    where: { employeeId },
    orderBy: [{ effectiveFrom: 'asc' }, { id: 'asc' }],
    include: { workingTimeModel: { select: { label: true, labels: true } } },
  });
  return rows.map((row) => ({
    id: row.id,
    effectiveFrom: dayOf(row.effectiveFrom),
    effectiveTo: row.effectiveTo ? dayOf(row.effectiveTo) : null,
    period: periodOf(row.effectiveFrom, row.effectiveTo, today),
    workingTimeModelId: row.workingTimeModelId,
    workingTimeModel: row.workingTimeModel.label,
    workingTimeModelEn: english(row.workingTimeModel.labels),
    weeklyMinutes: row.weeklyMinutes,
    workdaysPerWeek: Number(row.workdaysPerWeek),
    annualLeaveDays: Number(row.annualLeaveDays),
    annualLeaveOverridden: row.annualLeaveOverridden,
    jobTicket: row.jobTicket,
    jobBike: row.jobBike,
    changeNote: row.changeNote,
  }));
}

/**
 * The bank details that count on a day. Decision 10 (review 05, F-14): the newest entry wins. Of the rows
 * that have started by that day, the one entered last counts; an entry planned for later that a newer
 * entry (the person's own change, say) came after never counts.
 */
export async function currentBankRow(tx: Tx, employeeId: string, today: string) {
  return tx.employeeBankAccount.findFirst({
    where: { employeeId, effectiveFrom: { lte: new Date(`${today}T00:00:00Z`) } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
}

/** F-14: the next bank change that will count: planned for a later day, entered after the one that counts now. */
async function plannedBankRow(tx: Tx, employeeId: string, today: string, after: Date | null) {
  const rows = await tx.employeeBankAccount.findMany({
    where: { employeeId, effectiveFrom: { gt: new Date(`${today}T00:00:00Z`) }, ...(after ? { createdAt: { gt: after } } : {}) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 1,
  });
  return rows[0] ?? null;
}

/**
 * The record's parts of part 1. `homeUnitId` is the hotel the field rules are asked in (the person's home
 * hotel); `mayNotice`: the reader may edit the record and so sees the changes the person made.
 */
export async function conditionsOf(
  tx: Tx,
  ctx: AuthContext,
  employeeId: string,
  homeUnitId: string | null,
  options: { mayNotice: boolean; shownUnitIds: readonly string[]; revealSalary?: boolean },
): Promise<EmployeeConditions> {
  const today = berlinDate(ctx.now);
  const subject = { unitId: homeUnitId, subjectEmployeeId: employeeId, entityType: 'Employee' as const, entityId: employeeId };
  const terms = await termsOf(tx, employeeId, today);

  const salaries = await tx.employeeSalary.findMany({ where: { employeeId }, orderBy: [{ effectiveFrom: 'asc' }, { id: 'asc' }] });
  const currentSalary = salaries.find((row) => periodOf(row.effectiveFrom, row.effectiveTo, today) === 'CURRENT') ?? null;
  const nextSalary = salaries.find((row) => periodOf(row.effectiveFrom, row.effectiveTo, today) === 'FUTURE') ?? null;
  const shownSalaries = [currentSalary, nextSalary].filter((row) => row !== null);
  const salary: SalaryView = { current: null, next: null, hiddenText: null, entered: salaries.length > 0 };
  if (options.revealSalary === false) {
    // My profile: the person's own salary is shown after a tap, logged then (OQ-35, `revealMySalary`).
  } else if (shownSalaries.length > 0) {
    // One reveal of the protected field per view (logged, HR-23); hidden: the replacement text.
    const { rows, hiddenFields } = await protectFields(
      tx,
      ctx,
      [{ monthlyGrossCents: shownSalaries.map((row) => Number(row.monthlyGrossCents)).join(',') }],
      [{ fieldKey: 'hr.employee.salary', paths: ['monthlyGrossCents'], subject: () => subject }],
    );
    if (rows[0]?.monthlyGrossCents !== undefined) {
      if (currentSalary)
        salary.current = { effectiveFrom: dayOf(currentSalary.effectiveFrom), monthlyGrossCents: Number(currentSalary.monthlyGrossCents) };
      if (nextSalary)
        salary.next = { effectiveFrom: dayOf(nextSalary.effectiveFrom), monthlyGrossCents: Number(nextSalary.monthlyGrossCents) };
    } else salary.hiddenText = hiddenFields[0]?.text ?? null;
  } else if (!canReveal(ctx, protectedField('hr.employee.salary'), subject)) {
    salary.hiddenText =
      (
        await protectFields(
          tx,
          ctx,
          [{ monthlyGrossCents: 'x' }],
          [{ fieldKey: 'hr.employee.salary', paths: ['monthlyGrossCents'], subject: () => subject }],
        )
      ).hiddenFields[0]?.text ?? null;
  }

  const bankRow = await currentBankRow(tx, employeeId, today);
  const planned = await plannedBankRow(tx, employeeId, today, bankRow?.createdAt ?? null);
  // F-14: the holder is revealed like the IBAN, through the field rules, and the reveal is logged.
  const holder = bankRow
    ? ((
        await protectFields(
          tx,
          ctx,
          [{ accountHolder: bankRow.accountHolder }],
          [{ fieldKey: 'hr.employee.bank', paths: ['accountHolder'], subject: () => subject }],
        )
      ).rows[0]?.accountHolder ?? null)
    : null;
  const bank: BankView | null =
    bankRow || planned
      ? {
          last4: bankRow?.iban.slice(-4) ?? '',
          holder: holder ?? null,
          effectiveFrom: bankRow ? dayOf(bankRow.effectiveFrom) : '',
          source: bankRow?.source ?? 'ADMIN',
          planned: planned ? { last4: planned.iban.slice(-4), effectiveFrom: dayOf(planned.effectiveFrom) } : null,
        }
      : null;

  const ownChanges = options.mayNotice
    ? (
        await tx.employeeOwnChange.findMany({
          where: { employeeId, noticedAt: null },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 20,
        })
      ).map((row) => ({
        id: row.id,
        field: row.field,
        at: row.createdAt.toISOString(),
        payrollRelevant: row.payrollRelevant,
        newValue: row.newValue as Record<string, unknown>,
      }))
    : [];

  const headships = (
    await tx.departmentHead.findMany({
      where: {
        employeeId,
        unitId: { in: [...options.shownUnitIds] },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: new Date(`${today}T00:00:00Z`) } }],
      },
      orderBy: [{ effectiveFrom: 'asc' }, { id: 'asc' }],
      include: { unit: { select: { shortName: true } }, unitDepartment: { select: { department: { select: { name: true } } } } },
    })
  ).map((row) => ({
    id: row.id,
    unitId: row.unitId,
    unitShortName: row.unit.shortName,
    unitDepartmentId: row.unitDepartmentId,
    departmentName: row.unitDepartment.department.name,
    effectiveFrom: dayOf(row.effectiveFrom),
    effectiveTo: row.effectiveTo ? dayOf(row.effectiveTo) : null,
    version: row.version,
  }));

  return { terms, salary, bank, ownChanges, headships };
}
