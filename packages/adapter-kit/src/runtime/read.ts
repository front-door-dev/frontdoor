import { isSensitiveFieldName } from './guardrails';

export interface ReadOptions {
  /** Optional heading text (case-insensitive match) to read only that section. */
  section?: string;
  /** Maximum characters returned. Default 4000. */
  maxChars?: number;
}

interface SectionBlock {
  level: number;
  heading?: string;
  lines: string[];
}

const SKIP_SELECTOR =
  'nav, script, style, noscript, template, svg, [role="navigation"], [role="banner"], [role="contentinfo"], [hidden], [aria-hidden="true"], [data-frontdoor-ignore]';

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

function isSiteChrome(el: Element): boolean {
  if (el.matches(SKIP_SELECTOR)) return true;
  if (el.matches('header, footer')) {
    return !el.parentElement?.closest('main, article, section, [role="main"], [role="dialog"], [role="alertdialog"], dialog');
  }
  return false;
}

function isSkipped(el: Element): boolean {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    if (isSiteChrome(cur)) return true;
  }
  return false;
}

function isSensitiveControl(el: Element): boolean {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
  if (el instanceof HTMLInputElement && el.type === 'password') return true;
  const attrs = [el.name, el.id, el.getAttribute('autocomplete') ?? '', el.getAttribute('aria-label') ?? ''];
  return attrs.some((a) => a && isSensitiveFieldName(a));
}

