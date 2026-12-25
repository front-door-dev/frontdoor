import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

@Component({
  selector: 'app-contact-page',
  imports: [ReactiveFormsModule],
  template: `
    <h1>Contact us</h1>
    <form [formGroup]="form" (ngSubmit)="save()">
      <label>Email <input type="email" formControlName="email" /></label>
      <label>Seats <input type="number" formControlName="seats" /></label>
      <button type="submit">Request a call</button>
    </form>
    @if (sent()) {
      <p role="status">Thanks, {{ sent() }}</p>
    }
  `,
})
export class ContactPage {
  private readonly fb = inject(FormBuilder);
  readonly sent = signal('');
  readonly form = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    seats: [2, [Validators.min(1), Validators.max(9)]],
  });

  save() {
    if (this.form.invalid) return;
    this.sent.set(this.form.getRawValue().email);
  }
}
