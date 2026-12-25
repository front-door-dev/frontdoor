/// <reference types="@front-door/angular/client" />
import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { provideFrontdoor } from '@front-door/angular';
import manifest from 'virtual:frontdoor/manifest';
import { App } from './app/app';
import { routes } from './app/routes';

void bootstrapApplication(App, { providers: [provideRouter(routes), provideFrontdoor({ manifest })] });
