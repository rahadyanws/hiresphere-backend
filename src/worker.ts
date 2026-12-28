import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { Logger } from '@nestjs/common';
import pino from 'pino';
import { MessagingService } from './common/messaging/messaging.service';

const logger = pino({ level: process.env.LOG_LEVEL ?? 'info' });
const nestLogger = new Logger('Worker');

async function bootstrap() {
  let app: Awaited<ReturnType<typeof NestFactory.createApplicationContext>>;
  let messaging: MessagingService | null = null;
  try {
    app = await NestFactory.createApplicationContext(AppModule, {
      logger: false,
      abortOnError: false,
    });

    const messagingEnabled = process.env.MESSAGING_ENABLED === 'true';
    if (messagingEnabled) {
      messaging = new MessagingService();
      await messaging.connect(process.env.REDIS_PASSWORD);
      nestLogger.log('Messaging connected');
    }

    nestLogger.log('Worker ready');
    logger.info(
      { pid: process.pid, env: process.env.NODE_ENV ?? 'development' },
      'worker started',
    );

    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) {
        return;
      }
      shuttingDown = true;
      nestLogger.log(`${signal} received, shutting down...`);
      try {
        if (messaging) {
          await messaging.close();
        }
        await Promise.race([
          app?.close(),
          new Promise((resolve) => setTimeout(resolve, 5000)),
        ]);
      } catch (err) {
        logger.error(
          { err: err instanceof Error ? err.message : String(err) },
          'error during shutdown',
        );
      }
      process.exit(0);
    };

    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));

    const _heartbeat = setInterval(() => {
      if (!shuttingDown) {
        nestLogger.log('worker heartbeat');
      }
    }, 30000);
  } catch (err) {
    nestLogger.error(
      `Worker startup failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}

void bootstrap();
