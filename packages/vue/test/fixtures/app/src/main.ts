import { createApp } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';
import manifest from 'virtual:frontdoor/manifest';
import { createFrontdoor } from '../../../../src';
import Home from './Home.vue';
import App from './App.vue';

const router = createRouter({ history: createWebHistory(), routes: [{ path: '/', component: Home }] });
createApp(App).use(router).use(createFrontdoor({ manifest })).mount('#app');
