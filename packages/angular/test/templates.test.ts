import { expect, test } from 'vitest';
import { analyze, page } from './helpers';

test('control flow blocks give list keys in template syntax', async () => {
  const r = await analyze(
    page(
      `@for (row of rows(); track row.id; let i = $index) {
  <li>{{ row.name }} <button (click)="remove(row.id)">Remove</button></li>
} @empty { <button (click)="reload()">Reload</button> }
@switch (tab()) { @default { <button (click)="tab.set('b')">Show billing</button> } @case ('b') { <button (click)="tab.set('a')">Show account</button> } }`,
      `rows = signal<{ id: string; name: string }[]>([]); tab = signal('a'); remove(id: string) {} reload() {}`,
    ),
  );
  expect(r.names).toEqual(['reload', 'remove', 'show_account', 'show_billing']);
  expect(r.tagged('page.html')).toContain('[attr.data-fd-key]="row.id"');
  expect(r.coverage.uncovered).toEqual([]);
});

test('*ngFor with trackBy, *ngIf and pipes', async () => {
  const r = await analyze(
    page(
      `<ul *ngIf="ready$ | async"><li *ngFor="let o of orders | slice:0:5; trackBy: byRef; let n = index"><button type="button" (click)="open(o)">Open order</button></li></ul>`,
      `orders: { ref: string }[] = load(); ready$ = x; byRef(i: number, order: { ref: string }) { return order.ref; } open(o: unknown) {}`,
    ),
  );
  expect(r.tool('open_order')?.inputSchema.required).toEqual(['key']);
  expect(r.tagged('page.html')).toContain('[attr.data-fd-key]="o.ref"');
});

test('inline templates are tagged inside their string literal', async () => {
  const code = `import { Component } from '@angular/core';
@Component({ selector: 'app-root', template: "<button (click)=\\"save()\\">Save draft</button>" })
export class App { save() {} }`;
  const r = await analyze({ 'main.ts': `import { provideRouter } from '@angular/router'; import { App } from './app'; provideRouter([{ path: '', component: App }]);`, 'app.ts': code });
  expect(r.tagged('app.ts')).toMatch(/<button data-fd-id=\\"fd-[a-z0-9]+\\" \(click\)/);
});

test('router links', async () => {
  const r = await analyze(
    page(
      `<nav><a routerLink="/trips" routerLinkActive="on">Trips</a><a [routerLink]="['/help']">Help</a></nav>
@for (t of trips; track t.ref) { <a [routerLink]="['/trips', t.ref]">View trip</a> }`,
      `trips: { ref: string }[] = load();`,
    ),
  );
  expect(r.tool('go_to_trips')?.target).toBe('/trips');
  expect(r.tool('go_to_help')?.target).toBe('/help');
  expect(r.names).toHaveLength(3);
  expect(r.tagged('page.html')).toContain('[attr.data-fd-key]="t.ref"');
});

