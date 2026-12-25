import MagicString from 'magic-string';
import { expect, test } from 'vitest';
import { blankDecorators, eventProp, handlerFunction, parseModule, rewriteExpression, rewriteForTsx, setterName } from '../src/compiler';

const ctx = { state: new Set(['open', 'filters', 'count']), emitters: new Set(['emit']) };

test('state writes become setter calls', () => {
  expect(rewriteExpression('open = true', ctx)).toBe('setOpen(true)');
  expect(rewriteExpression('count += 2', ctx)).toBe('setCount(count + 2)');
  expect(rewriteExpression('count++', ctx)).toBe('setCount(count + 1)');
  expect(rewriteExpression('filters.max = open', ctx)).toBe('setFilters(open)');
  expect(rewriteExpression('other = 1', ctx)).toBe('other = 1');
});

test('emitted events become callback props', () => {
  expect(rewriteExpression(`emit('row-select', row.id)`, ctx)).toBe('onRowSelect(row.id)');
  expect(rewriteExpression(`emit('close')`, ctx)).toBe('onClose()');
  expect(eventProp('update:open')).toBe('onUpdateOpen');
  expect(setterName('_open')).toBe('setOpen');
});

test('inline handlers become functions', () => {
  expect(handlerFunction('save', ctx)).toBe('save');
  expect(handlerFunction('() => save()', ctx)).toBe('() => save()');
  expect(handlerFunction('save(x)', ctx)).toBe('() => (save(x))');
  expect(handlerFunction('open = false; save()', ctx)).toBe('() => { setOpen(false); save() }');
});

test('decorators are blanked without moving anything', () => {
  const code = `@Injectable({\n  providedIn: 'root' })\nexport class Api {}`;
  const out = blankDecorators(code);
  expect(out).toHaveLength(code.length);
  expect(out.indexOf('export')).toBe(code.indexOf('export'));
  expect(out).not.toContain('@');
});

test('generic arrow functions parse as TSX', () => {
  for (const code of ['const f = <T>(x: T) => x;', 'const f = <T,>(x: T) => x;']) {
    const s = new MagicString(code);
    rewriteForTsx(s, parseModule(code).program);
    expect(s.toString()).toBe('const f = <T,>(x: T) => x;');
  }
});
