// The name of each page of the menu (core `PAGES`), as a key of the `nav` text group. The shell draws
// the entries; the "no access" and "module not enabled" pages name the section with the same word.
const LABELS: Record<string, string> = {
  home: 'home',
  tasks: 'tasks',
  task: 'tasks',
  employees: 'employees',
  hotels: 'hotels-central',
  users: 'users-rights',
  'hotel-settings': 'hotel-settings',
  'master-data': 'master-data',
  rules: 'rules',
  audit: 'audit-support',
  // Step 6, part 2: the entries of the time clock's pages, so a hotel whose time module is off says "not enabled".
  'roster-time': 'roster-time',
  'time-admin': 'time-absences',
};

export function pageLabel(key: string | null): string | null {
  return key ? (LABELS[key] ?? null) : null;
}
