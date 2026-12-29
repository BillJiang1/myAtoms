import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const DEFAULTS = {
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  timeoutMs: 120000,
};

/**
 * LLM 配置存储。
 * - 启动时：.env / 环境变量 优先；否则读取 data/llm-config.json（上次运行时保存的值）
 * - 运行时：可通过 set() 修改并立即写入磁盘，重启后仍生效
 * - apiKey 从不通过公开接口明文返回，仅提供脱敏展示
 */
export class LLMConfig {
  constructor(filePath, env = process.env) {
    this.filePath = filePath;
    this.env = env;
    this.data = this._load();
  }

  _load() {
    const file = this._readFile();
    const envApiKey = this.env.LLM_API_KEY || '';
    return {
      apiKey: envApiKey || file.apiKey || '',
      baseUrl: this.env.LLM_BASE_URL || file.baseUrl || DEFAULTS.baseUrl,
      model: this.env.LLM_MODEL || file.model || DEFAULTS.model,
      timeoutMs: Number(this.env.LLM_TIMEOUT_MS || file.timeoutMs || DEFAULTS.timeoutMs),
    };
  }

  _readFile() {
    try {
      if (!existsSync(this.filePath)) return {};
      return JSON.parse(readFileSync(this.filePath, 'utf8'));
    } catch {
      return {};
    }
  }

  _persist() {
    try {
      mkdirSync(dirname(resolve(this.filePath)), { recursive: true });
      writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (err) {
      console.error('[config] 写入配置文件失败:', err?.message || err);
    }
  }

  /** 运行时更新。apiKey 传空字符串表示清空；不传则保留原值。 */
  set({ apiKey, baseUrl, model, timeoutMs } = {}) {
    if (typeof apiKey === 'string') this.data.apiKey = apiKey.trim();
    if (typeof baseUrl === 'string' && baseUrl.trim()) this.data.baseUrl = baseUrl.trim().replace(/\/+$/, '');
    if (typeof model === 'string' && model.trim()) this.data.model = model.trim();
    if (timeoutMs != null && Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0) {
      this.data.timeoutMs = Number(timeoutMs);
    }
    this._persist();
    return this.public();
  }

  /** 供生成器读取（内部使用，含明文 key） */
  get() {
    return { ...this.data };
  }

  hasKey() {
    return !!this.data.apiKey;
  }

  /** 对外展示用，key 脱敏 */
  public() {
    const key = this.data.apiKey;
    return {
      apiKey: key ? mask(key) : '',
      hasKey: !!key,
      baseUrl: this.data.baseUrl,
      model: this.data.model,
      timeoutMs: this.data.timeoutMs,
    };
  }
}

function mask(key) {
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 4)}••••••••${key.slice(-4)}`;
}
