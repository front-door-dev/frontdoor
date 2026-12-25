// @vitest-environment jsdom
import '@angular/compiler';
import { Component, inject, signal, type Type } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import { MatSelectModule } from '@angular/material/select';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter, RouterLink, RouterOutlet } from '@angular/router';
import type { ActionIR, FrontdoorManifest } from '@front-door/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { FRONTDOOR, provideFrontdoor, type FrontdoorWindowApi } from '../src';

const action = (name: string, kind: ActionIR['kind'], properties: Record<string, unknown> = {}, extra: Partial<ActionIR> = {}): ActionIR =>
  ({ id: `action:${name}`, name, description: name, kind, bindingId: `fd-${name}`, inputSchema: { type: 'object', properties, additionalProperties: false }, guardrails: { confirm: false }, ...extra }) as ActionIR;
const manifestOf = (...actions: ActionIR[]): FrontdoorManifest => ({ irVersion: '0.1', app: { name: 'Test' }, routes: [], actions });
const api = () => (window as unknown as { __frontdoor: FrontdoorWindowApi }).__frontdoor;

let destroy: (() => void) | undefined;
async function boot(root: Type<unknown>, manifest: FrontdoorManifest, routes: Parameters<typeof provideRouter>[0] = []) {
  document.body.innerHTML = '<app-root></app-root>';
  const app = await bootstrapApplication(root, { providers: [provideRouter(routes), provideFrontdoor({ manifest, modelContext: null })] });
  destroy = () => app.destroy();
  await app.whenStable();
  return app;
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  // jsdom lacks these; Material needs them.
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => destroy?.());

test('registers with the app and stops with it; state is available as signals', async () => {
  @Component({ selector: 'app-root', template: `<button data-fd-id="fd-add" (click)="n.set(n() + 1)">Add</button><p role="status">Count {{ n() }}</p>` })
  class App {
    n = signal(0);
  }
  const app = await boot(App, manifestOf(action('add', 'click')));
  await vi.waitFor(() => expect(app.injector.get(FRONTDOOR).tools()).toEqual(['add']));
  expect(app.injector.get(FRONTDOOR).status()).toBe('ready');
  await api().callTool('add');
  expect(JSON.stringify(await api().getState())).toContain('Count 1');
  destroy!();
  destroy = undefined;
  expect('__frontdoor' in window).toBe(false);
});

test('waits for a slow router navigation', async () => {
  @Component({ template: `<h1>Trips</h1>` })
  class Trips {}
  @Component({ selector: 'app-root', imports: [RouterLink, RouterOutlet], template: `<a routerLink="/trips" data-fd-id="fd-go">Trips</a><router-outlet />` })
  class App {}
  await boot(App, manifestOf(action('go', 'navigate', {}, { target: '/trips' })), [
    { path: 'trips', loadComponent: () => new Promise<Type<unknown>>((done) => setTimeout(() => done(Trips), 300)) },
  ]);
  const { content } = await api().callTool('go');
  expect(content).toContain('"url":"/trips"');
  expect(document.querySelector('h1')?.textContent).toBe('Trips');
});

test('fills Angular Material controls and submits the reactive form', async () => {
  const saved = vi.fn();
  @Component({
    selector: 'app-root',
    imports: [ReactiveFormsModule, MatFormFieldModule, MatInputModule, MatSelectModule, MatCheckboxModule, MatRadioModule, MatAutocompleteModule],
    template: `<form [formGroup]="form" (ngSubmit)="save()" data-fd-id="fd-book">
      <mat-form-field><mat-label>Email</mat-label><input matInput formControlName="email" data-fd-field="email" /><mat-error>Enter an email</mat-error></mat-form-field>
      <mat-form-field><mat-label>Plan</mat-label><mat-select formControlName="plan" data-fd-field="plan"><mat-option value="b">Basic</mat-option><mat-option value="p">Pro</mat-option></mat-select></mat-form-field>
      <mat-checkbox formControlName="news" data-fd-field="news">News</mat-checkbox>
      <mat-radio-group formControlName="cabin" data-fd-field="cabin"><mat-radio-button value="eco">Economy</mat-radio-button><mat-radio-button value="biz">Business</mat-radio-button></mat-radio-group>
      <input aria-label="City" formControlName="city" data-fd-field="city" [matAutocomplete]="auto" /><mat-autocomplete #auto="matAutocomplete"><mat-option value="ROM">Rome</mat-option><mat-option value="PAR">Paris</mat-option></mat-autocomplete>
      <button type="submit">Book</button>
    </form>`,
  })
  class App {
    form = new FormGroup({
      email: new FormControl('', Validators.required),
      plan: new FormControl(''),
      news: new FormControl(false),
      cabin: new FormControl('eco'),
      city: new FormControl(''),
    });
    save() {
      if (this.form.valid) saved(this.form.getRawValue());
    }
  }
  const str = { type: 'string' };
  await boot(App, manifestOf(action('book', 'submit', { email: str, plan: str, news: { type: 'boolean' }, cabin: str, city: str })));

  const invalid = await api().callTool('book', { email: '' });
  expect(invalid.content).toContain('"ok":false');
  expect(invalid.content).toContain('Enter an email');

  const result = await api().callTool('book', { email: 'a@b.co', plan: 'Pro', news: true, cabin: 'biz', city: 'Paris' });
  expect(result.isError, result.content).toBeUndefined();
  expect(saved).toHaveBeenCalledWith({ email: 'a@b.co', plan: 'p', news: true, cabin: 'biz', city: 'PAR' });
});

test('tools inside a Material dialog appear while it is open', async () => {
  @Component({ imports: [MatDialogModule], template: `<h2 mat-dialog-title>Cancel trip</h2><button mat-dialog-close data-fd-id="fd-keep">Keep trip</button>` })
  class Confirm {}
  @Component({ selector: 'app-root', imports: [MatDialogModule], template: `<button data-fd-id="fd-cancel" (click)="open()">Cancel</button>` })
  class App {
    private dialog = inject(MatDialog);
    open() {
      this.dialog.open(Confirm);
    }
  }
  await boot(App, manifestOf(action('cancel', 'click'), action('keep', 'click')));
  await api().callTool('cancel');
  const state = await api().getState();
  expect(state.tools).toContain('keep');
  expect(state.data).toMatchObject({ dialog: 'Cancel trip' });
  await api().callTool('keep');
  await vi.waitFor(async () => expect((await api().getState()).tools).not.toContain('keep'));
});
