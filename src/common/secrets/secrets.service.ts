import * as fs from 'node:fs';
import * as path from 'node:path';

export interface SecretOptions {
  required?: boolean;
  allowEnvFallback?: boolean;
}

interface SecretCacheEntry {
  value: string;
  loadedAt: number;
}

export class SecretsService {
  private readonly cache = new Map<string, SecretCacheEntry>();
  private readonly secretsDir: string;
  private readonly isProduction: boolean;

  constructor() {
    this.secretsDir = process.env.SECRETS_DIR ?? '/run/secrets';
    this.isProduction = process.env.NODE_ENV === 'production';
    this.validateDir();
  }

  private validateDir(): void {
    try {
      const stat = fs.statSync(this.secretsDir);
      if (!stat.isDirectory()) {
        if (this.isProduction) {
          console.error(`SECRETS_DIR ${this.secretsDir} is not a directory`);
          throw new Error(`SECRETS_DIR ${this.secretsDir} is not a directory`);
        }
        console.warn(`SECRETS_DIR ${this.secretsDir} is not a directory`);
      }
    } catch {
      if (this.isProduction) {
        console.error(`SECRETS_DIR ${this.secretsDir} not accessible`);
        throw new Error(`SECRETS_DIR ${this.secretsDir} not accessible`);
      }
      console.warn(
        `SECRETS_DIR ${this.secretsDir} not accessible; env fallback allowed`,
      );
    }
  }

  destroy(): void {
    this.cache.clear();
  }

  private resolveSecretPath(name: string): string {
    const candidate = path.isAbsolute(name)
      ? name
      : path.join(this.secretsDir, name);
    const resolved = path.resolve(candidate);
    const resolvedDir = path.resolve(this.secretsDir);
    if (
      resolved !== resolvedDir &&
      !resolved.startsWith(resolvedDir + path.sep)
    ) {
      throw new Error('Invalid secret path');
    }
    return resolved;
  }

  private readFileSecret(filePath: string): string | null {
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      return content.replace(/[\r\n]+$/, '');
    } catch {
      return null;
    }
  }

  getSecret(name: string, options: SecretOptions = {}): string | undefined {
    const { required = true, allowEnvFallback = false } = options;

    const cached = this.cache.get(name);
    if (cached) {
      return cached.value;
    }

    let value: string | null = null;
    try {
      const filePath = this.resolveSecretPath(process.env[name] ?? name);
      value = this.readFileSecret(filePath);
    } catch (err) {
      if (err instanceof Error && err.message === 'Invalid secret path') {
        throw new Error('Invalid secret path');
      }
      value = null;
    }

    if (
      value === null &&
      allowEnvFallback &&
      !this.isProduction &&
      !name.endsWith('_FILE')
    ) {
      const envValue = process.env[name];
      if (envValue) {
        value = envValue;
      }
    }

    if (value === null) {
      if (required) {
        throw new Error(`Secret not found: ${name}`);
      }
      return undefined;
    }

    this.cache.set(name, { value, loadedAt: Date.now() });
    return value;
  }

  getOptionalSecret(name: string): string | undefined {
    try {
      return this.getSecret(name, { required: false });
    } catch {
      return undefined;
    }
  }

  getDbPassword(): string {
    const value = this.getSecret('DB_PASSWORD_FILE', {
      required: true,
      allowEnvFallback: !this.isProduction,
    });
    if (value === undefined) {
      throw new Error('Secret not found: DB_PASSWORD_FILE');
    }
    return value;
  }

  getRedisPassword(): string | undefined {
    return this.getSecret('REDIS_PASSWORD_FILE', {
      required: false,
      allowEnvFallback: !this.isProduction,
    });
  }

  getLlmApiKey(): string {
    const value = this.getSecret('LLM_API_KEY_FILE', {
      required: true,
      allowEnvFallback: !this.isProduction,
    });
    if (value === undefined) {
      throw new Error('Secret not found: LLM_API_KEY_FILE');
    }
    return value;
  }

  getAppRwPassword(): string {
    const value = this.getSecret('APP_RW_PASSWORD_FILE', {
      required: true,
      allowEnvFallback: !this.isProduction,
    });
    if (value === undefined) {
      throw new Error('Secret not found: APP_RW_PASSWORD_FILE');
    }
    return value;
  }

  getMigratorPassword(): string {
    const value = this.getSecret('MIGRATOR_PASSWORD_FILE', {
      required: true,
      allowEnvFallback: !this.isProduction,
    });
    if (value === undefined) {
      throw new Error('Secret not found: MIGRATOR_PASSWORD_FILE');
    }
    return value;
  }

  getAuditWriterPassword(): string {
    const value = this.getSecret('AUDIT_WRITER_PASSWORD_FILE', {
      required: true,
      allowEnvFallback: !this.isProduction,
    });
    if (value === undefined) {
      throw new Error('Secret not found: AUDIT_WRITER_PASSWORD_FILE');
    }
    return value;
  }
}
