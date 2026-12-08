import { parseArgs } from 'node:util';
import { exportRows } from './export-d1-rows.mjs';

const usage = 'node scripts/export-start-recipients.mjs --out aquawon-recipients.csv [--local]';

try {
  const { values } = parseArgs({ options: {
    out: { type: 'string' }, local: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log(usage);
  } else {
    if (!values.out) throw new Error(usage);
    const { count, destination } = exportRows({
      table: 'gs_mini_app_start_recipients', columns: ['chat_id'], out: values.out, local: values.local,
    });
    console.log(`已导出 ${count} 个私聊 chat_id 至 ${destination}`);
  }
} catch (error) {
  console.error(error.code === 'EEXIST' ? '输出文件已存在，请使用新的文件名。' : error.message);
  process.exitCode = 1;
}
