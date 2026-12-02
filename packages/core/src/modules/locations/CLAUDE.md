# Module: locations (apartments and areas)

Build step 4, built 1 Dec 2026 (`../../../../../../docs/plans/locations.md`). Screens ADM-59 Apartments & areas (`/admin/apartments`) and ADM-60 Apartment history (`/admin/apartments/[id]`). The record types `Location`, `LocationNote`.

## What it owns

| Table | Belongs to | Notes |
|---|---|---|
| `locations` | A hotel (row-level security; a trigger refuses Central) | An apartment (`kind = APARTMENT`, number unique per hotel) or a general area (`AREA`, name unique among the active ones, a type of the list `area-type`). Floor, category, responsible person and department. The Clock PMS columns (`source`, `pms_room_id`, `pms_status`) stay empty until step 11. Never deleted: `active` |
| `location_notes` | A hotel (row-level security; same hotel as its location by a composite key) | Internal notes; an edit keeps the earlier text in the history (rooted under the location); archived, never deleted |

## Rules

| Rule | Where | Error |
|---|---|---|
| LC-1: kept per hotel with `admin.locations_manage` (hotel director, Super Admin); Central has none | `manageIn` (hotelOnly), the trigger `locations_in_hotel` | `PERMISSION_DENIED` 403, `NOT_AVAILABLE_FOR_UNIT_TYPE` 422 |
| LC-2: an apartment needs its number (unique in the hotel), an area a name (unique among the active ones) and a type; two at once: one wins, the other is told | `valuesOf`, unique indexes, `namesTaken` | `LOCATION_NUMBER_TAKEN` 409 (field `number` or `name`), `VALIDATION_ERROR` 400 |
| LC-3: out of use and back, never deleted; pickers leave out what is out of use | `setLocationActive` | `INVALID_STATE` 409 |
| LC-4: once linked to Clock PMS (`source = PMS`), number, floor and category change only through the link | `updateLocation` | `LOCATION_FROM_PMS` 409 |
| LC-5: notes by who keeps the locations or a technician (`technology.ticket_work`); one refusal whatever the technology module's stage | `notesIn`, `addLocationNote`, `updateLocationNote` | `PERMISSION_DENIED` 403 |
| LC-6: the responsible person works in the hotel; the department is switched on there | `valuesOf` | `VALIDATION_ERROR` (`not_in_hotel`) |
| LC-7: the picker offers the hotel's active locations to everyone with a role there, by name, in parts (PK-1) | `pickLocations`, `GET /locations` | `NOT_FOUND` |
| X-19: the page's id; the same request twice is one location; another hotel's id is "not found" | `createLocation`, `addLocationNote` | `NOT_FOUND` |

The right was `technology.apartments_manage` until step 4 (decision 2): the migration carried its grants over to `admin.locations_manage`.

## Locks

`updateLocation`, `setLocationActive`: the location row. `updateLocationNote`: the note row. Creating relies on the unique indexes and the id (X-19).

## Not built yet

The import of apartments from a file (moved out while building: the import helper is for central lists only), the Clock PMS link (step 11), the "should be out of order" hint (steps 12, 13), tickets, maintenance and items in the history (step 13).

## Tests

`tests/locations.test.ts`; rows in `rule-reads.test.ts` (Location; the picker is open to everyone in the hotel and not in that test) and `rule-same-id.test.ts`; the browser flow `e2e/locations.spec.ts`.

## Review 05 fixes, part 4a (1 Dec 2026)

- F-24: "works in this hotel" for the responsible person is the one shared check `worksInUnit` (`platform/rights/works-in.ts`): an internal, active account with a role in the hotel today, also through a group of hotels; not a role that ran out or has not started, not an office account. A change that does not touch a reference does not check it again (`valuesOf(…, kept)`), so the floor of an area can be corrected after its type, department or responsible person went away. The picker keeps its search on every page.
- F-37: a new number renames an apartment whose name was its number; the picker lists apartments first, then areas (its cursor carries the kind); the note buttons follow the rule of LC-5 (`may.notes`); the sheet's choices (people who work in the hotel, departments switched on) come from `locationChoices` (`GET /admin/locations/choices`) with the page's own right; the migration `review_05_locations` gives every running grant or denial for the whole technology module its twin for `admin.locations_manage`.
- Tests: probes E9, E10, E11; `review-05-fixes-locations.test.ts`.

## Review 06 fixes, part 5 (2 Dec 2026; F-23)

`locationChoices` searches the people by name or e-mail and hands them out 30 at a time with `nextCursor` (rule PK-1); the sheet's picker asks for the next part.

## Review 07 fixes (2 Dec 2026)

- Part 3, F-17: the people picker counts a role that ends on a later day (`openAssignment`), as `worksInUnit` does.
- Part 4, F-12 (decision 9): the picker searches names for everyone it offers and e-mail addresses only among the accounts the reader may see on the Users page (`visibleUsersWhere` with `admin.users_view`). Not reproduced: "paging stops early when nobody on a page matches" needs more than 1,000 non-matching accounts in one hotel. Tests: probe P-L1; `review-07-fixes.test.ts`.
