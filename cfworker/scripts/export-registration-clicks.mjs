import { parseArgs } from 'node:util';
import { exportRows } from './export-d1-rows.mjs';

const table = 'gs_mini_app_registration_clicks';
const usage = 'node scripts/export-registration-clicks.mjs --from 2026-12-07T00:00:00Z --to 2026-12-08T00:00:00Z --out clicks.csv [--mode tma|browser]';

function utcBoundary(input) {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?Z?)?$/.exec(input ?? '');
  if (!match) throw new Error('请输入 UTC+0 日期或时间，例如 2026-12-07 或 2026-12-07T12:30:00Z。');
  const iso = match[1] + 'T' + (match[2] ?? '00:00') + ':' + (match[3] ?? '00') + '.' + (match[4] ?? '').padEnd(3, '0') + 'Z';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== iso) throw new Error('日期或时间无效。');
  return iso;
}

function main() {
  const { values } = parseArgs({ options: {
    from: { type: 'string' }, to: { type: 'string' }, out: { type: 'string' },
    mode: { type: 'string' }, local: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) { console.log(usage); return; }
  if (!values.from || !values.to || !values.out) throw new Error(usage);
  const start = utcBoundary(values.from);
  const end = utcBoundary(values.to);
  if (start >= end) throw new Error('结束时间应晚于开始时间。');
  if (values.mode !== undefined && !['tma', 'browser'].includes(values.mode)) throw new Error('--mode 可选 tma 或 browser。');
  let filter = `clicked_at >= '${start}' AND clicked_at < '${end}'`;
  if (values.mode) filter += ` AND open_mode = '${values.mode}'`;

  const { count, destination } = exportRows({
    table, filter, out: values.out, local: values.local,
    columns: ['clicked_at', 'tgid', 'campaign_id', 'open_mode'],
    headers: ['clicked_at_utc', 'tgid', 'campaign_id', 'open_mode'],
  });
  console.log(`已导出 ${count} 条点击至 ${destination}`);
}

try { main(); } catch (error) {
  console.error(error.code === 'EEXIST' ? '输出文件已存在，请使用新的文件名。' : error.message);
  process.exitCode = 1;
}
