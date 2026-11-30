# platform/problems: "Report a problem" (slice 2g part 3, 30 Nov 2026)

PLAT-59 · COM-22 Report a problem (a dialog). Plan: `../../../../../../docs/plans/shared-services-2g.md` (rules RP-1 to RP-6, decisions D-10 to D-12). Flow: `docs/flows/16-languages-account-export-import.md`.

## What it owns

- `problem_reports`: the report under the id the device made: its own reference (`P-` and five characters without look-alikes), the hotel the person looked at, the reporter, area, page, the time on the device, the description (10–2,000), the error page's reference when sent from one, the screenshot in the file store (`problem-reports/<id>/screenshot.*`), device details (screen, language, browser; never form values), state (`OPEN`; `IN_PROGRESS` and `COMPLETED`, the assignee and "forwarded to support" are for slice 2h). Row-level security: the reporter and group level. The app deletes nothing.
- `problems.service.ts`: `reportProblem`, `problemReportSettings`, `problemReportScreenshot`, `handlesProblemReports`.
- The dialog: `apps/web/components/problem-report.tsx`, opened by the event `elisapart:report-problem` (`openProblemReport`) from the account menu, the error page (with its reference) and a failed person export. The screenshot is taken in the browser with `modern-screenshot` of the page behind the dialog, as a JPEG within `problemReport.maxScreenshotBytes`.

## Rules

| Rule | Where | Error |
|---|---|---|
| RP-1: `platform.report_problem`; area, page and time filled in, the error page's reference when sent from it | `reportProblem` | `PERMISSION_DENIED` 403 |
| RP-2: a description of 10 to 2,000 characters; a page of the portal | `reportProblem` | `VALIDATION_ERROR` 400 |
| RP-3: the screenshot off unless ticked (`problemReport.screenshotDefault`), a PNG or JPEG of at most `problemReport.maxScreenshotBytes` (3 MB) | `reportProblem` | `VALIDATION_ERROR` 400 |
| RP-4: the same id twice gives one report; someone else's id does not exist for this person | `reportProblem` | `NOT_FOUND` 404 |
| RP-5: system administration is told (`problems.report.received`, group "System"): the holders of `admin.system_status_view` at group level, never a support account (D-10); the screenshot opens for them only | fanout `ProblemReport`, `problemReportScreenshot` | `PERMISSION_DENIED` 403 |
| RP-6: without a connection the dialog keeps the text and offers "Resend"; no device queue before step 6 (D-12) | the dialog | – |

## Slice 2h

The list on System status (SA-16), statuses, the reply as a comment and an Info Board message, forwarding to support (OQ-89), and the error page's short reference (an error event) as the report's error reference.

## Tests

`packages/core/tests/imports-problems.test.ts`, `apps/web/tests/imports-problems-routes.test.ts`, `apps/web/e2e/import-report.spec.ts`.
