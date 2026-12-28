import type {
  MessagingConfig,
  MessagingConnectionStatus,
  MessagingPublishResult,
  MessagingServiceOptions,
  MessagingProvider,
  MessagingStatus,
  MessagingTLSConfig,
} from './messaging.types';

type RedisClient = {
  connect: () => Promise<void>;
  quit: () => Promise<void>;
  status: string;
  on: (event: string, listener: () => void) => void;
  publish: (channel: string, message: string) => void;
};

type AmqpChannel = {
  assertQueue: (queue: string, options?: { durable?: boolean }) => Promise<void>;
  publish: (
    exchange: string,
    routingKey: string,
    content: Buffer,
    options?: { persistent?: boolean },
  ) => boolean;
  close: () => Promise<void>;
};

type AmqpConnection = {
  createChannel: () => Promise<AmqpChannel>;
  close: () => Promise<void>;
};

function buildTLSConfig(options: MessagingServiceOptions): MessagingTLSConfig {
  const caPath = options.tlsCaPath ?? process.env.TLS_CA_PATH;
  const certPath = options.tlsCertPath ?? process.env.TLS_CERT_PATH;
  const keyPath = options.tlsKeyPath ?? process.env.TLS_KEY_PATH;
  return {
    enabled: Boolean(caPath || certPath || keyPath),
    caPath,
    certPath,
    keyPath,
  };
}

function loadRedisConfig(): MessagingConfig {
  const tls = buildTLSConfig({});
  return {
    provider: 'redis',
    host: process.env.REDIS_HOST ?? 'localhost',
    port: parseInt(process.env.REDIS_PORT ?? '6379', 10),
    tls,
  };
}

function loadRabbitMQConfig(): MessagingConfig {
  const tls = buildTLSConfig({});
  return {
    provider: 'rabbitmq',
    host: process.env.RABBITMQ_URL ?? 'amqp://localhost:5672',
    port: parseInt(
      process.env.RABBITMQ_URL?.match(/:(\d+)/)?.[1] ?? '5672',
      10,
    ),
    tls,
    prefetch: parseInt(process.env.RABBITMQ_PREFETCH ?? '10', 10),
  };
}

export class MessagingService {
  private readonly provider: MessagingProvider;
  private readonly config: MessagingConfig;
  private status: MessagingStatus = 'disconnected';
  private lastError: string | undefined;
  private connectedAt: string | undefined;
  private client: RedisClient | AmqpConnection | null = null;
  private readonly isProduction: boolean;

  constructor(_options: MessagingServiceOptions = {}) {
    this.isProduction = process.env.NODE_ENV === 'production';
    this.provider = (process.env.MESSAGING_PROVIDER as MessagingProvider) ??
      (this.isProduction ? 'rabbitmq' : 'redis');
    this.config =
      this.provider === 'rabbitmq' ? loadRabbitMQConfig() : loadRedisConfig();

    if (this.isProduction && this.config.tls.enabled === false) {
      throw new Error('Messaging TLS harus diaktifkan di production');
    }
  }

  getStatus(): MessagingConnectionStatus {
    return {
      provider: this.provider,
      status: this.status,
      lastError: this.lastError,
      connectedAt: this.connectedAt,
    };
  }

  getConfigSummary(): Omit<MessagingConfig, 'password'> & {
    tls: MessagingTLSConfig;
  } {
    return {
      provider: this.config.provider,
      host: this.config.host,
      port: this.config.port,
      tls: this.config.tls,
      prefetch: this.config.prefetch,
    };
  }

  async connect(password?: string): Promise<void> {
    if (this.status === 'connected') {
      return;
    }
    this.status = 'connecting';
    try {
      if (this.provider === 'redis') {
        await this.connectRedis(password);
      } else {
        await this.connectRabbitMQ(password);
      }
      this.status = 'connected';
      this.lastError = undefined;
      this.connectedAt = new Date().toISOString();
    } catch (err) {
      this.status = 'error';
      this.lastError =
        err instanceof Error ? err.message : String(err);
      throw new Error(
        `Messaging connect failed (${this.provider}): ${this.lastError}`,
      );
    }
  }

