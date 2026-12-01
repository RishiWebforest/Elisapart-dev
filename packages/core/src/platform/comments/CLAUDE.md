# platform/comments: comments on a record (slice 2d part 2, from 27 Nov 2026)

Plan: `../../../../../../docs/plans/shared-services-2d.md` (rules CM-1 to CM-8; decisions D-1 to D-5). Screen: COM-15 Comments panel, opened from "Comments (n)" in a record's header. Flow: `docs/flows/14-comments-history-acknowledgments.md`.

## What it is

`comments.service.ts`: `recordComments` (newest first, 30 at a time, with what the reader may do and the limits), `writeComment` (under the id the page made: the same again returns it), `editComment` (within the window), `withdrawComment`, `mentionable` (up to eight people to mention), `commentCount` (for the record's button). Record types that take comments: `COMMENT_TYPES` (tasks, decision D-1). The record's own check decides (`../registry/access.ts`, RA-1), then the rights `platform.comments_view_internal` (read) and `platform.comments_write_internal` (write) in its hotel.

Attachments are files on the comment: the file place `Comment` / `attachment` in `../files/places.ts` (up to 5, `maxFiles`; added by the author while the comment may be edited; seen by whoever may read the comment; hidden once it is withdrawn).

## Tables and their protection

`comments`, `comment_revisions`, `comment_mentions`: hotel tables (row-level security on `unit_id`, forced); the app deletes nothing and never changes a revision or a mention. Trigger `app.comments_guard` (`prisma/sql/comments.sql`): who wrote it, on what, in which layer and until when never change (`COMMENT_LOCKED`); the text and category change only before `editable_until` (`COMMENT_EDIT_WINDOW`), only by the author (`app.user_id`, `COMMENT_NOT_AUTHOR`), never once withdrawn (`COMMENT_WITHDRAWN`), and each change writes the text before it into `comment_revisions`; a withdrawal is one-way. `comments_external_types`: only `INTERNAL` until a record type takes external comments (D-2; steps 9 and 13 widen the check).

## Rules

| Rule | Where | Error |
|---|---|---|
| CM-1: read through the record's check and `platform.comments_view_internal` | `targetOf` | `NOT_FOUND` 404, `PERMISSION_DENIED` 403 |
| CM-2: write with `platform.comments_write_internal`; text 1 to `comments.maxLength`; category Question, Note, Decision or none; safe to repeat | `writeComment` | `VALIDATION_ERROR` 400 |
| CM-3: the author edits within `comments.editWindowMinutes` (fixed when written); after it a correction points at the old one | `editComment`, `writeComment` (`correctsId`) | `INVALID_STATE` 409, `PERMISSION_DENIED` 403, `VERSION_CONFLICT` 409 |
| CM-4: withdraw: the author at any time; who manages the record with a reason; one-way; text and files hidden; history keeps it | `withdrawComment` | `PERMISSION_DENIED` 403, `REASON_REQUIRED` 422, `INVALID_STATE` 409 |
| CM-5: mentions: people with a role in the record's hotel (internal, active) who may open the record; each told once (`comments.comment.mentioned`, group "Comments & mentions"), never with the text; at most 10 | `mentionable`, `checkMentions`, `tellMentioned` | `MENTION_NOT_ALLOWED` 422 (names in the detail) |
| CM-6: up to 5 attachments, file rules of 2c | file place `Comment` | as files |
| CM-7: internal and external apart; external only on a type that takes it (none yet) | check `comments_external_types` | – |
| CM-8: nothing written, changed or withdrawn in a view as another person | every write | `VIEW_AS_READ_ONLY` 403 |

The record's history gets an entry for each comment written, changed and withdrawn (entity `Comment`, root the record), never its text.

## Lock order

The comment row (`FOR UPDATE`), then nothing else. Mentions are checked before the transaction (each person's rights are computed, which may not run inside one).

## Tests

`packages/core/tests/comments.test.ts`; `apps/web/e2e/comments.spec.ts`.

## After review 04 (1 Dec 2026; CM-9)

- Who manages the record withdraws a comment in every state in which comments can be written (for a task: `may.manage`, not `may.edit`).
- A change that leaves the category out keeps it; `null` removes it.
- The reason of a withdrawal is shown to the author and to who manages the record.
- A refused mention names only people of the record's hotel.
- X-19: the same comment sent twice at once is one comment; another hotel's id answers "not found". The limit of five files holds when two arrive at once (X-20, `attachFile`).

## Review 05 fixes (1 Dec 2026; F-28)

The History panel hides why a comment was withdrawn as the Comments panel does (CM-9): for the author and who manages the record only (`historyIn` with `manages`).
