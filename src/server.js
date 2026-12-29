import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, createRepo } from './db.js';
import { createProvider } from './llm.js';
import { createApp } from './app.js';
import { LLMConfig } from './config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

/** 极简 .env 读取（避免额外依赖） */
function loadEnv() {
  const file = join(ROOT, '.env');
  if (!existsSync(file)) return;
  const text = readFileSync(file, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i <= 0) continue;
    const key = t.slice(0, i).trim();
    let val = t.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

loadEnv();

const port = Number(process.env.PORT || 3000);
const dbFile = process.env.DB_FILE || join(ROOT, 'data', 'demo.db');

const db = openDb(dbFile);
const repo = createRepo(db);
const config = new LLMConfig(process.env.CONFIG_FILE || join(ROOT, 'data', 'llm-config.json'));
const provider = createProvider(config);
const app = createApp({ repo, provider, config });

app.listen(port, () => {
  console.log(`\n  AI Site Builder Demo\n  → http://localhost:${port}\n  生成器: ${provider.name()}\n  数据库: ${dbFile}\n  配置文件: ${config.filePath}\n`);
});
