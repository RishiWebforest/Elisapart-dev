// Changes to the parts of an employee record added in build step 3, part 1 (docs/plans/employees.md):
// working conditions (E-12, E-13), salary (E-14) and bank details (E-15) from a date, and the person's own
// changes on My profile (E-16). Each change locks the employee first (`forChange`), then reads, checks and
// writes; a create under the page's id answers the same request again with the record (X-19).
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, dateOnly, dayOf, isCalendarDay } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { isUuid } from '../../platform/lists';
import { notify } from '../../platform/notifications/notify';
import { authorize } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import { protectFields } from '../../platform/rights/engine/fields';
import { sameIdAgain } from '../../platform/same-id';
import type { AuthContext } from '../../platform/rights/engine/types';
import { detailOf, forChange, loadVisible, type EmployeeDetail } from './employees.service';
import { currentBankRow, replacedByRow } from './record';
import { invalidState, lockEmployee, notFound } from './shared';
import { usableModel } from './working-time.service';

const EDIT = 'hr.employee_edit';
const SALARY_EDIT = 'hr.salary_edit';
const BANK_EDIT = 'hr.bank_edit';
const OWN_EDIT = 'hr.profile_edit_own';

const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');

interface DatedRow {
  id: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
}

/**
 * E-12: where a row from `from` goes among a person's dated rows. The first row starts on the entry date.
 * A row that starts on the same day is corrected in place; otherwise the row that runs on that day ends the
 * day before, and the new row runs until the next row starts. A day before today needs a reason.
 */
function placeDated<T extends DatedRow>(
  rows: readonly T[],
  from: string,
  entryDate: Date,
  today: string,
  reason: string | null,
): { same: T | null; covering: T | null; nextFrom: Date | null } {
  const day = dateOnly(from);
  if (rows.length === 0) {
    if (day.getTime() !== entryDate.getTime())
      throw invalid('effectiveFrom', 'first_from_entry', 'The first entry starts on the entry date.');
    return { same: null, covering: null, nextFrom: null };
  }
  if (day < entryDate) throw invalid('effectiveFrom', 'before_entry', 'The date is before the entry date.');
  if (from < today && !reason) throw invalid('reason', 'required', 'A date in the past needs a reason.');
  const same = rows.find((row) => row.effectiveFrom.getTime() === day.getTime()) ?? null;
  const covering = rows.find((row) => row.effectiveFrom < day && (row.effectiveTo === null || row.effectiveTo > day)) ?? null;
  const next = rows.filter((row) => row.effectiveFrom > day).sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime())[0];
  return { same, covering, nextFrom: next?.effectiveFrom ?? null };
}

const checkFrom = (from: string) => {
  if (!isCalendarDay(from)) throw invalid('effectiveFrom', 'invalid', 'A day');
};
const cleanReason = (reason: string | null | undefined) => {
  const text = reason?.trim() || null;
  if (text && text.length > 500) throw invalid('reason', 'too_long', 'At most 500 characters');
  return text;
};

// ── Working conditions (E-12, E-13) ──────────────────────────────────────────

export interface TermsInput {
  effectiveFrom: string;
  workingTimeModelId: string;
  /** Left out: the model's. */
  weeklyMinutes?: number | null;
  workdaysPerWeek?: number | null;
  /** Left out: the model's default (E-13). */
  annualLeaveDays?: number | null;
  jobTicket: boolean;
  jobBike: boolean;
  /** Required for a day before today (E-12); written to the history. */
  reason?: string | null;
}

/**
 * F-33 (review 05): working conditions, salary and bank details are not changed for a deactivated person,
 * and none starts after the exit date (the exit date is the last day).
 */
function assertChangeable(employee: { lifecycleStatus: string; exitDate: Date | null }, from: string | null): void {
  if (employee.lifecycleStatus === 'DEACTIVATED') throw invalidState('This employee is deactivated.');
  if (from && employee.exitDate && from > dayOf(employee.exitDate)) throw invalid('effectiveFrom', 'after_exit', 'After the exit date.');
}

