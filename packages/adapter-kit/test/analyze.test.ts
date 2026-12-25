import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { analyzeApp, applyInjections, emitModule, toPosix, type TemplateNode } from '../src/compiler';

const root = toPosix(resolve('/app'));
const support = { framework: 'test', syntax: { key: (e: string) => `:data-fd-key="${e}"` }, noRoutes: 'No routes.' };

test('results are mapped back to the template they came from', async () => {
  const template = `<h1>Team</h1>\n<li v-for="m in members"><button @click="remove(m)">Remove</button></li>`;
  const at = (text: string) => template.indexOf(text);
  const roots: TemplateNode[] = [
    {
      type: 'for',
      list: 'members',
      item: 'm',
      key: { code: 'm.id', source: 'm().id' },
      children: [
        {
          type: 'element',
          tag: 'li',
          start: at('<li'),
          tagEnd: at('<li') + 3,
          attrs: [],
          children: [{ type: 'element', tag: 'button', start: at('<button'), tagEnd: at('<button') + 7, attrs: [{ name: 'onClick', code: '() => remove(m)' }], children: [{ type: 'text', text: 'Remove' }] }],
        },
      ],
    },
  ];
  const emitted = emitModule('', [{ name: 'Team', source: { file: `${root}/src/Team.tpl`, code: template }, exported: 'default', props: ['members'], body: 'function remove(m) {}', roots }]);
  const result = await analyzeApp(root, { virtual: [{ ...emitted, file: `${root}/src/Team.tpl.tsx`, source: `${root}/src/Team.tpl` }], plain: new Map(), routes: () => [] }, {}, support);

  const [remove] = result.manifest.actions;
  expect(remove).toMatchObject({ name: 'remove', source: { file: 'src/Team.tpl', line: 2 } });
  expect(result.diagnostics.map((d) => d.message)).toContain('No routes.');
  expect(applyInjections(template, `${root}/src/Team.tpl`, result.injections)!.code).toBe(
    `<h1>Team</h1>\n<li :data-fd-key="m().id" v-for="m in members"><button data-fd-id="${remove!.bindingId}" @click="remove(m)">Remove</button></li>`,
  );
});

test('text that looks like JSX is escaped', () => {
  const { code } = emitModule('', [{ name: 'A', source: { file: 'a', code: '' }, props: [], roots: [{ type: 'element', tag: 'p', attrs: [{ name: 'title', value: 'a "b"' }], children: [{ type: 'text', text: '1 < 2 {x}' }] }] }]);
  expect(code).toContain('<p title="a &quot;b&quot;">1 &lt; 2 &#123;x&#125;</p>');
});
