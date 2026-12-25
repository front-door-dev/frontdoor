import { expect, test } from 'vitest';
import { analyze, page } from './helpers';

test('validators, control types and defaults', async () => {
  const r = await analyze(
    page(
      `<form [formGroup]="form" (ngSubmit)="save()">
  <label>Email <input type="email" formControlName="email"></label>
  <label>Phone <input formControlName="phone"></label>
  <label>Seats <input type="number" formControlName="seats"></label>
  <label>Role <select formControlName="role"><option value="">Pick</option><option value="admin">Admin</option><option value="viewer">Viewer</option></select></label>
  <label><input type="checkbox" formControlName="terms"> I agree</label>
  <button type="submit">Create account</button>
</form>`,
      `private fb = inject(FormBuilder);
form = this.fb.nonNullable.group({
  email: ['', [Validators.required, Validators.email, Validators.maxLength(80)]],
  phone: ['', Validators.pattern('[0-9]{7,}')],
  seats: [2, [Validators.min(1), Validators.max(9)]],
  role: ['', Validators.required],
  terms: [false, Validators.requiredTrue],
});
save() {}`,
    ),
  );
  const schema = r.tool('create_account')!.inputSchema;
  expect(schema.required).toEqual(['email', 'role', 'terms']);
  expect(schema.properties).toMatchObject({
    email: { type: 'string', format: 'email', minLength: 1, maxLength: 80 },
    phone: { type: 'string', pattern: '^[0-9]{7,}$' },
    seats: { type: 'number', minimum: 1, maximum: 9, default: 2 },
    role: { enum: ['admin', 'viewer'] },
    terms: { const: true },
  });
  expect(r.tagged('page.html')).toContain('data-fd-field="email"');
});

test('nested groups and form arrays', async () => {
  const r = await analyze(
    page(
      `<form [formGroup]="form" (ngSubmit)="save()">
  <fieldset formGroupName="contact"><input aria-label="Name" formControlName="name"></fieldset>
  <div formArrayName="travelers">@for (t of form.controls.travelers.controls; track $index; let i = $index) { <div [formGroupName]="i"><input aria-label="First name" formControlName="firstName"></div> }</div>
  <button>Continue</button>
</form>`,
      `private fb = inject(FormBuilder);
form = this.fb.group({ contact: this.fb.group({ name: ['', Validators.required] }), travelers: this.fb.array([this.newTraveler()]) });
newTraveler() { return this.fb.group({ firstName: ['', Validators.required] }); }
save() {}`,
    ),
  );
  const schema = r.manifest.actions.find((a) => a.kind === 'submit')!.inputSchema;
  expect(JSON.stringify(schema)).toContain('firstName');
  expect(JSON.stringify(schema)).toContain('name');
  expect(r.tagged('page.html')).toContain('data-fd-field="contact.name"');
  expect(r.tagged('page.html')).toContain(`[attr.data-fd-field]="'' + 'travelers' + '.' + (i) + '.' + 'firstName'"`);
});

test('fields filled from the record being edited are optional', async () => {
  const r = await analyze(
    page(
      `<form [formGroup]="form" (ngSubmit)="save()"><input aria-label="Name" formControlName="name"><button>Save user</button></form>`,
      `form = new FormGroup({ name: new FormControl('', Validators.required) });
ngOnInit() { this.form.patchValue({ name: this.user().name }); }
user = input.required<{ name: string }>();
save() {}`,
    ),
  );
  expect(r.tool('save_user')?.inputSchema.required ?? []).toEqual([]);
});

test('template-driven forms', async () => {
  const r = await analyze(
    page(`<form (ngSubmit)="find()"><label>City <input name="city" [(ngModel)]="city" required></label><button>Search stays</button></form>`, `city = ''; find() {}`),
  );
  const schema = r.tool('search_stays')!.inputSchema;
  expect(schema.properties).toHaveProperty('city');
  expect(schema.required).toEqual(['city']);
});

test('Angular Material controls', async () => {
  const r = await analyze(
    page(
      `<form [formGroup]="form" (ngSubmit)="save()">
  <mat-form-field><mat-label>Plan</mat-label><mat-select formControlName="plan"><mat-option value="basic">Basic</mat-option><mat-option value="pro">Pro</mat-option></mat-select></mat-form-field>
  <mat-checkbox formControlName="news">Newsletter</mat-checkbox>
  <button mat-flat-button>Save plan</button>
</form>
<mat-slide-toggle [checked]="dark()" (change)="dark.set($event.checked)">Dark mode</mat-slide-toggle>`,
      `form = new FormGroup({ plan: new FormControl('', Validators.required), news: new FormControl(false) }); dark = signal(false); save() {}`,
    ),
  );
  expect(r.tool('save_plan')?.inputSchema.properties).toMatchObject({ plan: { enum: ['Basic', 'Pro'] }, news: { type: 'boolean' } });
  expect(r.manifest.actions.some((a) => /dark_mode/.test(a.name))).toBe(true);
  expect(r.tagged('page.html')).toMatch(/<mat-slide-toggle data-fd-id/);
});

test('a form array is required only when its items need input', async () => {
  const r = await analyze(
    page(
      `<form [formGroup]="form" (ngSubmit)="save()">
<div formArrayName="seats">@for (s of form.controls.seats.controls; track s; let i = $index) { <div [formGroupName]="i"><input type="number" formControlName="count" /></div> }</div>
<div formArrayName="guests">@for (g of form.controls.guests.controls; track g; let i = $index) { <div [formGroupName]="i"><input formControlName="name" /></div> }</div>
<button type="submit">Save table</button></form>`,
      `fb = inject(FormBuilder);
form = this.fb.nonNullable.group({ seats: this.fb.array([this.fb.group({ count: [2, Validators.required] })]), guests: this.fb.array([this.fb.group({ name: ['', Validators.required] })]) }); save() {}`,
    ),
  );
  expect(r.tool('save_table')?.inputSchema.required).toEqual(['guests']);
});

test('swapping two fields does not count as prefilling them', async () => {
  const r = await analyze(
    page(
      `<form [formGroup]="form" (ngSubmit)="search()"><input formControlName="from" /><input formControlName="to" /><button type="button" (click)="swap()">Swap</button><button type="submit">Search flights</button></form>`,
      `form = inject(FormBuilder).nonNullable.group({ from: ['', Validators.required], to: ['', Validators.required] });
swap() { const { from, to } = this.form.getRawValue(); this.form.patchValue({ from: to, to: from }); } search() {}`,
    ),
  );
  expect(r.tool('search_flights')?.inputSchema.required).toEqual(['from', 'to']);
});
