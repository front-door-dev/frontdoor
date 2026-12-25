# Framework adapters

The compiler is split in two:

- **Framework-neutral core:** the IR, the emitters and validation.
- **Adapters:** one per framework and toolchain. They extract IR from source.

The contract is `FrameworkAdapter` in `@front-door/core` ([ADR 0002](../../adr/0002-framework-adapter-contract.md)).

```ts
interface FrameworkAdapter {
  name: string;       // e.g. 'react-vite'
  framework: string;  // written to manifest.app.framework
  test(file: string): boolean;
  extract(file: SourceFile, ctx: AdapterContext): ExtractResult | Promise<ExtractResult>;
}
```

- **Today:** React with Vite (`@front-door/vite`), Next.js (`@front-door/next`), or Webpack, Rspack, Rsbuild and esbuild (`@front-door/unplugin`). The [support matrix](../../support.md) lists the routers, form libraries and UI kits.
- **Also today**, on `@front-door/adapter-kit`: Angular (`@front-door/angular`), Vue 3 (`@front-door/vue`), Nuxt (`@front-door/nuxt`) and SvelteKit (`@front-door/sveltekit`).

A runtime adapter (the equivalent of `@front-door/react`) is needed per UI framework.
