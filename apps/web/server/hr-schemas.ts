// Request schemas of the employee and department routes (ADM-19, ADM-20).
import { z } from 'zod';
import { day, email, personName } from './admin-schemas';

export const employeeNumber = z.string().trim().min(1).max(20);
export const phone = z.string().trim().min(3).max(40);
/** E-10: the function is a value of the list `employee-function`. */
export const functionValueId = z.uuid();
const address = (max: number) => z.string().trim().max(max).nullable().optional();

export const employeeMasterData = {
  employeeNumber,
  firstName: personName,
  lastName: personName,
  email,
  phone,
  addressStreet: address(120),
  addressPostalCode: address(12),
  addressCity: address(80),
  addressCountry: address(2),
  entryDate: day,
};

export const version = z.number().int().min(1);
export const employeeStatus = z.enum(['ONBOARDING', 'ACTIVE', 'EXIT_SCHEDULED', 'DEACTIVATED']);
export const employeeAssignmentParams = z.object({ id: z.uuid(), aid: z.uuid() });
export const newEmployeeAssignmentParams = z.object({ id: z.uuid(), aid: z.uuidv7() });
export const departmentCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9]{1,9}$/, 'two to ten capital letters or digits');
export const departmentName = z.string().trim().min(1).max(60);

/** Step 3, part 1: an employee and a new sub-record under an id from the page (X-19). */
export const newEmployeeSubParams = z.object({ id: z.uuid(), sid: z.uuidv7() });
export const employeeSubParams = z.object({ id: z.uuid(), sid: z.uuid() });
export const reason = z.string().trim().max(500).nullable().optional();
export const bankBody = {
  accountHolder: z.string().trim().min(1).max(120),
  iban: z.string().trim().min(15).max(42),
  bic: z.string().trim().max(11).nullable().optional(),
  bankName: z.string().trim().max(120).nullable().optional(),
};
