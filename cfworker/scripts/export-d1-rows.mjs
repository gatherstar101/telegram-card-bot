import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, linkSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));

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

export function exportRows({ table, columns, headers = columns, filter = '1', out, local }) {
  const destination = resolve(out);
  if (existsSync(destination)) throw new Error('输出文件已存在，请使用新的文件名。');
  // Both logs are append-only. Bound the export in a single read so records
  // arriving later cannot change the set being paged.
  const [range] = select(`SELECT COUNT(*) AS total, MIN(rowid) AS first_id, MAX(rowid) AS last_id FROM ${table} WHERE ${filter}`, local);
  const temp = destination + '.' + randomUUID() + '.tmp';
  const fd = openSync(temp, 'wx', 0o600);
  let count = 0;
  try {
    try {
      writeFileSync(fd, headers.join(',') + '\r\n');
      let after = (range.first_id ?? 1) - 1;
      while (count < range.total) {
        const rows = select(`SELECT rowid AS seq, ${columns.join(', ')} FROM ${table} NOT INDEXED
          WHERE rowid > ${after} AND rowid <= ${range.last_id} AND ${filter} ORDER BY rowid LIMIT 500`, local);
        if (!rows.length || rows.at(-1).seq <= after) break;
        const lines = rows.map(row => columns
          .map(column => '"' + String(row[column] ?? '').replaceAll('"', '""') + '"').join(','));
        writeFileSync(fd, lines.join('\r\n') + '\r\n');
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
  return { count, destination };
}