/** "Change from a date" of the working conditions. The same id again returns the record. */
export async function changeTerms(ctx: AuthContext, employeeId: string, termsId: string, input: TermsInput): Promise<EmployeeDetail> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(termsId)) throw notFound();
  checkFrom(input.effectiveFrom);
  const reason = cleanReason(input.reason);
  return withScope(scopeOf(ctx), async (tx) => {
    const { employee, home } = await forChange(tx, ctx, employeeId, EDIT);
    assertChangeable(employee, input.effectiveFrom);
    // X-19: the same request again (the employee is locked, so a second one at the same moment waits and
    // finds the first); an id of another person's row answers "not found".
    const taken = await tx.employeeTerms.findUnique({ where: { id: termsId }, select: { employeeId: true } });
    if (taken) {
      if (taken.employeeId !== employeeId) throw notFound();
      return detailOf(tx, ctx, await loadVisible(tx, ctx, employeeId));
    }
    const model = await usableModel(tx, home.unitId, input.workingTimeModelId, 'workingTimeModelId');
    const weeklyMinutes = input.weeklyMinutes ?? model.weeklyMinutes;
    const workdaysPerWeek = input.workdaysPerWeek ?? model.workdaysPerWeek;
    const annualLeaveDays = input.annualLeaveDays ?? model.defaultAnnualLeaveDays;
    if (!Number.isInteger(weeklyMinutes) || weeklyMinutes < 60 || weeklyMinutes > 3600)
      throw invalid('weeklyMinutes', 'range', '1 to 60 hours');
    if (!(workdaysPerWeek >= 0.5 && workdaysPerWeek <= 7)) throw invalid('workdaysPerWeek', 'range', '0.5 to 7 days');
    if (!(annualLeaveDays >= 0 && annualLeaveDays <= 60)) throw invalid('annualLeaveDays', 'range', '0 to 60 days');
    // F-33: more decimals than are kept are refused, not rounded without a word (one for days, two for leave).
    if (!keeps(workdaysPerWeek, 1)) throw invalid('workdaysPerWeek', 'decimals', 'At most one decimal place');
    if (!keeps(annualLeaveDays, 2)) throw invalid('annualLeaveDays', 'decimals', 'At most two decimal places');
    const rows = await tx.employeeTerms.findMany({ where: { employeeId }, orderBy: { effectiveFrom: 'asc' } });
    const today = berlinDate(ctx.now);
    const { same, covering, nextFrom } = placeDated(rows, input.effectiveFrom, employee.entryDate, today, reason);
    const before = same ?? covering ?? null;
    const by = ctx.principal.userId;
    const values = {
      workingTimeModelId: input.workingTimeModelId,
      weeklyMinutes,
      workdaysPerWeek,
      annualLeaveDays,
      annualLeaveOverridden: annualLeaveDays !== model.defaultAnnualLeaveDays,
      jobTicket: input.jobTicket,
      jobBike: input.jobBike,
      changeNote: reason,
    };
    if (same) await tx.employeeTerms.update({ where: { id: same.id }, data: { ...values, version: { increment: 1 } } });
    else {
      if (covering)
        await tx.employeeTerms.update({
          where: { id: covering.id },
          data: { effectiveTo: dateOnly(input.effectiveFrom), version: { increment: 1 } },
        });
      await tx.employeeTerms.create({
        data: { id: termsId, employeeId, effectiveFrom: dateOnly(input.effectiveFrom), effectiveTo: nextFrom, ...values, createdById: by },
      });
    }
    const old = before
      ? {
          workingTimeModel: before.workingTimeModelId,
          weeklyMinutes: before.weeklyMinutes,
          workdaysPerWeek: Number(before.workdaysPerWeek),
          annualLeaveDays: Number(before.annualLeaveDays),
          jobTicket: before.jobTicket,
          jobBike: before.jobBike,
        }
      : null;
    const now = {
      workingTimeModel: input.workingTimeModelId,
      weeklyMinutes,
      workdaysPerWeek,
      annualLeaveDays,
      jobTicket: input.jobTicket,
      jobBike: input.jobBike,
    };
    await writeAudit(tx, actorOf(ctx, home.unitId), {
      unitId: home.unitId,
      module: 'hr',
      entityType: 'Employee',
      entityId: employeeId,
      action: 'UPDATE',
      changes: [
        { field: 'termsFrom', old: null, new: input.effectiveFrom },
        ...(Object.keys(now) as (keyof typeof now)[])
          .filter((key) => old === null || old[key] !== now[key])
          .map((key) => ({ field: key, old: old ? old[key] : null, new: now[key] })),
      ],
      reason: reason ?? undefined,
    });
    return detailOf(tx, ctx, await loadVisible(tx, ctx, employeeId));
  }).catch((error: unknown) =>
    // Review 06, F-19 (X-19): the id of a row of another hotel's person, hidden by row-level security, meets
    // its key on insert: "not found", as bank details answer.
    sameIdAgain<EmployeeDetail>(error, async () => null),
  );
}

