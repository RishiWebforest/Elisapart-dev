# platform/files: the file service (slice 2c, from 27 Nov 2026)

Plan: `../../../../../../docs/plans/shared-services-2c.md` (rules FL-1 to FL-11, UP-1 to UP-5, SC-1, PV-1, PV-2, DT-1, VD-1, VD-2, LG-1, LG-2). Screens: COM-18 Upload, COM-17 File viewer & versions, the files block on records, the logo on SA-03.

## How a record gets files

Add a place to `places.ts` (FL-2): record type, purpose, one file or many, the kinds it takes (else the central setting), its retention category, and `load(tx, ctx, id)`, which returns the record's hotel, a label, whether files may be added now, and whether the reader manages it, or throws `NOT_FOUND`. That is the only rights check of a file (X-11): whoever may see one record a file is on sees the file. On the page: `<FilesBlock target={{ recordType, recordId }} subtitle initial={await recordFiles(ctx, type, id)} />`.

Places in 2c: `Task` / `attachment`; build step 3, part 2 adds `PersonnelDocument` / `file` (one file, new versions; checked by the personnel document's own rule in `modules/hr/personnel.service.ts`; its file takes the document's type and the category `personnel-file`); `Unit` / `logo` and `Unit` / `logo-dark` (one file each: a second upload is a new version; adding needs `admin.units_manage`, `addRequiresManage`; `onLinked` / `onUnlinked` set and clear `unit_brandings.logo_file_id` / `logo_dark_file_id`). Step 6 part 3 adds `CorrectionRequest` / `attachment` (up to 5 files, open while the request waits; checked by the correction's page, `modules/time/queues.service.ts`). A place names the document type the upload dialog starts with (`defaultType`, by codes of the list).

## The parts

- `catalogue.ts`: the kinds of file (`FILE_KINDS`: pdf, jpeg, png, webp, docx, xlsx, csv, svg for logos only) and the retention categories (seeded into `retention_categories`).
- `detect.ts`: the kind from the first bytes, never from the name; the name's ending must fit it. Office files with macros, old Office files, programs and anything unknown are refused.
- `storage.ts`: where bytes are kept: `local` (`FILES_DIR`, default `.files/` at the repository root) or `memory` (tests). Names are made by the portal (`blobKey`: per hotel and content). The S3 form comes with the hosting (D-5).
- `scanner.ts`: the virus check: `clamav` (`CLAMAV_HOST`, `CLAMAV_PORT`), `none` (development: files are usable at once and marked "not checked"), `memory` (tests; finds the EICAR test file; `scannerControl.unavailable`). Staging and production refuse `none` and a missing store.
- `files.service.ts`: `recordFiles`, `announceUpload` and `uploadContent` (the two calls of an upload, UP-2), `openVersion` (download), the jobs `scanBlob` and `cleanupUploads`.
- `process.ts` (the worker only, through `@elisapart/core/files-process`: its packages have native parts the web bundle must not carry): the job `files.process` makes the pictures (sharp; PDF pages with pdf.js and @napi-rs/canvas, the first `files.preview.maxPages`) and reads a PDF's text into `file_texts`. Queued after a clean check, or at once when the content was checked before or no scanner runs. A file it cannot read gets "no preview" and stays downloadable; a time limit of 60 s.
- Viewer (`files.service.ts`): `fileDetail` (facts, records the reader may see, versions, what the reader may do), `openPicture` (thumbnail or page; FL-1 and the check, not the download right), `updateFile` (title, tags; FL-7), `removeFromRecord` (FL-8).
- `tilesOn(tx, ctx, recordType, ids, purpose)` (step 3, part 2): the tiles of several records of one place, for a module that has checked each record itself (the personnel file).
- `document-types.ts` (DT-1, and step 3 part 2: `personnel`, `sensitivity`, `requiredAtOnboarding` of a type, changed with its rules): the master list `document-type` (starter values Photo, Document, Proof, Protocol, Logo, Other, written once by `seedCatalogue`), each value's rules in `document_types` (validity date `NONE` / `OPTIONAL` / `REQUIRED`, retention category); `setDocumentTypeRules` with the right that keeps the value.
- `file-reminders.ts` (VD-2): the standard template (`reminder.standard.offsetsDays` at `reminder.standard.at`) and one the day after, to the uploader of the current version; planned on upload, a new version and a changed date; cancelled when the file is on no record. Events `files.validity.expiring` / `expired` (group "Files & documents").
- `logo.ts` (LG-1, LG-2): `unitLogo` (the picture of a hotel's logo, for everyone with a role in the hotel; an SVG is never handed out, its download is its picture) and `unitLogos` for the session overview (the shell shows the hotel's logo, else the group's).
- `infected.ts`: a file with a virus is taken off every record, removed from storage, its uploader told (`files.upload.infected`), the records' history written.

## Tables and their protection

`file_blobs`, `files`, `file_versions`, `file_links`, `file_texts`: hotel tables (row-level security on `unit_id`, forced); the app deletes nothing. `file_versions` cannot change after it is written, except its preview and text states (trigger `app.file_versions_append_only`, `FILE_VERSION_LOCKED`). `upload_sessions`: the person's own (`app.is_me`). `document_types`: the file rules of a value of the master list `document-type`. `retention_categories`: from code, read-only. `audit.sensitive_access.file_version_id` names the version downloaded, without a foreign key (the log outlives the file).

## Rules

| Rule | Where | Error |
|---|---|---|
| FL-1: a file is seen through its records | `visibleLinks`, `recordFiles` | `NOT_FOUND` 404 |
| FL-3: adding needs the place's "open" and `platform.files_upload` (all records) in the hotel | `assertMayAdd` | `PERMISSION_DENIED` 403, `INVALID_STATE` 409 |
| FL-4: download needs `platform.files_download` (all records; a summary grant does not count) | `openVersion` | `PERMISSION_DENIED` 403 |
| FL-5: nothing is handed out before the check | `openVersion` | `FILE_NOT_READY` 409 |
| FL-6: a new version gets the next number with the file's row locked; it needs the right to download (OQ-39) | `uploadContent`, `resolveTarget` | `PERMISSION_DENIED` 403 |
| FL-9: every download of an original is in the access log (in a view: the viewing admin) | `openVersion` | – |
| FL-10: nothing is uploaded during a view as another person | `announceUpload`, `uploadContent` | `VIEW_AS_READ_ONLY` 403 |
| FL-11: one stored object per content and hotel | `uploadContent` (`createMany` with `skipDuplicates`) | – |
| UP-1: size and kinds from the settings, the kind read from the content | `announceUpload`, `uploadContent` | `FILE_TOO_LARGE` 413, `FILE_TYPE_NOT_ALLOWED` 422 |
| UP-2: announce, then send; what arrives must be what was announced; unfinished uploads expire | `uploadContent`, `cleanupUploads` | `UPLOAD_MISMATCH` 422, `INVALID_STATE` 409 |
| UP-3: the same content on a record the reader may see is offered (link or upload anyway) | `findDuplicate` | – |
| UP-4: empty, a name over 200 characters or with slashes | `announceUpload` | `VALIDATION_ERROR` 400 |
| UP-5, SC-1: virus found: removed and told; scanner unreachable: retried | `scanBlob`, `removeInfected` | – |
| PV-1, PV-2: pictures and PDF text after the check; no preview never blocks a download | `processVersion`, `openPicture` | `FILE_NOT_READY` 409, `NOT_FOUND` 404 (no such page) |
| FL-7: title and tags by the uploader or who manages a record it is on, with the version counter | `updateFile` | `PERMISSION_DENIED` 403, `VERSION_CONFLICT` 409, `VALIDATION_ERROR` 400 |
| FL-8: "remove from this record" by who added it there or who manages the record; nothing is deleted | `removeFromRecord` | `PERMISSION_DENIED` 403, `NOT_FOUND` 404 |
| DT-1: a type usable in the hotel; its validity rule (required, not used) | `typeOfUpload`, `updateFile`, `checkValidity` | `VALIDATION_ERROR` 400 (field `validUntil`: `required`, `not_used`; `documentTypeId`) |
| DT-1: a type's rules changed with the right that keeps the value | `setDocumentTypeRules` | `PERMISSION_DENIED` 403, `VERSION_CONFLICT` 409 |
| VD-1: "expired" from the day after the date (Berlin); a new version asks for its own date | `fileDetail`, `typeOfUpload` | – |
| UP-6 (review 04): before the content of an upload is read, the upload was announced by this person, is still open, and the person may upload in that hotel; then at most the announced size is read | `uploadExpectation`, the route `uploads/:id/content` with `readBytes(…, { expected })` | `NOT_FOUND` 404, `INVALID_STATE` 409, `PERMISSION_DENIED` 403, `PAYLOAD_TOO_LARGE` 413 |
| SC-2 (review 04): the wait between two tries of the virus check is at most 15 minutes (`SCAN_JOB`); every hour, content still waiting longer than 15 minutes is sent to the check again; content the scanner refuses as too large ends "not checked"; after `files.scan.waitingAlertHours` system administration is told once per outage (`files.scan.waiting`, on the "virus check" interface, which shows how many files wait) | `scanBlob`, `sweepWaitingScans` (in `cleanupUploads`), `scanner.ts` (`TOO_LARGE`) | – |
| FL-12 (review 04): a file keeps a document type that was deactivated since (a new version, a new title and a new date are accepted by the kept type's rule; only choosing a type needs a usable one); the viewer offers "new version" by the rule the upload uses (`mayAdd` on the first record the person sees the file on); Word and Excel are told by the names in the archive's own list (`detect.ts`, nothing unpacked); content the store does not have answers "not available" before anything is sent and is kept as an error; a page's picture is bounded (`MAX_SIDE`, `MAX_POINTS` in `process.ts`) | `rulesOfKeptType`, `typeOfUpload`, `updateFile`, `fileDetail`, `officeKind`, `assertStored` | `FILE_CONTENT_MISSING` 404 |
| RT-7 (review 04): a file's retention category follows its document type; a type that names none leaves the category of the place the file was first put on | `updateFile`, `firstPlaceCategory` | – |
| LG-1: a logo only by who manages hotels; SVG only there, shown and downloaded as a picture | places `Unit/logo*`, `openVersion`, `unitLogo` | `PERMISSION_DENIED` 403, `FILE_TYPE_NOT_ALLOWED` 422 |

## Lock order

The upload session, then the file (a new version, a change of title or tags); a link alone when it is removed. Neither is held while bytes are written: storage first, rows after.

## Tests

`packages/core/tests/files.test.ts`, `packages/core/tests/files-viewer.test.ts` (with `samplePdf` from `testing`), `packages/core/tests/files-rules.test.ts`, `packages/core/tests/rule-file-paths.test.ts` (X-20), `packages/core/tests/review-04-fixes-files.test.ts` (RT-7, FL-12, SC-2; the scanner against a stand-in for the daemon's socket, the file store against a folder; `sampleOffice` and `sampleZip` from `testing`), `apps/web/tests/files-routes.test.ts` (UP-6, the download's headers); `apps/web/e2e/files.spec.ts` (includes a 15 MB upload through the framework, and the viewer).

## One way in and one way out (review 04, rule X-20; `attach.ts`)

- `attachFile(tx, by, place, link, unitId, fileId)`: the only way a file comes onto a record (an upload and "use the existing file" both end here). Under a lock per record and purpose: the same file is linked once, the place's limit of files holds, the kind of the file's real content is one the place takes (`FILE_TYPE_NOT_ALLOWED`), the record's history gets its `LINK` entry, the place's `onLinked` runs.
- `detachLink(tx, by, link, …)`: the only way a file leaves a record (removed by a person, removed because a virus was found). The place's `onUnlinked` runs; once the file is on no record any more its reminders and its open "read and understood" requests are closed; the record's history gets its `UNLINK` entry under the record's own module.
- `fileChanged(tx, by, fileId)`: the usable content changed (the virus check finished, a version was taken out): every place the file is on runs `onChanged`.
- `by` is a `FileActor`: a person (`fileActorOf(ctx, unitId)`) or the system (`SYSTEM_FILE_ACTOR`). A place's steps take it, so they run for both.
- A place with one file (`many: false`: a logo, a processor's document) is never offered "use the existing file": it always gets a file of its own; the content is still stored once (FL-11).
- FL-13 (`infected.ts`): a virus takes only its version out. A file with another usable version returns to it and stays on its records (requests open for the removed version are closed; who manages the file asks again). A file without one leaves its records through `detachLink`. The uploader is told wherever the file was (the message is their own; for a task it opens the task); for a processor's document also who keeps the register.
- An upload announced again after its time ran out, or after it failed, renews its session (the dialog's "retry" keeps the id).
- Test: `tests/rule-file-paths.test.ts` walks `FILE_PLACES`; a new place adds its row there.

## Review 05 fixes (1 Dec 2026)

- F-02 (decision 3): a file on a personnel document or a one-file place is never offered as "use the existing file"; a new version needs the right to add on every record the file is on.
- F-19: on a personnel document, title, tags and validity are changed by who the place says manages it (being the uploader is not enough); the type is changed in the personnel file only (`PERMISSION_DENIED`). `fileDetail` logs opening an internal or disciplinary personnel document (F-34).
- F-18, F-20: the validity reminders of a personnel document's file go to the person while it is marked for them and to who manages the file in its hotel (`personnelOf` in `file-reminders.ts`).
- F-34: `cleanupUploads` also removes personnel documents whose file never arrived within a day; a personnel document's file is never in search.
- F-23: a first upload into a record takes the place's lock (the one `attachFile` takes) before it looks for a file there, so two first uploads to a one-file place at the same moment end as one file with two versions.
- F-38: the hourly look sends a waiting file to the check only when no check job of it is in the queue; content the store has lost answers `FILE_CONTENT_MISSING` (also for a logo's picture and an export file) and is not written to the access log as a download; each version keeps its validity date (`file_versions.valid_until`), and a file that goes back to an earlier version takes that version's date (migration `review_05_version_dates`); a document type's new retention category reaches the files of that type.

## Review 06 fixes, part 3 (2 Dec 2026)

- F-06: `mayOpenFile(ctx, fileId)` answers whether someone may open a file without opening it; the fan-out of messages and the read-and-understood requests use it (and `fileDetail(…, { quiet: true })`), so only a real opening writes an "opened" line to the access log.
- F-08: a validity reminder planned for the person who no longer gets it (deactivated, or the document no longer marked for them) goes to who manages the file.
- F-16 (V1): the viewer offers "new version" only by the server's rule: the right to add on every record the file is on, none hidden from the reader.
- Tests: probes A2a, A2b, A4, V1.
