import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, linkSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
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

function select(sql, local) {
  const args = [wrangler, 'd1', 'execute', 'aquawon-tma-attribution', '--config', 'wrangler.aquawon.jsonc',
    local ? '--local' : '--remote', '--json', '--command', sql];
  const output = execFileSync(process.execPath, args, {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [query] = JSON.parse(output);
  if (!query?.success || !Array.isArray(query.results)) throw new Error('D1 未返回查询结果。');
  return query.results;
}

function csvRow(row) {
  return [row.clicked_at, row.tgid, row.campaign_id, row.open_mode]
    .map(value => '"' + String(value ?? '').replaceAll('"', '""') + '"').join(',') + '\r\n';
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
  const destination = resolve(values.out);
  if (existsSync(destination)) throw new Error('输出文件已存在，请使用新的文件名。');
  let filter = `clicked_at >= '${start}' AND clicked_at < '${end}'`;
  if (values.mode) filter += ` AND open_mode = '${values.mode}'`;

  // D1 assigns each appended click a rowid. Fix the bounds and count in one
  // read, so new clicks cannot move later pages of this export.
  const [range] = select(`SELECT COUNT(*) AS total, MIN(rowid) AS first_id, MAX(rowid) AS last_id FROM ${table} WHERE ${filter}`, values.local);
  const temp = destination + '.' + randomUUID() + '.tmp';
  const fd = openSync(temp, 'wx', 0o600);
  let count = 0;
  try {
    try {
      writeFileSync(fd, 'clicked_at_utc,tgid,campaign_id,open_mode\r\n');
      let after = (range.first_id ?? 1) - 1;
      while (count < range.total) {
        const rows = select(`SELECT rowid AS seq, clicked_at, tgid, campaign_id, open_mode FROM ${table} NOT INDEXED
          WHERE rowid > ${after} AND rowid <= ${range.last_id} AND ${filter} ORDER BY rowid LIMIT 500`, values.local);
        if (!rows.length || rows.at(-1).seq <= after) break;
        writeFileSync(fd, rows.map(csvRow).join(''));
        after = rows.at(-1).seq;
        count += rows.length;
      }
    } finally {
      closeSync(fd);
    }
    if (count !== range.total) throw new Error(`应有 ${range.total} 条，实际读取 ${count} 条，请重新运行。`);
    linkSync(temp, destination);
  } finally {
    rmSync(temp, { force: true });
  }
  console.log(`已导出 ${count} 条点击至 ${destination}`);
}

try { main(); } catch (error) {
  console.error(error.code === 'EEXIST' ? '输出文件已存在，请使用新的文件名。' : error.message);
  process.exitCode = 1;
}
