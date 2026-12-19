import _traverse from '@babel/traverse';
import _generate from '@babel/generator';

type TraverseFn = typeof _traverse;
type GenerateFn = typeof _generate;

/** @babel/traverse ships CJS; normalize the default export under ESM interop. */
export const traverse: TraverseFn = ((_traverse as unknown as { default?: TraverseFn }).default ?? _traverse) as TraverseFn;
export const generate: GenerateFn = ((_generate as unknown as { default?: GenerateFn }).default ?? _generate) as GenerateFn;