// ── Salary (E-14) ────────────────────────────────────────────────────────────

/** "Salary from a date" (`hr.salary_edit`). The amount is in cents; the history shows it only to holders of the salary right. */
export async function changeSalary(
  ctx: AuthContext,
  employeeId: string,
  salaryId: string,
  input: { effectiveFrom: string; monthlyGrossCents: number; reason?: string | null },
): Promise<EmployeeDetail> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(salaryId)) throw notFound();
  checkFrom(input.effectiveFrom);
  if (!Number.isSafeInteger(input.monthlyGrossCents) || input.monthlyGrossCents < 0 || input.monthlyGrossCents > 10_000_000_00)
    throw invalid('monthlyGrossCents', 'range', 'An amount in cents');
  const reason = cleanReason(input.reason);
  return withScope(scopeOf(ctx), async (tx) => {
    const { employee, home } = await forChange(tx, ctx, employeeId, SALARY_EDIT);
    assertChangeable(employee, input.effectiveFrom);
    const taken = await tx.employeeSalary.findUnique({ where: { id: salaryId }, select: { employeeId: true } });
    if (taken) {
      if (taken.employeeId !== employeeId) throw notFound();
      return detailOf(tx, ctx, await loadVisible(tx, ctx, employeeId));
    }
    const rows = await tx.employeeSalary.findMany({ where: { employeeId }, orderBy: { effectiveFrom: 'asc' } });
    const { same, covering, nextFrom } = placeDated(rows, input.effectiveFrom, employee.entryDate, berlinDate(ctx.now), reason);
    const before = same ?? covering;
    if (same)
      await tx.employeeSalary.update({ where: { id: same.id }, data: { monthlyGrossCents: input.monthlyGrossCents, changeNote: reason } });
    else {
      if (covering) await tx.employeeSalary.update({ where: { id: covering.id }, data: { effectiveTo: dateOnly(input.effectiveFrom) } });
      await tx.employeeSalary.create({
        data: {
          id: salaryId,
          employeeId,
          effectiveFrom: dateOnly(input.effectiveFrom),
          effectiveTo: nextFrom,
          monthlyGrossCents: input.monthlyGrossCents,
          changeNote: reason,
          createdById: ctx.principal.userId,
        },
      });
    }
    await writeAudit(tx, actorOf(ctx, home.unitId), {
      unitId: home.unitId,
      module: 'hr',
      entityType: 'Employee',
      entityId: employeeId,
      action: 'UPDATE',
      changes: [
        { field: 'salaryFrom', old: null, new: input.effectiveFrom },
        {
          field: 'salary',
          old: before ? Number(before.monthlyGrossCents) : null,
          new: input.monthlyGrossCents,
          sensitivity: 'hr.employee.salary',
        },
      ],
      reason: reason ?? undefined,
    });
    return detailOf(tx, ctx, await loadVisible(tx, ctx, employeeId));
  }).catch((error: unknown) =>
    // Review 06, F-19 (X-19): the id of a row of another hotel's person, hidden by row-level security, meets
    // its key on insert: "not found", as bank details answer.
    sameIdAgain<EmployeeDetail>(error, async () => null),
  );
}

// ── Bank details (E-15) ──────────────────────────────────────────────────────

export interface BankInput {
  effectiveFrom?: string | null;
  accountHolder: string;
  iban: string;
  bic?: string | null;
  bankName?: string | null;
}

/** ISO 13616: the IBAN's own check digits (mod 97 = 1), spaces left out, upper case. */
/** A number has no more decimal places than the column keeps. */
const keeps = (value: number, places: number) => Math.abs(Math.round(value * 10 ** places) - value * 10 ** places) < 1e-6;

