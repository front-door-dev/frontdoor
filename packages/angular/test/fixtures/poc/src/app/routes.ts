import type { Routes } from '@angular/router';
import { VansPage } from './vans-page';

export const routes: Routes = [
  { path: '', component: VansPage },
  { path: 'contact', loadComponent: () => import('./contact-page').then((m) => m.ContactPage) },
];
