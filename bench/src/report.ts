export interface RunRecord {
  arm: string;
  task: string;
  success: boolean;
  turns: number;
  ms: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** true when tokens are chars/4 estimates from a scripted run. */
  estimated: boolean;
}

export interface ArmSummary {
  arm: string;
  runs: number;
  successRate: number;
  medianTurns: number;
  medianInput: number;
  medianTotal: number;
  medianMs: number;
  /** medianTotal / frontdoor's medianTotal. */
  ratio: number;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length === 0 ? 0 : s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};
const total = (r: RunRecord) => r.tokens.input + r.tokens.output + r.tokens.cacheRead + r.tokens.cacheWrite;

export function summarize(runs: RunRecord[], reference = 'frontdoor'): ArmSummary[] {
  const arms = [...new Set(runs.map((r) => r.arm))];
  const rows = arms.map((arm) => {
    const rs = runs.filter((r) => r.arm === arm);
    return {
      arm,
      runs: rs.length,
      successRate: rs.filter((r) => r.success).length / rs.length,
      medianTurns: median(rs.map((r) => r.turns)),
      medianInput: median(rs.map((r) => r.tokens.input + r.tokens.cacheRead + r.tokens.cacheWrite)),
      medianTotal: median(rs.map(total)),
      medianMs: median(rs.map((r) => r.ms)),
      ratio: 1,
    };
  });
  const ref = rows.find((r) => r.arm === reference)?.medianTotal;
  for (const r of rows) r.ratio = ref ? r.medianTotal / ref : NaN;
  return rows;
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

export interface ReportMeta {
  mode: 'scripted' | 'live';
  date: string;
  model: string;
  tasks?: string[];
}

export function renderMarkdown(rows: ArmSummary[], meta: ReportMeta): string {
  const live = meta.mode === 'live';
  const lines = [
    '# Frontdoor benchmark',
    '',
    `${meta.date} · mode: **${meta.mode}** · model: \`${meta.model}\``,
    '',
    meta.mode === 'scripted'
      ? '> Scripted trajectories (the same steps a competent agent takes), tokens **estimated** as chars/4 of every request the agent loop sends, with no prompt-cache discount. Reproducible and free; run `live` mode for real API usage.'
      : '> Live runs against the Claude API; tokens are the API-reported usage (input + output + cache read/write).',
    '',
    // Wall-clock time only means something with a real model in the loop.
    `| Agent | Runs | Success | Median turns | Median input tokens | Median total tokens |${live ? ' Median time |' : ''} vs Frontdoor |`,
    `| --- | --- | --- | --- | --- | --- |${live ? ' --- |' : ''} --- |`,
    ...rows.map(
      (r) =>
        `| ${r.arm} | ${r.runs} | ${Math.round(r.successRate * 100)}% | ${r.medianTurns} | ${fmt(r.medianInput)} | ${fmt(r.medianTotal)} |${live ? ` ${(r.medianMs / 1000).toFixed(1)}s |` : ''} ${r.ratio.toFixed(1)}× |`,
    ),
    '',
    '![Median tokens per task](report.svg)',
    '',
  ];
  if (meta.tasks?.length) lines.push('## Tasks', '', ...meta.tasks.map((t) => `- ${t}`), '');
  return lines.join('\n');
}

export function renderSvg(rows: ArmSummary[]): string {
  const w = 640, bar = 28, gap = 14, left = 130, right = 90;
  const h = rows.length * (bar + gap) + gap + 24;
  const max = Math.max(...rows.map((r) => r.medianTotal), 1);
  const scale = (w - left - right) / max;
  const bars = rows
    .map((r, i) => {
      const y = 24 + gap + i * (bar + gap);
      const color = r.arm === 'frontdoor' ? '#2563eb' : '#9ca3af';
      return (
        `<text x="${left - 8}" y="${y + bar / 2 + 4}" text-anchor="end">${r.arm}</text>` +
        `<rect x="${left}" y="${y}" width="${Math.max(1, r.medianTotal * scale).toFixed(1)}" height="${bar}" rx="3" fill="${color}"/>` +
        `<text x="${left + r.medianTotal * scale + 6}" y="${y + bar / 2 + 4}">${fmt(r.medianTotal)}</text>`
      );
    })
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="system-ui, sans-serif" font-size="13" fill="#111827">` +
    `<rect width="100%" height="100%" fill="#ffffff"/>` +
    `<text x="${left}" y="16" font-weight="600">Median tokens per booking task</text>${bars}</svg>\n`
  );
}