/**
 * F-33: the length of an IBAN per country (the IBAN register of SWIFT), for the countries of the SEPA area
 * and their neighbours. A country not in the list is refused.
 */
const IBAN_LENGTHS: Readonly<Record<string, number>> = {
  AD: 24,
  AT: 20,
  BE: 16,
  BG: 22,
  CH: 21,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  EE: 20,
  ES: 24,
  FI: 18,
  FO: 18,
  FR: 27,
  GB: 22,
  GI: 23,
  GL: 18,
  GR: 27,
  HR: 21,
  HU: 28,
  IE: 22,
  IS: 26,
  IT: 27,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  MC: 27,
  MT: 31,
  NL: 18,
  NO: 15,
  PL: 28,
  PT: 25,
  RO: 24,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  VA: 22,
  AL: 28,
  BA: 20,
  ME: 22,
  MK: 19,
  RS: 22,
  TR: 26,
  UA: 29,
  XK: 20,
  MD: 24,
  BY: 28,
};

export function normalIban(value: string): string | null {
  const iban = value.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban)) return null;
  if (IBAN_LENGTHS[iban.slice(0, 2)] !== iban.length) return null;
  const moved = `${iban.slice(4)}${iban.slice(0, 4)}`.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  let rest = 0;
  for (const digit of moved) rest = (rest * 10 + Number(digit)) % 97;
  return rest === 1 ? iban : null;
}

function bankValues(input: BankInput) {
  const iban = normalIban(input.iban);
  if (!iban) throw invalid('iban', 'invalid', 'Not a valid IBAN');
  const accountHolder = input.accountHolder.trim();
  if (!accountHolder || accountHolder.length > 120) throw invalid('accountHolder', 'required', 'The account holder');
  const bic = input.bic?.replace(/\s+/g, '').toUpperCase() || null;
  if (bic && !/^[A-Z0-9]{8}([A-Z0-9]{3})?$/.test(bic)) throw invalid('bic', 'invalid', 'Not a valid BIC');
  const bankName = input.bankName?.trim() || null;
  if (bankName && bankName.length > 120) throw invalid('bankName', 'too_long', 'At most 120 characters');
  return { iban, accountHolder, bic, bankName };
}

async function writeBank(
  tx: Tx,
  ctx: AuthContext,
  employeeId: string,
  bankId: string,
  homeUnitId: string,
  input: BankInput,
  source: 'EMPLOYEE' | 'ADMIN',
): Promise<{ last4Before: string | null; last4: string }> {
  const values = bankValues(input);
  const today = berlinDate(ctx.now);
  const from = input.effectiveFrom ?? today;
  checkFrom(from);
  if (source === 'EMPLOYEE' && from !== today) throw invalid('effectiveFrom', 'today', 'Your own change counts from today.');
  if (from < today) throw invalid('effectiveFrom', 'past', 'Today or later.');
  const before = await currentBankRow(tx, employeeId, today);
  await tx.employeeBankAccount.create({
    data: { id: bankId, employeeId, effectiveFrom: dateOnly(from), ...values, source, createdById: ctx.principal.userId },
  });
  await writeAudit(tx, actorOf(ctx, homeUnitId), {
    unitId: homeUnitId,
    module: 'hr',
    entityType: 'Employee',
    entityId: employeeId,
    action: 'UPDATE',
    changes: [
      { field: 'bankFrom', old: null, new: from },
      {
        field: 'bankAccount',
        old: before ? { last4: before.iban.slice(-4) } : null,
        new: { last4: values.iban.slice(-4) },
        sensitivity: 'hr.employee.bank',
      },
    ],
  });
  return { last4Before: before?.iban.slice(-4) ?? null, last4: values.iban.slice(-4) };
}

/**
 * Bank details from a date, by who holds `hr.bank_edit` (the Super Admin by default). The rows carry
 * row-level security (review 05, F-01): an id of a row the caller cannot see fails at the insert and
 * answers "not found" (X-19). The employee lock serialises the caller's own repeats, so a refused
 * insert is never the caller's own row.
 */
