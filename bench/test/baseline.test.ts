import { describe, expect, it } from 'vitest';
import { cleanHtml, scrapingTools } from '../src/baseline-host';

describe('baseline scraping agent', () => {
  it('cleanHtml keeps the DOM an agent would read but drops scripts, styles, svg and comments', () => {
    const html = `<div class="a"><script>evil()</script><style>.a{}</style><!-- c --><svg><path d="M0"/></svg>
      <h1>Find  flights</h1>\n\n   <button type="submit">Search</button></div>`;
    const out = cleanHtml(html);
    expect(out).toBe('<div class="a"> <h1>Find flights</h1> <button type="submit">Search</button></div>');
  });

  it('offers generic browser tools only', () => {
    const tools = scrapingTools('html');
    expect(tools.map((t) => t.name)).toEqual(['read_page', 'click', 'fill', 'select_option']);
    expect(scrapingTools('aria')[0]!.description).toMatch(/accessibility/i);
    for (const t of tools.slice(1)) expect(t.input_schema.required).toContain('role');
  });
});
