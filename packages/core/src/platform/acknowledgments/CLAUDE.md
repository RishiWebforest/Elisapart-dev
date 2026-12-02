# platform/acknowledgments: read and understood (slice 2d part 3, from 27 Nov 2026)

Plan: `../../../../../../docs/plans/shared-services-2d.md` (rules AK-1 to AK-7; decisions D-8, D-9). Screens: COM-31 (the dialog), "Open actions" on Home, the section "Read and understood" in the file viewer (COM-17). Flow: `docs/flows/14-comments-history-acknowledgments.md`.

## What it is

One row asks one person to confirm one version of a record. In this slice the record is a file (`entity_type = 'File'`, `entity_version` its version number): `askToConfirm` (who may change the file's facts asks people who may open it; optional deadline in the future and a note; asking someone already asked does nothing), `askable` (up to eight people to ask), `fileAcknowledgments` (who was asked and who confirmed; the person their own), `myOpenActions` (Home; overdue first), `acknowledgmentFor` (the dialog; the person's own only), `confirmAcknowledgment` (only the person; twice confirms once; after the deadline it is marked late, worked out from `due_at`), `cancelAcknowledgment` (who asked or who may change the file; open requests only). Hooks the file service calls: `askAgainForVersion` (a new version asks the same people again and cancels what was open for the old one) and `cancelForFile` (a file on no record any more).

Later steps add their record types (personnel documents, notices, shift changes, payroll documents, the return summary) with their own way to ask; the table, the trigger, the dialog and Home stay.

## Tables and their protection

`acknowledgments`: a hotel table (row-level security on `unit_id`, forced); the app deletes nothing. Trigger `app.acknowledgments_guard` (`prisma/sql/acknowledgments.sql`): a row starts open; only the person (`app.user_id`) moves it to confirmed (`ACKNOWLEDGMENT_NOT_PERSON`); a confirmed row never changes; who, what, which version and who asked never change (`ACKNOWLEDGMENT_LOCKED`). Unique per record, version and person while not cancelled (`acknowledgments_once`).

## Reminders and messages

Asked: `acknowledgments.requested` (group "Read and understood", cannot be switched off; on a locked phone only "A document waits for your confirmation"). With a deadline: reminders by the standard template before it (`reminder.standard.offsetsDays` at `reminder.standard.at`, never after the deadline) to the person (`acknowledgments.due`), and at the deadline one to who asked per person not confirmed (`acknowledgments.missed`, its own reminder row with who asked as the recipient). The reminder source is `ACKNOWLEDGMENT_REMINDERS` (`notifications/reminders.service.ts` `sourceFor`); a confirmed or cancelled request skips. The messages open Home with `?confirm=<id>`, which opens the dialog.

## Rules

| Rule | Where | Error |
|---|---|---|
| AK-1: who may change the file asks; each person may open it; deadline in the future; 1 to 20 people | `askToConfirm` | `PERMISSION_DENIED` 403, `VALIDATION_ERROR` 400 (`cannot_open` with the names, `past`) |
| AK-3: only the person confirms; twice confirms once; also after the deadline; not in a view as another person | `confirmAcknowledgment`, trigger | `NOT_FOUND` 404, `INVALID_STATE` 409 (cancelled), `VIEW_AS_READ_ONLY` 403 |
| AK-4: reminders before, a message to who asked at the deadline | `planReminders`, `ACKNOWLEDGMENT_REMINDERS` | – |
| AK-5: a new version asks again | `askAgainForVersion` (from `uploadContent`) | – |
| AK-6: taken back; the file on no record | `cancelAcknowledgment`, `cancelForFile` | `PERMISSION_DENIED` 403, `INVALID_STATE` 409 |
| AK-7: who may ask sees everyone; others their own | `fileAcknowledgments` | `NOT_FOUND` 404 |

## Lock order

The file row (asking), or the acknowledgment row (confirming, taking back). People's rights are checked before the transaction.

## Tests

`packages/core/tests/acknowledgments-exports.test.ts`; `apps/web/e2e/acknowledgments-export.spec.ts`.

## After review 04 (1 Dec 2026; AK-7 enforced)

A file's history is open to everyone who can open the file; the entries about confirmations are not. A reader who does not manage the file (`recordAccess(...).manage`) gets of them: someone else's request as "requested" without its fields (not from whom, no deadline), and what they did themselves. The count and the list of fields to filter by follow the same cut (`platform/audit/history.ts`, `ownConfirmations`). A refusal of `askToConfirm` names only people of the file's hotel. `cancelForFile(..., versionNo)` closes what was open for one version (taken out because a virus was found).

## Review 05 fixes (1 Dec 2026)

F-38: the refusal `cannot_open` names nobody: its detail hands back the ids the asker sent, and the screen shows the names it has (the same for `MENTION_NOT_ALLOWED` in comments). F-18: a personnel document no longer shown to its person closes that person's open requests and does not ask them again (`cancelForFile` with `userIds`, `askAgainForVersion`). F-19: on a personnel document only who manages personnel files there asks.

## Review 06 fixes, part 3 (2 Dec 2026)

- F-06: who may be asked, and the asker's own rights on the file, are checked without opening the file (no line in the access log).
- F-16: a new version of an internal or disciplinary personnel document asks nobody again by itself (rights of others cannot be read inside the transaction); who manages the file asks again.

## Review 07 fixes, part 4 (2 Dec 2026; F-06, decision 5)

A new version of an internal or disciplinary personnel document (`askAgainForVersion`) asks the person again when the document is marked for them (`EMPLOYEE_VISIBLE`, a warning included): it is open to them by that mark. The others asked about the old version are not asked again (their rights cannot be read in the transaction); whoever asked them gets `acknowledgments.version-replaced` with the link to the personnel file and asks again whom they choose. An internal document asks nobody again, and the same message goes out. Probe P-N1.
