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

- **Today:** React + Vite (`@front-door/vite`), with React Router, React Hook Form + Zod, and JSX handlers.
- **Candidates**, in order of demand to validate with design partners:
  1. Next.js App Router
  2. Vue + Vite
  3. SvelteKit

  A runtime adapter (the equivalent of `@front-door/react`) is needed per UI framework.