export async function changeBank(ctx: AuthContext, employeeId: string, bankId: string, input: BankInput): Promise<EmployeeDetail> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(bankId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const { employee, home } = await forChange(tx, ctx, employeeId, BANK_EDIT);
    assertChangeable(employee, input.effectiveFrom ?? berlinDate(ctx.now));
    const taken = await tx.employeeBankAccount.findUnique({ where: { id: bankId }, select: { employeeId: true } });
    if (taken && taken.employeeId !== employeeId) throw notFound();
    if (!taken) {
      await writeBank(tx, ctx, employeeId, bankId, home.unitId, input, 'ADMIN');
      // Review 07, F-20 (review 06 decision 8): whoever entered an office entry this one replaced is told.
      for (const row of await replacedByRow(tx, employeeId, bankId)) {
        if (!row.createdById || row.createdById === ctx.principal.userId) continue;
        await notify(tx, {
          event: 'hr.employee.bank-replaced',
          recordType: 'Employee',
          recordId: employeeId,
          unitId: home.unitId,
          recipients: { users: [row.createdById] },
          actorUserId: ctx.principal.userId,
          params: { name: `${employee.firstName} ${employee.lastName}`, day: dayOf(row.effectiveFrom).split('-').reverse().join('.') },
          dedupeKey: `hr.employee.bank-replaced:${row.id}`,
        });
      }
    }
    return detailOf(tx, ctx, await loadVisible(tx, ctx, employeeId));
  }).catch((error: unknown) => sameIdAgain<EmployeeDetail>(error, async () => null));
}

export interface BankDetails {
  accountHolder: string;
  iban: string;
  bic: string | null;
  bankName: string | null;
  effectiveFrom: string;
}

/** "Show" the full bank details (`hr.bank_view`, or the person themselves); every reveal is logged. */
export async function revealBank(ctx: AuthContext, employeeId: string): Promise<BankDetails | null> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, 'hr.employee_view', { unitId: 'ANY', access: 'read' });
    const employee = await loadVisible(tx, ctx, employeeId);
    const home = employee.assignments.find((row) => row.isHome) ?? null;
    const row = await currentBankRow(tx, employeeId, berlinDate(ctx.now));
    if (!row) return null;
    const details = { accountHolder: row.accountHolder, iban: row.iban, bic: row.bic, bankName: row.bankName };
    const subject = { unitId: home?.unitId ?? null, subjectEmployeeId: employeeId, entityType: 'Employee' as const, entityId: employeeId };
    const { rows } = await protectFields(
      tx,
      ctx,
      [details],
      [{ fieldKey: 'hr.employee.bank', paths: ['accountHolder', 'iban', 'bic'], subject: () => subject }],
    );
    const shown = rows[0];
    if (!shown?.iban) throw new AppError('PERMISSION_DENIED', 403, 'Bank details need the right to see them.');
    return { ...details, effectiveFrom: dayOf(row.effectiveFrom) };
  });
}

/** OQ-35: the person's own salary, shown after a tap on My profile; logged. */
export async function revealMySalary(ctx: AuthContext): Promise<{
  current: { effectiveFrom: string; monthlyGrossCents: number } | null;
  /** F-33: a salary that starts later, for "from DD.MM.YYYY" when none runs yet. */
  next: { effectiveFrom: string; monthlyGrossCents: number } | null;
}> {
  const employeeId = ctx.principal.employeeId;
  if (!employeeId) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const employee = await loadVisible(tx, ctx, employeeId);
    const detail = await detailOf(tx, ctx, employee, { view: true });
    return { current: detail.salary.current, next: detail.salary.next };
  });
}

// ── The person's own changes (E-16) ──────────────────────────────────────────

export interface OwnContactInput {
  version: number;
  phone: string;
  addressStreet?: string | null;
  addressPostalCode?: string | null;
  addressCity?: string | null;
  addressCountry?: string | null;
}

/** My profile: the person's own record, with the salary held back until "Show" (OQ-35). */
export async function myEmployeeRecord(ctx: AuthContext): Promise<EmployeeDetail | null> {
  const employeeId = ctx.principal.employeeId;
  if (!employeeId) return null;
  return withScope(scopeOf(ctx), async (tx) => {
    const employee = await loadVisible(tx, ctx, employeeId).catch((error: unknown) => {
      if (error instanceof AppError && error.code === 'NOT_FOUND') return null;
      throw error;
    });
    if (!employee) return null;
    const detail = await detailOf(tx, ctx, employee, { revealSalary: false });
    // F-33: the office's notes on a change stay with the office.
    return { ...detail, terms: detail.terms.map((row) => ({ ...row, changeNote: null })) };
  });
}