  private async connectRedis(password?: string): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const tlsOptions: Record<string, unknown> = {};
    if (this.config.tls.enabled) {
      if (this.config.tls.caPath) {
        const fs = require('node:fs');
        tlsOptions.ca = fs.readFileSync(this.config.tls.caPath);
      }
      if (this.config.tls.certPath) {
        const fs = require('node:fs');
        tlsOptions.cert = fs.readFileSync(this.config.tls.certPath);
      }
      if (this.config.tls.keyPath) {
        const fs = require('node:fs');
        tlsOptions.key = fs.readFileSync(this.config.tls.keyPath);
      }
      tlsOptions.rejectUnauthorized = this.isProduction;
    }
    const RedisCtor = (require('ioredis') as { default?: unknown }).default ?? require('ioredis');
    const redis = new (RedisCtor as new (opts: Record<string, unknown>) => RedisClient)({
      host: this.config.host,
      port: this.config.port,
      ...(password ? { password } : {}),
      tls: this.config.tls.enabled ? tlsOptions : undefined,
      lazyConnect: true,
    });
    await redis.connect();
    this.client = {
      connect: () => redis.connect(),
      quit: () => redis.quit(),
      status: redis.status,
      on: (event: string, listener: () => void) => {
        redis.on(event, listener);
      },
      publish: (channel: string, message: string) => {
        redis.publish(channel, message);
      },
    } as unknown as RedisClient;
  }

  private async connectRabbitMQ(_password?: string): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const amqp = require('amqplib') as typeof import('amqplib');
    const tlsOptions: Record<string, unknown> = {};
    if (this.config.tls.enabled) {
      if (this.config.tls.caPath) {
        const fs = require('node:fs');
        tlsOptions.ca = fs.readFileSync(this.config.tls.caPath);
      }
      if (this.config.tls.certPath) {
        const fs = require('node:fs');
        tlsOptions.cert = fs.readFileSync(this.config.tls.certPath);
      }
      if (this.config.tls.keyPath) {
        const fs = require('node:fs');
        tlsOptions.key = fs.readFileSync(this.config.tls.keyPath);
      }
      tlsOptions.rejectUnauthorized = this.isProduction;
    }
    const conn = await amqp.connect(this.config.host as string, tlsOptions as unknown as Parameters<typeof amqp.connect>[1]);
    const channel = await conn.createChannel();
    if (this.config.prefetch) {
      await channel.prefetch(this.config.prefetch);
    }
    this.client = {
      createChannel: () => conn.createChannel(),
      close: () => conn.close(),
    } as unknown as AmqpConnection;
  }

  async publish(
    channelOrQueue: string,
    message: string,
  ): Promise<MessagingPublishResult> {
    if (this.status !== 'connected' || !this.client) {
      return {
        ok: false,
        error: `Messaging not connected (${this.provider})`,
      };
    }
    try {
      if (this.provider === 'redis') {
        const redis = this.client as RedisClient;
        redis.publish(channelOrQueue, message);
        return { ok: true, messageId: `${Date.now()}` };
      }
      const amqpConn = this.client as AmqpConnection;
      const ch = await amqpConn.createChannel();
      await ch.assertQueue(channelOrQueue, { durable: true });
      ch.publish(
        '',
        channelOrQueue,
        Buffer.from(message),
        { persistent: true },
      );
      await ch.close();
      return { ok: true, messageId: `${Date.now()}` };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async close(): Promise<void> {
    if (!this.client) {
      this.status = 'disconnected';
      return;
    }
    try {
      if (this.provider === 'redis') {
        const redis = this.client as RedisClient;
        await redis.quit();
      } else {
        const conn = this.client as AmqpConnection;
        await conn.close();
      }
    } catch {
      // Ignore close errors
    }
    this.client = null;
    this.status = 'disconnected';
    this.connectedAt = undefined;
  }
}
