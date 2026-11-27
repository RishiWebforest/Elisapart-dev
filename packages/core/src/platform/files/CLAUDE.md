# platform/files: the file service (slice 2c, from 27 Nov 2026)

Plan: `../../../../../../docs/plans/shared-services-2c.md` (rules FL-1 to FL-11, UP-1 to UP-5, SC-1, PV-1, PV-2, DT-1, VD-1, VD-2, LG-1, LG-2). Screens: COM-18 Upload, COM-17 File viewer & versions, the files block on records, the logo on SA-03.

## How a record gets files

Add a place to `places.ts` (FL-2): record type, purpose, one file or many, the kinds it takes (else the central setting), its retention category, and `load(tx, ctx, id)`, which returns the record's hotel, a label, whether files may be added now, and whether the reader manages it, or throws `NOT_FOUND`. That is the only rights check of a file (X-11): whoever may see one record a file is on sees the file. On the page: `<FilesBlock target={{ recordType, recordId }} subtitle initial={await recordFiles(ctx, type, id)} />`.

Places in 2c: `Task` / `attachment` (part 1). The logos of a hotel come with part 3.

## The parts

- `catalogue.ts`: the kinds of file (`FILE_KINDS`: pdf, jpeg, png, webp, docx, xlsx, csv, svg for logos only) and the retention categories (seeded into `retention_categories`).
- `detect.ts`: the kind from the first bytes, never from the name; the name's ending must fit it. Office files with macros, old Office files, programs and anything unknown are refused.
- `storage.ts`: where bytes are kept: `local` (`FILES_DIR`, default `.files/` at the repository root) or `memory` (tests). Names are made by the portal (`blobKey`: per hotel and content). The S3 form comes with the hosting (D-5).
- `scanner.ts`: the virus check: `clamav` (`CLAMAV_HOST`, `CLAMAV_PORT`), `none` (development: files are usable at once and marked "not checked"), `memory` (tests; finds the EICAR test file; `scannerControl.unavailable`). Staging and production refuse `none` and a missing store.
- `files.service.ts`: `recordFiles`, `announceUpload` and `uploadContent` (the two calls of an upload, UP-2), `openVersion` (download), the jobs `scanBlob` and `cleanupUploads`.
- `process.ts` (the worker only, through `@elisapart/core/files-process`: its packages have native parts the web bundle must not carry): the job `files.process` makes the pictures (sharp; PDF pages with pdf.js and @napi-rs/canvas, the first `files.preview.maxPages`) and reads a PDF's text into `file_texts`. Queued after a clean check, or at once when the content was checked before or no scanner runs. A file it cannot read gets "no preview" and stays downloadable; a time limit of 60 s.
- Viewer (`files.service.ts`): `fileDetail` (facts, records the reader may see, versions, what the reader may do), `openPicture` (thumbnail or page; FL-1 and the check, not the download right), `updateFile` (title, tags; FL-7), `removeFromRecord` (FL-8).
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

## Lock order

The upload session, then the file (a new version, a change of title or tags); a link alone when it is removed. Neither is held while bytes are written: storage first, rows after.

## Tests

`packages/core/tests/files.test.ts`, `packages/core/tests/files-viewer.test.ts` (with `samplePdf` from `testing`); `apps/web/e2e/files.spec.ts` (includes a 15 MB upload through the framework, and the viewer).
