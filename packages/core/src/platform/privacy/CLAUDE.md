# platform/privacy: my data, requests for one's data, the person export (slice 2g part 2, 30 Nov 2026)

HR-21, HR-22, HR-23 · COM-21 My data & privacy, SA-24 Data export for a person. Plan: `../../../../../../docs/plans/shared-services-2g.md` (rules DP-1 to DP-4, DX-1 to DX-6, decisions D-3 to D-7). Flow: `docs/flows/16-languages-account-export-import.md`.

## What it owns

- `data_access_requests`: a person's request for their data. Came in through the portal (`PORTAL`) or entered by the Super Admin with a reference (`ENTERED`); received on, answer-by day (`privacy.dataAccess.answerDays`, 30); `OPEN` → `ANSWERED` (handed over on a day, the export linked when there is one) or `WITHDRAWN` (by the person, for a request they made). One open request per person (partial unique index). Row-level security: the person, and group level (`prisma/sql/privacy.sql`). The app deletes nothing.
- `requests.service.ts`: `myPrivacy` (COM-21: confirmations, contact, answer days, the request), `requestMyData`, `withdrawMyRequest`, `enterDataRequest`, `answerDataRequest`, `privacyContact`, `setPrivacyContact` (settings `privacy.contact.name`, `privacy.contact.email`; card on SA-15).
- `person-export.ts`: `personDataExport` (SA-24: the person, requests, every export of them), `requestPersonExport` (an export job of kind `person`, format `ZIP`, on the queue `exports.run` of slice 2d), `runPersonExport` (called by `runExport` for that kind), `logPersonDownload` (called by the download route).
- The parts (`PERSON_EXPORT_PARTS`): `account` (account, preferences, employee basics, roles, individual rights), `security` (sessions, devices, passkeys, security events), `work` (tasks given to, made or reviewed by the person, checklist items they did, approvals they asked or decided, their own comments, their shift changes; since step 6 part 3 their time records, corrections and live statuses), `files` (files they uploaded, as files in the ZIP; acknowledgments), `messages` (Info Board messages, notification settings), `views`, `changes` (audit entries they caused: when, where, which fields; no values), `access` (sensitive access to their data). A later module adds its part here: one key, one case in `collect`, its sheet names and headers, its text in the `privacy` messages.

## Rules

| Rule | Where | Error |
|---|---|---|
| DP-1: everyone who signs in sees their own data, confirmations and the privacy contact | `myPrivacy` | – |
| DP-2: one open request per person; the same id twice gives one; withdrawn by the person while open | `requestMyData`, `withdrawMyRequest` | `DUPLICATE` 409, `VERSION_CONFLICT` 409, `INVALID_STATE` 409 |
| DP-3: entered with the day it arrived (not in the future) and a reference | `enterDataRequest` | `VALIDATION_ERROR` 400, `DUPLICATE` 409 |
| DP-4: answered with the day it was handed over (not before it came in, not in the future); the person is told (`privacy.request.answered`) | `answerDataRequest` | `VALIDATION_ERROR` 400, `VERSION_CONFLICT` 409, `INVALID_STATE` 409 |
| DP-5 (review 04, F-17): a person withdraws only a request they made in the portal (`source` `PORTAL`); the export an answer names is a data export of this person that is ready, read as the system before the transaction because another Super Admin may have made it; "answer by" is `privacy.dataAccess.answerDays` after the request came in and never later than one calendar month (`answerByDay`) | `withdrawMyRequest`, `answerDataRequest`, `openRequest` | `INVALID_STATE` 409, `VALIDATION_ERROR` 400 (field `exportJobId`: `invalid`, `not_this_person`, `not_ready`) |
| DX-1: `admin.data_export_person`; a reason or an open request of the person; parts that exist; Excel or CSV | `requestPersonExport` | `PERMISSION_DENIED` 403, `VALIDATION_ERROR` 400 |
| DX-2: one export of the asker at a time; progress per part; cancel (2d); the asker must still hold the right when it runs | `requestPersonExport`, `runPersonExport` | `EXPORT_RUNNING` 409 |
| DX-3: read as the system for this one person; other people by role and hotel ("Hotelleitung · POT"), their texts left out | `collect`, `People` | – |
| DX-3, enforced for messages (review 04, F-07): the part "messages" shows each Info Board message through `renderForExport` (`../notifications/events.ts`): who acted by role and hotel (`People.label` of the message's `actor_user_id`), any other person named as "another person", what someone wrote (a comment, a reason, a note, a description) as "(another person's text, not included)". Each message type's values are declared: by name in `VALUE_KINDS`, or in the type's `values` (a `name` and a `summary` always there); `tests/unit/notification-values.test.ts` fails for a value nobody declared, and the export leaves such a value out. A file whose virus check is not done is listed and not included | `collect` (part `messages`, part `files`) | – |
| DX-4: one ZIP: `README.txt`, `daten.xlsx` (a sheet per table) or `tabellen/*.csv`, `dateien/…` | `runPersonExport` | – |
| DX-5: kept `privacy.dataExport.fileValidityDays` (7); downloaded only by the asker (row-level security of export jobs); the request, the export and each download are in the audit log (rooted on the person's account) and the person's access log | `requestPersonExport`, `logPersonDownload` | `EXPORT_NOT_READY` 409, `NOT_FOUND` 404 |
| DX-6: every export of the person is listed for every Super Admin (read as the system after the right was checked) | `personDataExport` | – |

## Messages

`privacy.request.received` (to the holders of `admin.data_export_person`; group "System"; on a locked phone only "A request for data has come in") and `privacy.request.answered` (to the person). The export's own "ready" and "failed" messages are those of 2d, with the page of SA-24 as their link.

## Tests

`packages/core/tests/privacy.test.ts` (the first test: a person's export holds nobody else's data), `apps/web/tests/privacy-routes.test.ts`, `apps/web/e2e/privacy-export.spec.ts`. Review 04: `packages/core/tests/review-04-fixes-privacy-status.test.ts` (DX-3 for a Super Admin's own export, DP-5), `packages/core/tests/unit/notification-values.test.ts`, probes P6 and P14 in `review-04-privacy.test.ts`.

## Review 05 fixes (1 Dec 2026)

- F-03: the part "files" holds files of the person's own records; a document they filed for someone else is named, not included. Decision 9 (F-34): the part "access" leaves out lines about personnel documents not shown to the person.
- F-25 (X-19): `requestPersonExport` takes the asker's lock before it looks for the id, so the same request twice at the same moment answers the job twice; an id of another Super Admin's export answers `NOT_FOUND` (`sameIdAgain`).
- F-32: the answer sheet of SA-24 sends only an export that can still be downloaded.
- F-38: the export's file name names no person (`datenexport-<job>-<date>.zip`); in the part "work" a task's description is included only when the person wrote it.

## Review 06 fixes, part 3 (2 Dec 2026; F-16)

In the part "files", a read-and-understood request about another person's personnel document names no title ("Another person's personnel document").

## Review 07 fixes, part 4 (2 Dec 2026; F-14)

In the part "messages", a message about another person's personnel document (a request to confirm it) names no title either ("Another person's personnel document"), as the part "files" does. Probe P-N2.

## Review 08 fixes, part 4 (3 Dec 2026; F-23)

The person export's messages: a reminder filed under its request (the acknowledgment) is matched to the request's file, so a reminder about another person's personnel document names no title; a deadline kept as a moment (`due`, `deadline`) is shown as the Berlin date. Probe P-EX.