function inlineText(root: Element): string {
  const parts: string[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      if (n.nodeType === Node.ELEMENT_NODE) {
        const el = n as Element;
        if (isSiteChrome(el) || isSensitiveControl(el)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_SKIP;
      }
      const parent = n.parentElement;
      if (!parent || isSkipped(parent) || isSensitiveControl(parent)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.nodeValue ?? '';
    if (t.trim()) parts.push(t);
  }
  return norm(parts.join(' '));
}

function collectRoots(doc: Document): Element[] {
  const roots: Element[] = [];
  const dialogs = [...doc.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')].filter((d) => !isSkipped(d));
  roots.push(...dialogs);
  const main = [...doc.querySelectorAll('main, [role="main"]')].find((m) => !isSkipped(m) && !dialogs.some((d) => d.contains(m)));
  if (main) {
    roots.push(main);
  } else if (doc.body && !dialogs.includes(doc.body)) {
    roots.push(doc.body);
  }
  return roots;
}

/**
 * Extract the page's main readable content as compact structured text
 * (headings, paragraphs, lists, tables, definition lists, open dialogs),
 * omitting navigation/chrome, ignored subtrees, and sensitive field values.
 */
export function readPage(doc: Document = document, options: ReadOptions = {}): string {
  const maxChars = Math.max(200, Math.min(options.maxChars ?? 4000, 20000));
  const roots = collectRoots(doc);
  const sections: SectionBlock[] = [{ level: 0, lines: [] }];
  const emitted = new WeakSet<Element>();

  const pushLine = (line: string) => {
    const clean = norm(line);
    if (!clean) return;
    const cur = sections[sections.length - 1]!;
    if (cur.lines[cur.lines.length - 1] !== clean) cur.lines.push(clean);
  };

  const markSubtree = (el: Element) => {
    emitted.add(el);
    for (const child of el.querySelectorAll('*')) emitted.add(child);
  };

  for (const root of roots) {
    if (root.matches('[role="dialog"], [role="alertdialog"], dialog[open]')) {
      const labelId = root.getAttribute('aria-labelledby');
      const titleEl = labelId ? doc.getElementById(labelId) : null;
      const dialogTitle = norm(root.getAttribute('aria-label') ?? (titleEl && !root.contains(titleEl) ? titleEl.textContent ?? '' : ''));
      if (dialogTitle) sections.push({ level: 2, heading: dialogTitle, lines: [`## ${dialogTitle}`] });
    }

    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (n) => {
        const el = n as Element;
        if (isSiteChrome(el) || isSensitiveControl(el)) return NodeFilter.FILTER_REJECT;
        if (emitted.has(el)) return NodeFilter.FILTER_REJECT;
        // Avoid reading a dialog twice when it is nested inside <main> or <body>.
        if (el !== root && el.matches('[role="dialog"], [role="alertdialog"], dialog[open]') && roots.includes(el)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n as Element;
      if (emitted.has(el)) continue;
      const tag = el.tagName.toLowerCase();

      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        const text = inlineText(el);
        markSubtree(el);
        if (text) sections.push({ level, heading: text, lines: [`${'#'.repeat(level)} ${text}`] });
        continue;
      }

      if (tag === 'table') {
        for (const tr of el.querySelectorAll('tr')) {
          if (isSkipped(tr)) continue;
          const cells = [...tr.querySelectorAll(':scope > th, :scope > td')].map((c) => inlineText(c)).filter(Boolean);
          if (cells.length) pushLine(cells.join(' | '));
        }
        markSubtree(el);
        continue;
      }

      if (tag === 'dl') {
        let pendingTerm = '';
        for (const child of el.querySelectorAll('dt, dd')) {
          if (isSkipped(child)) continue;
          const t = inlineText(child);
          if (child.tagName.toLowerCase() === 'dt') {
            if (pendingTerm) pushLine(pendingTerm);
            pendingTerm = t;
          } else if (t) {
            pushLine(pendingTerm ? `${pendingTerm}: ${t}` : t);
            pendingTerm = '';
          }
        }
        if (pendingTerm) pushLine(pendingTerm);
        markSubtree(el);
        continue;
      }

      if (tag === 'li') {
        // If this <li> has nested lists, capture only its direct text before walking children.
        const nested = el.querySelector('ul, ol');
        if (!nested) {
          const t = inlineText(el);
          if (t) pushLine(`- ${t}`);
          markSubtree(el);
        }
        continue;
      }

      if (tag === 'p' || tag === 'blockquote' || tag === 'pre' || tag === 'summary' || tag === 'figcaption') {
        const t = inlineText(el);
        if (t) pushLine(t);
        markSubtree(el);
        continue;
      }
    }

    // Fallback for plain text inside divs/spans not wrapped in semantic <p>/<li>/<table>/<dl>.
    const textWalker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        const p = n.parentElement;
        if (!p || isSkipped(p) || isSensitiveControl(p)) return NodeFilter.FILTER_REJECT;
        for (let cur: Element | null = p; cur && cur !== root.parentElement; cur = cur.parentElement) {
          if (emitted.has(cur)) return NodeFilter.FILTER_REJECT;
        }
        if (p.closest('button, select, option, [role="button"], [role="tablist"]')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const looseByBlock = new Map<Element, string[]>();
    for (let tn = textWalker.nextNode(); tn; tn = textWalker.nextNode()) {
      const raw = (tn.nodeValue ?? '').trim();
      if (!raw) continue;
      const block = tn.parentElement!.closest('div, section, article, aside, main, body') ?? root;
      const list = looseByBlock.get(block) ?? [];
      list.push(raw);
      looseByBlock.set(block, list);
    }
    for (const parts of looseByBlock.values()) {
      pushLine(parts.join(' '));
    }
  }

  let chosen = sections;
  if (options.section && options.section.trim()) {
    const query = norm(options.section).toLowerCase();
    const startIdx = sections.findIndex((s) => s.heading && s.heading.toLowerCase().includes(query));
    if (startIdx === -1) {
      const available = sections.map((s) => s.heading).filter((h): h is string => !!h);
      return `No section matching "${options.section}". Available sections: ${available.length ? available.join(', ') : 'none'}.`;
    }
    const baseLevel = sections[startIdx]!.level;
    let endIdx = sections.length;
    for (let i = startIdx + 1; i < sections.length; i++) {
      const lvl = sections[i]!.level;
      if (lvl > 0 && lvl <= baseLevel) {
        endIdx = i;
        break;
      }
    }
    chosen = sections.slice(startIdx, endIdx);
  }

  const out = chosen
    .flatMap((s) => s.lines)
    .join('\n')
    .trim();
  if (out.length <= maxChars) return out;
  return `${out.slice(0, maxChars - 1).trimEnd()}…`;
}
