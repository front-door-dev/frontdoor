import { sveltekit } from '@sveltejs/kit/vite';
import { frontdoor } from '@front-door/sveltekit/vite';

export default { plugins: [sveltekit(), frontdoor({ failOnUncovered: true })], logLevel: 'error' };