/** The start of an own change: the person's own record, locked, and the right to edit it. */
async function forOwnChange(tx: Tx, ctx: AuthContext) {
  const employeeId = ctx.principal.employeeId;
  if (!employeeId) throw notFound();
  await lockEmployee(tx, employeeId);
  const employee = await loadVisible(tx, ctx, employeeId);
  // Review 07, F-13: a deactivated record takes no own change, also when the account stays active through a
  // role elsewhere (the record belongs to the hotel the person left).
  if (employee.lifecycleStatus === 'DEACTIVATED') throw invalidState('This record is no longer active.');
  const home = employee.assignments.find((row) => row.isHome && (row.effectiveTo === null || dayOf(row.effectiveTo) > berlinDate(ctx.now)));
  if (!home) throw notFound();
  await authorize(tx, ctx, OWN_EDIT, {
    unitId: home.unitId,
    access: 'write',
    record: { subjectEmployeeId: employeeId, ownerEmployeeIds: [employeeId] },
  });
  return { employee, home };
}

async function tellOwnChange(
  tx: Tx,
  ctx: AuthContext,
  employeeId: string,
  unitId: string,
  changeId: string,
  fields: string[],
  bank: 'yes' | 'replaced' | 'no',
) {
  const params = { name: ctx.principal.displayName, fields: fields.join(', '), bank };
  await notify(tx, {
    event: 'hr.employee.own-change',
    recordType: 'Employee',
    recordId: employeeId,
    unitId,
    recipients: { holders: { right: EDIT, unitId } },
    actorUserId: ctx.principal.userId,
    params,
    dedupeKey: `hr.employee.own-change:${changeId}`,
  });
  // E-16: a bank change also goes to who keeps bank details for payroll (the Super Admin by default).
  if (bank !== 'no') {
    await notify(tx, {
      event: 'hr.employee.own-change',
      recordType: 'Employee',
      recordId: employeeId,
      unitId,
      recipients: { holders: { right: 'hr.bank_view', unitId } },
      actorUserId: ctx.principal.userId,
      params,
      dedupeKey: `hr.employee.own-change:${changeId}:bank`,
    });
  }
}

/** E-16: the person changes their own phone and address. Applied at once; listed and told to the home hotel. */
export async function updateOwnContact(ctx: AuthContext, input: OwnContactInput): Promise<EmployeeDetail> {
  if (ctx.viewAs) throw readOnly();
  const phone = input.phone.trim();
  if (!phone || phone.length > 40) throw invalid('phone', 'required', 'A telephone number');
  const address = {
    addressStreet: input.addressStreet?.trim() || null,
    addressPostalCode: input.addressPostalCode?.trim() || null,
    addressCity: input.addressCity?.trim() || null,
    addressCountry: input.addressCountry?.trim() || null,
  };
  for (const [field, value] of Object.entries(address))
    if (value && value.length > 120) throw invalid(field, 'too_long', 'At most 120 characters');
  return withScope(scopeOf(ctx), async (tx) => {
    const { employee, home } = await forOwnChange(tx, ctx);
    if (employee.version !== input.version) throw new AppError('VERSION_CONFLICT', 409, 'Your data was changed meanwhile. Please reload.');
    const oldAddress = {
      addressStreet: employee.addressStreet,
      addressPostalCode: employee.addressPostalCode,
      addressCity: employee.addressCity,
      addressCountry: employee.addressCountry,
    };
    const phoneChanged = phone !== employee.phone;
    const addressChanged = JSON.stringify(oldAddress) !== JSON.stringify(address);
    if (!phoneChanged && !addressChanged) return detailOf(tx, ctx, employee, { revealSalary: false });
    await tx.employee.update({
      where: { id: employee.id },
      data: { phone, ...address, version: { increment: 1 }, updatedById: ctx.principal.userId },
    });
    const changeId = newId();
    const rows = [
      ...(phoneChanged ? [{ field: 'PHONE' as const, oldValue: { phone: employee.phone }, newValue: { phone } }] : []),
      ...(addressChanged ? [{ field: 'ADDRESS' as const, oldValue: oldAddress, newValue: address }] : []),
    ];
    for (const [index, row] of rows.entries())
      await tx.employeeOwnChange.create({
        data: { id: index === 0 ? changeId : newId(), unitId: home.unitId, employeeId: employee.id, ...row },
      });
    await writeAudit(tx, actorOf(ctx, home.unitId), {
      unitId: home.unitId,
      module: 'hr',
      entityType: 'Employee',
      entityId: employee.id,
      action: 'UPDATE',
      changes: [
        ...(phoneChanged ? [{ field: 'phone', old: employee.phone, new: phone }] : []),
        ...(Object.keys(address) as (keyof typeof address)[])
          .filter((key) => oldAddress[key] !== address[key])
          .map((key) => ({ field: key, old: oldAddress[key], new: address[key] })),
        { field: 'changedByEmployee', old: null, new: true },
      ],
    });
    await tellOwnChange(
      tx,
      ctx,
      employee.id,
      home.unitId,
      changeId,
      rows.map((row) => row.field.toLowerCase()),
      'no',
    );
    return detailOf(tx, ctx, await loadVisible(tx, ctx, employee.id), { revealSalary: false });
  });
}

