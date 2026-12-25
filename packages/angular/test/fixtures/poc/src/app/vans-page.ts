import { Component, signal } from '@angular/core';

@Component({ selector: 'app-vans-page', templateUrl: './vans-page.html' })
export class VansPage {
  readonly vans = [
    { id: 'v1', name: 'Sprinter' },
    { id: 'v2', name: 'Transit' },
  ];
  readonly booked = signal<string | null>(null);

  book(id: string) {
    this.booked.set(id);
  }
}