test('kit components are tagged where they are used', async () => {
  const r = await analyze({
    ...page(`<app-button (click)="save()">Save changes</app-button><app-text-field label="Coupon" [(value)]="coupon" />`, `coupon = signal(''); save() {}`),
    'button.ts': `import { Component, input } from '@angular/core';
@Component({ selector: 'app-button', template: \`<button [type]="type()" [disabled]="disabled()"><ng-content /></button>\` })
export class Button { type = input('button'); disabled = input(false); }`,
    'text-field.ts': `import { Component, input, model } from '@angular/core';
@Component({ selector: 'app-text-field', template: \`<label>{{ label() }} <input [value]="value()" (input)="value.set($any($event.target).value)" /></label>\` })
export class TextField { label = input(''); value = model(''); }`,
  });
  expect(r.names).toEqual(['save_changes', 'set_coupon']);
  expect(r.tagged('page.html')).toMatch(/<app-button data-fd-id="fd-/);
  expect(r.tagged('page.html')).toMatch(/<app-text-field data-fd-id="fd-/);
  expect(r.tagged('button.ts')).not.toContain('data-fd-id');
  expect(r.coverage.uncovered).toEqual([]);
});

test('list keys reach buttons inside a child component through signal inputs', async () => {
  const r = await analyze({
    ...page(`@for (o of offers(); track o.id) { <app-offer [offer]="o" (picked)="choose($event)" /> }`, `offers = signal<{ id: string }[]>([]); choose(id: string) {}`),
    'offer.ts': `import { Component, input, output } from '@angular/core';
@Component({ selector: 'app-offer', template: \`<article><button (click)="picked.emit(offer().id)">Choose fare</button></article>\` })
export class Offer { offer = input.required<{ id: string }>(); picked = output<string>(); }`,
  });
  expect(r.tool('choose_fare')?.inputSchema.required).toEqual(['key']);
  expect(`${r.tagged('page.html')}${r.tagged('offer.ts')}`).toMatch(/\[attr\.data-fd-key\]="(o\.id|offer\(\)\.id)"/);
});

test('a button that only opens the confirmation dialog is not guarded twice', async () => {
  const r = await analyze(
    page(
      `<button (click)="confirming.set(true)">Cancel booking</button>
@if (confirming()) { <div role="dialog" aria-label="Cancel booking"><button (click)="confirming.set(false)">Keep booking</button><button (click)="cancel()">Yes, cancel booking</button></div> }`,
      `confirming = signal(false); cancel() {}`,
    ),
  );
  expect(r.tool('cancel_booking')?.guardrails.confirm).toBe(false);
  expect(r.manifest.actions.find((a) => /yes/.test(a.name))?.guardrails.confirm).toBe(true);
});

test('reports elements it cannot expose, at their place in the template', async () => {
  const r = await analyze(page(`<p>Hi</p>\n<div (click)="go()"></div>\n<button (click)="go()"></button>`, `go() {}`));
  expect(r.coverage.uncovered.map((u) => [u.file, u.line])).toContainEqual(['src/page.html', 2]);
});

test('attribute selectors and default button types', async () => {
  const r = await analyze({
    ...page(
      `<table><tbody>@for (u of users; track u.id) { <tr appUserRow [user]="u" (picked)="open(u)"></tr> }</tbody></table>
<form (submit)="save()"><input name="note" /><button appButton (click)="cancel()">Cancel</button><button appButton type="submit">Save note</button></form>`,
      `users: { id: string }[] = load(); open(u: unknown) {} save() {} cancel() {}`,
    ),
    'user-row.ts': `import { Component, input, output } from '@angular/core';
@Component({ selector: 'tr[appUserRow]', template: \`<td><button type="button" (click)="picked.emit()">Edit user</button></td>\` })
export class UserRow { user = input.required<{ id: string }>(); picked = output<void>(); }`,
    'button.ts': `import { Component, input } from '@angular/core';
@Component({ selector: 'button[appButton]', template: '<ng-content />', host: { '[type]': 'type()' } })
export class Button { type = input<'button' | 'submit'>('button'); }`,
  });
  expect(r.tool('edit_user')?.inputSchema.required).toEqual(['key']);
  expect(r.tool('cancel')?.kind).toBe('click');
  expect(r.tool('save_note')?.kind).toBe('submit');
});

test('a component listed in two places is keyed in both', async () => {
  const card = `import { Component, input } from '@angular/core';
@Component({ selector: 'app-card', template: \`<a [routerLink]="['/p', item().slug]">{{ item().name }}</a>\` })
export class Card { item = input.required<{ id: string; slug: string; name: string }>(); }`;
  const list = (name: string) => `import { Component } from '@angular/core';
@Component({ selector: 'app-${name.toLowerCase()}', template: \`@for (p of items; track p.id) { <app-card [item]="p" /> }\` })
export class ${name} { items: { id: string; slug: string; name: string }[] = load(); }`;
  const r = await analyze({
    'main.ts': `import { provideRouter } from '@angular/router'; import { Home } from './home'; import { Shop } from './shop'; provideRouter([{ path: '', component: Home }, { path: 'shop', component: Shop }]);`,
    'card.ts': card,
    'home.ts': list('Home'),
    'shop.ts': list('Shop'),
  });
  for (const file of ['home.ts', 'shop.ts']) expect(r.tagged(file)).toContain('<app-card [attr.data-fd-key]="p.id"');
});

test('class members that clash with a setter or a reserved word, and SVG', async () => {
  const r = await analyze(
    page(
      `<svg viewBox="0 0 1 1"><path [attr.d]="shape" /></svg>
<button (click)="delete(return)">Delete draft</button><button (click)="setCity('Rome')">Use Rome</button><button (click)="city.set('')">Clear city</button>`,
      `shape = 'M0 0'; return = '2027-01-01'; city = signal(''); setCity(c: string) { this.city.set(c); } delete(d: string) { this.return = d; }`,
    ),
  );
  expect(r.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
  expect(r.names).toEqual(['clear_city', 'delete_draft', 'use_rome']);
});

test('a button that says what it is doing is named after what it does', async () => {
  const r = await analyze(page(`<button (click)="pay()">@if (busy()) { Processing… } @else { Pay {{ total() }} }</button>`, `busy = signal(false); total = signal(5); pay() {}`));
  expect(r.names).toEqual(['pay']);
});

test('a template that cannot be analyzed counts as uncovered', async () => {
  const r = await analyze(page(`<button (click)="save()">Save</button>`, `save() {} save() {} x = signal(1); constructor() { const save = 1; }`, `const broken = <T,>(x: T) => x; let Page = 1;`));
  expect(r.coverage.uncovered.map((u) => u.reason)).toContain('this file could not be analyzed');
});
