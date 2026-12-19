import { describe, expect, it } from 'vitest';
import { estimateTokens, meter } from '../src/meter';
import { summarize, renderMarkdown, renderSvg, type RunRecord } from '../src/report';

describe('meter', () => {
  it('estimates the input of every request the loop sends (chars/4 of system+tools+messages)', async () => {
    const params = { model: 'm', max_tokens: 1, system: 'abcd', tools: [], messages: [{ role: 'user' as const, content: 'x'.repeat(36) }] };
    const n = estimateTokens(params);
    expect(n).toBe(Math.ceil(JSON.stringify({ system: params.system, tools: params.tools, messages: params.messages }).length / 4));
    const m = meter(async () => ({ usage: { input_tokens: 1, output_tokens: 2 } }) as never);
    await m.create(params as never);
    await m.create(params as never);
    expect(m.estimatedInput).toBe(2 * n);
    expect(m.requests).toBe(2);
  });
});

const run = (arm: string, task: string, input: number, ok = true, ms = 1000): RunRecord => ({
  arm, task, success: ok, turns: 5, ms, tokens: { input, output: 100, cacheRead: 0, cacheWrite: 0 }, estimated: true,
});

describe('report', () => {
  const runs = [
    run('frontdoor', 'a', 1000), run('frontdoor', 'a', 3000), run('frontdoor', 'b', 2000, true, 3000),
    run('baseline-html', 'a', 30000), run('baseline-html', 'b', 20000, false),
  ];

  it('summarizes per arm with medians, success rate and ratio to frontdoor', () => {
    const s = summarize(runs);
    expect(s.find((a) => a.arm === 'frontdoor')).toMatchObject({ runs: 3, successRate: 1, medianInput: 2000, medianTotal: 2100, medianMs: 1000, ratio: 1 });
    expect(s.find((a) => a.arm === 'baseline-html')).toMatchObject({ runs: 2, successRate: 0.5, medianInput: 25000, ratio: 25100 / 2100 });
  });

  it('renders markdown with the headline ratio and the chart', () => {
    const md = renderMarkdown(summarize(runs), { mode: 'scripted', date: '2026-12-18', model: 'scripted' });
    expect(md).toContain('| frontdoor | 3 | 100% |');
    expect(md).toMatch(/baseline-html.*12\.0×/);
    expect(md).toContain('![Median tokens per task](report.svg)');
    expect(md).toMatch(/estimated/i);
    const svg = renderSvg(summarize(runs));
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('frontdoor');
    expect(svg).toContain('25,100');
  });
});
