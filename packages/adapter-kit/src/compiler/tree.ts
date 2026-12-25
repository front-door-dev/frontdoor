/**
 * A framework-neutral template tree. Each adapter converts its own template AST
 * (Angular, Vue, Svelte) into this, and `emitModule` turns it into a virtual JSX
 * module that `@front-door/compiler` can analyze. Virtual modules are only ever
 * analyzed, never executed.
 */
export type TemplateNode = ElementNode | TextNode | ExpressionNode | IfNode | ForNode;

export interface ElementNode {
  type: 'element';
  /** Tag to emit: a DOM tag, or the local name of a component. */
  tag: string;
  /** Tag as the author wrote it, for coverage reports. Defaults to `tag`. */
  written?: string;
  /** Offset of the element in its source file. */
  start?: number;
  /** Offset right after the tag name, where attributes are injected. Omit for elements that must not be tagged. */
  tagEnd?: number;
  attrs: TemplateAttr[];
  children: TemplateNode[];
}

/** A static attribute (`value: true` for a bare one), an expression (`code`), or a spread. */
export type TemplateAttr = { name: string; value: string | true } | { name: string; code: string } | { spread: string };

export interface TextNode {
  type: 'text';
  text: string;
}

export interface ExpressionNode {
  type: 'expression';
  code: string;
}

export interface IfNode {
  type: 'if';
  /** In order; a branch without `test` is the `else`. */
  branches: { test?: string; children: TemplateNode[] }[];
}

export interface ForNode {
  type: 'for';
  list: string;
  /** Item binding: an identifier or a destructuring pattern. */
  item: string;
  index?: string;
  key?: { code: string; /** The same expression in the template's own syntax. */ source: string };
  children: TemplateNode[];
}

export interface VirtualComponent {
  name: string;
  /** The file its template is written in. */
  source: { file: string; code: string };
  exported?: 'default' | 'named' | false;
  /** Props, as destructuring entries: `offer` or `label: text`. */
  props: string[];
  /** Local name for the remaining attributes (Vue `$attrs`, Svelte `...rest`). */
  rest?: string;
  /** Statements at the top of the component function. */
  body?: string;
  roots: TemplateNode[];
}

/** Links an emitted element to where it came from. */
export interface ElementMark {
  /** In the virtual module. */
  tagEnd: number;
  line: number;
  column: number;
  /** In the source file. */
  source: { file: string; tagEnd?: number; line: number; column: number };
  written: string;
  /** It carries its component's own attributes, so it stands for whatever the component is used for. */
  forwards?: boolean;
}

export interface EmittedModule {
  code: string;
  marks: ElementMark[];
  /** Virtual key expression → the expression in the template's syntax. */
  keys: Map<string, string>;
}

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\{/g, '&#123;').replace(/\}/g, '&#125;');
const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const JSX_NAME = /^[A-Za-z_$][\w$-]*(:[A-Za-z_$][\w$-]*)?$/;
/** HTML attributes the JSX analysis knows by their DOM property name. */
const RENAMED: Record<string, string> = { for: 'htmlFor', minlength: 'minLength', maxlength: 'maxLength', readonly: 'readOnly' };

/** Offsets → 1-based lines and 0-based columns, like Babel's locations. */
export function lineIndex(code: string): (offset: number) => { line: number; column: number } {
  const starts = [0];
  for (let i = code.indexOf('\n'); i !== -1; i = code.indexOf('\n', i + 1)) starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - starts[lo]! };
  };
}

