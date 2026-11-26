// A task's due moment as people read it (shared by the task screens, messages and reminders).
import { berlinDate, berlinTime } from '../../platform/dates';

/**
 * The day and clock time a task shows. A task without a time is due at the end of its day, so the day
 * it shows is the one before that instant; a task with a time shows that instant.
 */
export function dueOf(task: { dueAt: Date | null; allDay: boolean }): { dueOn: string | null; dueTime: string | null } {
  if (!task.dueAt) return { dueOn: null, dueTime: null };
  if (task.allDay) return { dueOn: berlinDate(new Date(task.dueAt.getTime() - 1)), dueTime: null };
  return { dueOn: berlinDate(task.dueAt), dueTime: berlinTime(task.dueAt) };
}

/** "15.03.2027" or "15.03.2027 09:30": how a due moment reads in a message, the same in every language. */
export function dueText(task: { dueAt: Date | null; allDay: boolean }): string | null {
  const { dueOn, dueTime } = dueOf(task);
  if (!dueOn) return null;
  const day = dueOn.split('-').reverse().join('.');
  return dueTime ? `${day} ${dueTime}` : day;
}
