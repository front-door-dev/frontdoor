import { Component } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink],
  template: `
    <nav><a routerLink="/">Vans</a> <a routerLink="/contact">Contact</a></nav>
    <main><router-outlet /></main>
  `,
})
export class App {}