/** E-16: the person changes their own bank details (from today). Marked for payroll; told to the hotel and the Super Admin. */
export async function changeOwnBank(ctx: AuthContext, bankId: string, input: BankInput): Promise<EmployeeDetail> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(bankId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const { employee, home } = await forOwnChange(tx, ctx);
    const existing = await tx.employeeBankAccount.findUnique({ where: { id: bankId }, select: { employeeId: true } });
    if (existing) {
      if (existing.employeeId !== employee.id) throw notFound();
      return detailOf(tx, ctx, employee, { revealSalary: false });
    }
    const { last4Before, last4 } = await writeBank(
      tx,
      ctx,
      employee.id,
      bankId,
      home.unitId,
      { ...input, effectiveFrom: null },
      'EMPLOYEE',
    );
    const changeId = newId();
    await tx.employeeOwnChange.create({
      data: {
        id: changeId,
        unitId: home.unitId,
        employeeId: employee.id,
        field: 'BANK',
        oldValue: last4Before ? { last4: last4Before } : {},
        newValue: { last4 },
        bankAccountId: bankId,
        payrollRelevant: true,
      },
    });
    // Decision 10 (F-14): the newest entry wins; an office entry planned for later is replaced, and the office is
    // told. Review 07, F-20: only what this change replaced counts, not entries replaced by an earlier one.
    const today = new Date(`${berlinDate(ctx.now)}T00:00:00Z`);
    const replaced = (await replacedByRow(tx, employee.id, bankId)).filter((row) => row.effectiveFrom > today).length;
    await tellOwnChange(tx, ctx, employee.id, home.unitId, changeId, ['bank'], replaced > 0 ? 'replaced' : 'yes');
    return detailOf(tx, ctx, await loadVisible(tx, ctx, employee.id), { revealSalary: false });
  }).catch((error: unknown) => sameIdAgain<EmployeeDetail>(error, async () => null));
}

/** "Seen": who edits the person marks the person's own change as noticed. */
export async function noticeOwnChange(ctx: AuthContext, employeeId: string, changeId: string): Promise<EmployeeDetail> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(changeId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const { home } = await forChange(tx, ctx, employeeId, EDIT);
    const row = await tx.employeeOwnChange.findUnique({ where: { id: changeId }, select: { employeeId: true, noticedAt: true } });
    if (!row || row.employeeId !== employeeId) throw notFound();
    if (!row.noticedAt) {
      await tx.employeeOwnChange.update({ where: { id: changeId }, data: { noticedAt: ctx.now, noticedById: ctx.principal.userId } });
      await writeAudit(tx, actorOf(ctx, home.unitId), {
        unitId: home.unitId,
        module: 'hr',
        entityType: 'Employee',
        entityId: employeeId,
        action: 'UPDATE',
        changes: [{ field: 'ownChangeNoticed', old: null, new: changeId }],
      });
    }
    return detailOf(tx, ctx, await loadVisible(tx, ctx, employeeId));
  });
}
