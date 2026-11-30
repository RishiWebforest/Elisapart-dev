# platform/languages: the languages of the portal (slice 2g part 1, 30 Nov 2026)

MGMT-24, PLAT-55 · SA-23 Languages. Plan: `../../../../../../docs/plans/shared-services-2g.md` (rules LG-1 to LG-6, decision D-1). Flow: `docs/flows/16-languages-account-export-import.md`.

## What it owns

- `locales` (built in step 1): code, names, direction, on or off, default (German), the share translated (`ui_coverage`). No row-level security (a group table nobody but the Super Admin changes, through this service); the app cannot delete rows.
- `languages.service.ts`: `languageRows` (every row, read as the system, cached 30 s per process; a change clears it), `listLanguages`, `addLanguage`, `changeLanguage`, `coverageOf` (the share of German keys a file has), `languageEntityId` (the audit id of a language, made from its code).
- `text.ts`: `textIn` and `languageIn`, the one way core picks the language of its own texts (e-mails, push and Info Board texts, export headers, role names): the person's language when the texts have it, else German. No imports, so mail and notifications use it freely.

## Rules

| Rule | Where | Error |
|---|---|---|
| LG-1: a language is a file in `apps/web/messages/` and a row here; nothing else names one. The web app loads a file by its code (`apps/web/i18n/languages.ts`) and tells this service which files it has (`shipped`) | web `i18n/`, `textIn` | – |
| LG-2: a new language starts switched off; a code once | `addLanguage` | `VALIDATION_ERROR` 400, `DUPLICATE` 409 |
| LG-3: switched on only with its file; German stays on | `changeLanguage` | `LANGUAGE_NOT_READY` 409, `INVALID_STATE` 409 |
| LG-4: the share translated is worked out from the files when SA-23 opens and kept on the row | `listLanguages`, `coverageOf` | – |
| LG-5: a page's `dir` is the row's direction | web `app/layout.tsx` | – |
| LG-6: `admin.settings_central`; every change in the audit log (record type `Setting`, the language first) | all writes | `PERMISSION_DENIED` 403 |

## Adding a language

1. Its file `apps/web/messages/<code>.json` with every German key (`pnpm i18n:check` reads the folder and wants each file complete).
2. Its row: the Super Admin adds it on SA-23 (or it exists already, switched off), then switches it on.
3. Core texts (`events.ts`, `mail/templates.ts`, `send.service.ts`, export headers) get an entry for it where wanted; without one, German.

## Tests

`packages/core/tests/languages-account.test.ts`, `apps/web/tests/languages-routes.test.ts`, `apps/web/tests/i18n.test.ts`, `apps/web/e2e/languages-profile.spec.ts`.