const isBlank = (n: TemplateNode) => n.type === 'text' && !n.text.trim();
/** Text and interpolations as one string expression, if that is all there is: `Save`, `Pay ${total}`. */
function asString(nodes: TemplateNode[]): string | undefined {
  if (!nodes.some((n) => n.type === 'text' && n.text.trim()) || !nodes.every((n) => n.type === 'text' || n.type === 'expression')) return undefined;
  const squeeze = (s: string) => s.replace(/\s+/g, ' ');
  if (nodes.every((n) => n.type === 'text')) return JSON.stringify(squeeze(nodes.map((n) => (n as TextNode).text).join('')).trim());
  const parts = nodes.map((n) => (n.type === 'expression' ? `\${${n.code}}` : squeeze((n as TextNode).text).replace(/[`\\]|\$\{/g, '\\$&')));
  return `\`${parts.join('').trim()}\``;
}

class Emitter {
  code = '';
  readonly keys = new Map<string, string>();
  readonly elements: { start: number; tagEnd: number; node: ElementNode; from: VirtualComponent }[] = [];
  from!: VirtualComponent;

  add(s: string) {
    this.code += s;
  }

  nodes(nodes: TemplateNode[]) {
    for (const n of nodes) this.node(n);
  }

  /** Children as one JSX expression: a lone element as is, anything else in a fragment. */
  group(nodes: TemplateNode[], key?: string) {
    const real = nodes.filter((n) => !isBlank(n));
    if (real.length === 1 && real[0]!.type === 'element') return this.element(real[0]!, key);
    this.add(key === undefined ? '<>' : `<Fragment key={${key}}>`);
    this.nodes(nodes);
    this.add(key === undefined ? '</>' : '</Fragment>');
  }

  node(n: TemplateNode) {
    switch (n.type) {
      case 'text':
        return this.add(escapeText(n.text));
      case 'expression':
        return this.add(`{${n.code}}`);
      case 'element':
        return this.element(n);
      case 'if':
        return this.conditional(n);
      case 'for': {
        if (n.key) this.keys.set(n.key.code, n.key.source);
        this.add(`{(${n.list}).map((${n.item}${n.index ? `, ${n.index}` : ''}) => (`);
        this.group(n.children, n.key?.code);
        return this.add('))}');
      }
    }
  }

  private branch(children: TemplateNode[]) {
    // Text-only branches stay strings, so `busy ? 'Saving…' : 'Save'` reads the same as in JSX.
    const text = asString(children);
    if (text !== undefined) this.add(text);
    else this.group(children);
  }

  private conditional(n: IfNode) {
    this.add('{');
    n.branches.forEach((b, i) => {
      const last = i === n.branches.length - 1;
      if (b.test !== undefined) this.add(`(${b.test}) ${n.branches.length === 1 ? '&&' : '?'} `);
      this.branch(b.children);
      if (!last) this.add(' : ');
      else if (b.test !== undefined && n.branches.length > 1) this.add(' : null');
    });
    this.add('}');
  }

  element(n: ElementNode, key?: string) {
    const start = this.code.length;
    this.add(`<${n.tag}`);
    this.elements.push({ start, tagEnd: this.code.length, node: n, from: this.from });
    if (key !== undefined) this.add(` key={${key}}`);
    const seen = new Set<string>(key !== undefined ? ['key'] : []);
    for (const a of n.attrs) {
      if ('spread' in a) {
        this.add(` {...${a.spread}}`);
        continue;
      }
      const name = RENAMED[a.name] ?? a.name;
      if (!JSX_NAME.test(name) || seen.has(name)) continue;
      seen.add(name);
      if ('code' in a) this.add(` ${name}={${a.code}}`);
      else this.add(a.value === true ? ` ${name}` : ` ${name}="${escapeAttr(a.value)}"`);
    }
    if (n.children.length === 0) return this.add(' />');
    this.add('>');
    this.nodes(n.children);
    this.add(`</${n.tag}>`);
  }
}

/** Turn components into one JSX module, remembering where every element came from. */
export function emitModule(head: string, components: VirtualComponent[]): EmittedModule {
  const e = new Emitter();
  e.add(head.endsWith('\n') || !head ? head : `${head}\n`);
  for (const c of components) {
    e.from = c;
    const props = [...c.props, ...(c.rest ? [`...${c.rest}`] : [])];
    e.add(`${c.exported === 'default' ? 'export default ' : c.exported === 'named' ? 'export ' : ''}function ${c.name}({ ${props.join(', ')} }) {\n`);
    if (c.body) e.add(`${c.body}\n`);
    e.add('return (');
    if (c.roots.some((r) => !isBlank(r))) e.group(c.roots);
    else e.add('null');
    e.add(');\n}\n');
  }
  const virtualAt = lineIndex(e.code);
  const indexes = new Map<string, ReturnType<typeof lineIndex>>();
  for (const { source } of components) if (!indexes.has(source.file)) indexes.set(source.file, lineIndex(source.code));
  const marks = e.elements
    .filter(({ node }) => node.start !== undefined)
    .map(({ start, tagEnd, node, from }): ElementMark => ({
      tagEnd,
      ...virtualAt(start),
      source: { file: from.source.file, ...(node.tagEnd !== undefined ? { tagEnd: node.tagEnd } : {}), ...indexes.get(from.source.file)!(node.start!) },
      written: node.written ?? node.tag,
      ...(from.rest !== undefined && node.attrs.some((a) => 'spread' in a && a.spread === from.rest) ? { forwards: true } : {}),
    }));
  return { code: e.code, marks, keys: e.keys };
}
