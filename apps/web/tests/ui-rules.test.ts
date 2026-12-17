// The shared screen rules (AGENT.md §13), checked in the source so a new screen cannot drift from them:
// U-1 dropdown arrow, U-2 one pager, U-3 filter rows that stay in place, U-4 rows that open,
// U-5 create buttons, U-6 empty lists, U-7 search first, U-9 sorting, U-10 "more", U-11 date and time fields, U-12 bottom sheet, U-13 picker,
// U-15 figure tiles.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.tsx') ? [path] : [];
  });
}

const files = [...sources('app'), ...sources('components')].map((path) => ({
  path: relative(ROOT, join(ROOT, path)),
  text: readFileSync(join(ROOT, path), 'utf8'),
}));

describe('U-1: every dropdown has the shared arrow', () => {
  it('no screen sets the appearance of a control or draws its own arrow', () => {
    expect(files.length).toBeGreaterThan(40);
    const offenders = files.filter((f) => /appearance-(none|auto)|appearance:\s*(none|auto)|bg-\[url/.test(f.text)).map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});

describe('U-2: one pager for every list', () => {
  it('a screen that shows a paged list uses Pagination', () => {
    const offenders = files
      .filter((f) => /\.pagination\b/.test(f.text) && !f.text.includes("from '@/components/admin/pagination'"))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('only the pager words its range and its steps', () => {
    const offenders = files
      .filter((f) => !f.path.endsWith('components/admin/pagination.tsx'))
      .filter((f) => /'range-of'|'page-of'|'rows-per-page'/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('a page reads page and limit from the address through pagingOf', () => {
    const offenders = files.filter((f) => /one\('(page|limit)'\)|searchParams\.get\('(page|limit)'\)/.test(f.text)).map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});

describe('U-3: search and filters above a list stay in place', () => {
  it('every search form sits in a ListToolbar', () => {
    const offenders = files
      .filter((f) => f.text.includes('role="search"') && !f.text.includes('<ListToolbar') && !f.text.includes('U-3 exception'))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('every table pins its column headings, unless the file says why not', () => {
    const offenders = files
      .filter((f) => !f.path.endsWith('components/admin/list-toolbar.tsx'))
      .filter((f) => /<thead(?! className=\{stickyHeadClass\})/.test(f.text) && !f.text.includes('U-3 exception'))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});

describe('U-4: a row that opens something opens from anywhere in it', () => {
  it('an arrow in a table cell is a RowArrow, and a RowArrow sits only in a ClickableRow', () => {
    const loose = files
      .filter((f) => !f.path.endsWith('components/admin/clickable-row.tsx'))
      .filter((f) => /<td[^>]*>\s*<ChevronRight/.test(f.text))
      .map((f) => f.path);
    expect(loose).toEqual([]);
    const unclickable = files.filter((f) => f.text.includes('<RowArrow') && !f.text.includes('<ClickableRow')).map((f) => f.path);
    expect(unclickable).toEqual([]);
  });
});

describe('U-5: a list screen has its create buttons in the page header', () => {
  it('no create button (plus icon) comes after the pager', () => {
    const offenders = files
      .filter((f) => f.text.includes('<PageHeader') && f.text.includes('<Pagination'))
      .filter((f) => f.text.lastIndexOf('<Plus') > f.text.indexOf('<Pagination'))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});

describe('U-6: an empty list says so in the shared way', () => {
  it('a screen whose main list pages (each page with its own address) shows ListEmpty when it has no rows', () => {
    const offenders = files
      .filter((f) => f.text.includes('<Pagination') && f.text.includes('hrefFor=') && !f.text.includes('<ListEmpty'))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('a table that can be empty does not show its headings over nothing', () => {
    const offenders = files
      .filter((f) => f.text.includes('<ListEmpty') && /<table className="[^"]*md:table/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('only ListEmpty draws the empty block', () => {
    const offenders = files
      .filter((f) => !f.path.endsWith('components/admin/list-empty.tsx') && f.text.includes('data-list-empty'))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});

describe('U-7: in a filter row the search box comes first', () => {
  it('no dropdown stands before the search box', () => {
    const offenders = files
      .filter((f) => f.text.includes('role="search"') && f.text.includes('type="search"'))
      .filter((f) => {
        const row = f.text.slice(f.text.indexOf('role="search"'));
        const dropdown = row.indexOf('<select');
        return dropdown !== -1 && dropdown < row.indexOf('type="search"');
      })
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});

describe('U-9: a list is sorted through the shared headings and dropdown', () => {
  it('a page reads the order from the address through sortParam', () => {
    const offenders = files.filter((f) => /one\('sort'\)/.test(f.text) && !/sortParam\(one\('sort'\)/.test(f.text)).map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('a screen that shows a sorted list offers the order with SortHeading or SortSelect', () => {
    const offenders = files
      .filter((f) => /\blist\.sort\b/.test(f.text) && !f.text.includes("from '@/components/admin/sort'"))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
    expect(files.filter((f) => f.text.includes("from '@/components/admin/sort'")).length).toBeGreaterThanOrEqual(3);
  });
});

describe('U-10: a list that goes on is continued with "more"', () => {
  it('a screen that gets a marker for older entries shows them with useMore, or hands them to a picker', () => {
    const offenders = files
      .filter((f) => !f.path.endsWith('components/admin/more.tsx') && !f.path.endsWith('components/ui/picker.tsx'))
      .filter((f) => /[nN]extCursor\b/.test(f.text) && !f.text.includes('useMore(') && !/\bPickLoader\b|<PickerField/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});

describe('U-13: a person or a value is picked in the shared picker', () => {
  it('a field that reads people or list values to choose from uses PickerField', () => {
    const offenders = files
      .filter((f) => /task-assignees|linkable-accounts|pick\/values/.test(f.text) && !/PickerField|PickLoader/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
    expect(files.filter((f) => /<PickerField|<ValuePickerField/.test(f.text)).length).toBeGreaterThanOrEqual(6);
  });

  it('only the bottom sheet and the picker draw a sheet that comes up from the bottom edge', () => {
    const offenders = files
      .filter((f) => !f.path.endsWith('components/ui/bottom-sheet.tsx'))
      .filter((f) => /rounded-t-2xl/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});

describe("U-11: dates and times are entered in the portal's own fields", () => {
  it("no screen uses the browser's date or time field, which follows the browser's language", () => {
    const offenders = files.filter((f) => /type=["'{]+\s*["']?(date|time|datetime-local|month|week)\b/.test(f.text)).map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});

describe('U-15: a figure in a tile is the shared KPI tile', () => {
  it('no screen draws its own tile with a large figure', () => {
    const offenders = files
      .filter((f) => !f.path.endsWith('components/admin/kpi-tile.tsx'))
      .filter((f) => /text-(2xl|3xl)[^"'`]*tabular-nums|tabular-nums[^"'`]*text-(2xl|3xl)/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});
