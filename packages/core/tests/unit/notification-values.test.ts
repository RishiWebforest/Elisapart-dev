// DX-3 (review 04, F-07): every value a message's texts use is declared as a person's name, someone's
// text or the record's own, so a person's data export knows what to show. A new message type, or a new
// value in an old one, fails here until it is declared (by its name in `VALUE_KINDS`, or in the message
// type's `values`).
import { describe, expect, it } from 'vitest';
import { EVENT_TYPES, renderForExport, valueKind, valuesIn, VALUE_KINDS } from '../../src/platform/notifications/events';

const words = { actor: 'Hotelleitung · POT', anotherPerson: 'Andere Person', leftOut: '(nicht enthalten)' };

describe('the values of a message', () => {
  it('finds the values of a text, also inside the branches of a choice', () => {
    expect(valuesIn('Von {actor}{due, select, none {} other { · fällig {due}}}').sort()).toEqual(['actor', 'due']);
    expect(valuesIn('{outcome, select, MERGE {Zusammengeführt mit „{target}“} other {Übernommen}} · {note}').sort()).toEqual([
      'note',
      'outcome',
      'target',
    ]);
    expect(valuesIn('Ohne Werte')).toEqual([]);
  });

  it('every value of every message type is declared', () => {
    const unknown: string[] = [];
    for (const event of EVENT_TYPES) {
      const texts = [event.title.de, event.title.en, event.line.de, event.line.en, event.generic?.de ?? '', event.generic?.en ?? ''];
      for (const name of new Set(texts.flatMap(valuesIn))) if (!valueKind(event, name)) unknown.push(`${event.key}: ${name}`);
      // A declaration for a value the texts do not use is a leftover.
      for (const name of Object.keys(event.values ?? {}))
        if (!texts.some((text) => valuesIn(text).includes(name))) unknown.push(`${event.key}: ${name} is declared and not used`);
    }
    expect(unknown).toEqual([]);
  });

  it('a name and a summary are never decided by their name alone', () => {
    expect(VALUE_KINDS.name).toBeUndefined();
    expect(VALUE_KINDS.summary).toBeUndefined();
  });

  it('the export shows who acted by role and hotel, another person as "another person", and leaves out what someone wrote', () => {
    const returned = renderForExport(
      'tasks.task.returned',
      { title: 'Minibar auffüllen', actor: 'Lena Brandt', comment: 'Bitte mit Foto.' },
      'de',
      words,
    );
    const all = `${returned.title} ${returned.line}`;
    expect(all).toContain('Minibar auffüllen');
    expect(all).toContain('Hotelleitung · POT');
    expect(all).toContain('(nicht enthalten)');
    expect(all).not.toContain('Lena Brandt');
    expect(all).not.toContain('Bitte mit Foto.');

    const report = renderForExport(
      'problems.report.received',
      {
        reference: 'P-4HXQ2',
        area: 'Aufgaben',
        name: 'Jonas Weber',
        page: '/tasks',
        errorReference: 'E-7K2M9',
        screenshot: 'yes',
        description: 'Geht nicht',
      },
      'en',
      { ...words, anotherPerson: 'Another person', leftOut: '(not included)' },
    );
    const text = `${report.title} ${report.line}`;
    expect(text).toContain('P-4HXQ2');
    expect(text).toContain('Another person on /tasks');
    expect(text).toContain('(not included)');
    expect(text).not.toContain('Jonas Weber');
    expect(text).not.toContain('Geht nicht');

    // A value nobody declared is left out like someone's text; an empty value stays empty.
    const odd = renderForExport('tasks.task.assigned', { title: 'T', actor: 'Lena Brandt', due: '', somethingNew: 'x' }, 'de', words);
    expect(`${odd.title} ${odd.line}`).toBe('Neue Aufgabe: T Von Hotelleitung · POT');
  });
});
