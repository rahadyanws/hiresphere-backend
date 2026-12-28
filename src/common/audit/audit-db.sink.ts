import type { AuditEntry } from './audit.types';
import type { DataSource } from 'typeorm';

// require() digunakan untuk mengindari masalah module resolution TS 6.x
// dengan module: commonjs di file baru. require() direlokasi saat runtime.
const { createDataSourceForRole }: {
  createDataSourceForRole: (role: string) => {
    createQueryRunner: () => {
      connect: () => Promise<void>;
      query: (sql: string, params?: any[]) => Promise<any>;
      release: () => Promise<void>;
    };
    destroy: () => Promise<void>;
  };
} = require('../../database/data-source');

const AUDIT_DB_SINK_ENABLED = process.env.AUDIT_DB_SINK_ENABLED === 'true';

let dataSource: DataSource | null = null;

function getDataSource(): DataSource {
  if (!dataSource) {
    dataSource = createDataSourceForRole('audit_writer') as unknown as DataSource;
  }
  return dataSource;
}

export function isAuditDbSinkEnabled(): boolean {
  return AUDIT_DB_SINK_ENABLED;
}

export async function appendAuditEntryToDb(entry: AuditEntry): Promise<void> {
  if (!AUDIT_DB_SINK_ENABLED) {
    return;
  }

  const ds = getDataSource();
  if (typeof ds.initialize === 'function' && !ds.isInitialized) {
    await ds.initialize();
  }
  const queryRunner = ds.createQueryRunner();

  try {
    await queryRunner.connect();
    await queryRunner.query(
      `INSERT INTO audit_logs (
        chain_index, prev_hash, occurred_at, actor_type, actor_id,
        action, resource_type, resource_id, tenant_id, request_id,
        correlation_id, outcome, metadata, entry_hash, hmac_key_id, mac
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        entry.chainIndex,
        entry.prevHash,
        entry.occurredAt,
        entry.actorType,
        entry.actorId,
        entry.action,
        entry.resourceType,
        entry.resourceId,
        entry.tenantId,
        entry.requestId,
        entry.correlationId,
        entry.outcome,
        JSON.stringify(entry.metadata),
        entry.entryHash,
        entry.hmacKeyId,
        entry.mac,
      ],
    );
  } catch (err) {
    throw new Error(
      `Audit DB sink append failed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  } finally {
    await queryRunner.release();
  }
}

export async function closeAuditDbSink(): Promise<void> {
  if (dataSource) {
    await dataSource.destroy();
    dataSource = null;
  }
}
