// Task reminders (slice 2b, rule RM-2, decision D-5; spec §12, OPS-06): one at the due moment (a task
// with a time) or on the due day at `reminder.task.allDayAt` (a task without), and one
// `reminder.task.overdueHours` after that; never more. The series is planned again when the due date or
// the responsible person changes, and cancelled when the task is done, handed in or cancelled.
import type { Tx } from '../../db/scope';
import { berlinDayTime } from '../../platform/dates';
import { cancelReminders, scheduleReminders, type ReminderSource } from '../../platform/notifications/reminders.service';
import { NOTIFICATION_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { dueOf, dueText } from './due';

interface TaskForReminders {
  id: string;
  unitId: string;
  dueAt: Date | null;
  allDay: boolean;
  assigneeUserId: string;
}

/** When the "due" reminder of a task comes: its time, or the configured hour of its day. */
async function dueMoment(tx: Tx, task: TaskForReminders, now: Date): Promise<Date | null> {
  if (!task.dueAt) return null;
  if (!task.allDay) return task.dueAt;
  const { dueOn } = dueOf(task);
  if (!dueOn) return null;
  return berlinDayTime(dueOn, await getSetting(tx, NOTIFICATION_SETTINGS.taskAllDayAt, { at: now }));
}

/** Plans (or plans again) the reminders of an open task. A task without a due date gets none. */
export async function planTaskReminders(tx: Tx, task: TaskForReminders, now: Date): Promise<number> {
  const due = await dueMoment(tx, task, now);
  if (!due || !task.dueAt) {
    await cancelReminders(tx, 'Task', task.id, 'no due date');
    return 0;
  }
  const hours = await getSetting(tx, NOTIFICATION_SETTINGS.taskOverdueHours, { at: now });
  return scheduleReminders(
    tx,
    {
      unitId: task.unitId,
      entityType: 'Task',
      entityId: task.id,
      template: 'task',
      anchorAt: task.dueAt,
      recipientUserId: task.assigneeUserId,
      steps: [
        { purpose: 'due', position: 1, fireAt: due },
        { purpose: 'overdue', position: 2, fireAt: new Date(due.getTime() + hours * 3_600_000) },
      ],
    },
    now,
  );
}

/** The task is done, handed in or cancelled: its reminders will not come. */
export const endTaskReminders = (tx: Tx, taskId: string, reason: string) => cancelReminders(tx, 'Task', taskId, reason);

/** RM-1: is the reminder still relevant when it fires? The task is open, due then, and still that person's. */
export const TASK_REMINDERS: ReminderSource = {
  async check(tx, reminder) {
    const task = await tx.task.findUnique({
      where: { id: reminder.entityId },
      select: { title: true, status: true, dueAt: true, allDay: true, assigneeUserId: true },
    });
    if (!task) return { skip: 'task not found' };
    if (task.status !== 'OPEN' && task.status !== 'IN_PROGRESS') return { skip: 'task no longer open' };
    if (task.assigneeUserId !== reminder.recipientUserId) return { skip: 'task given to someone else' };
    if (task.dueAt?.getTime() !== reminder.anchorAt.getTime()) return { skip: 'due date changed' };
    return {
      event: reminder.purpose === 'overdue' ? 'tasks.task.overdue' : 'tasks.task.due',
      params: { title: task.title, due: dueText(task) },
    };
  },
};
