jest.mock('../../database/data-source', () => {
  const mockQr = {
    connect: jest.fn().mockResolvedValue(undefined),
    query: jest.fn().mockResolvedValue(undefined),
    release: jest.fn().mockResolvedValue(undefined),
  };
  const mockDs = {
    createQueryRunner: jest.fn(() => mockQr),
    destroy: jest.fn().mockResolvedValue(undefined),
  };
  return {
    createDataSourceForRole: jest.fn(() => mockDs),
  };
}, { virtual: true });

import { appendAuditEntryToDb, isAuditDbSinkEnabled } from './audit-db.sink';
import type { AuditEntry, AuditActorType, AuditOutcome } from './audit.types';

function makeEntry(overrides?: Partial<AuditEntry>): AuditEntry {
  return {
    chainIndex: 0,
    prevHash: null,
    occurredAt: '2024-01-01T00:00:00.000Z',
    actorType: 'user' as AuditActorType,
    actorId: null,
    action: 'read',
    resourceType: 'document',
    resourceId: 'doc-123',
    tenantId: null,
    requestId: null,
    correlationId: null,
    outcome: 'success' as AuditOutcome,
    metadata: {},
    entryHash: 'abc123',
    hmacKeyId: null,
    mac: null,
    ...overrides,
  };
}

describe('AuditDbSink', () => {
  beforeEach(() => {
    jest.resetModules();
    process.env.AUDIT_DB_SINK_ENABLED = 'false';
  });

  afterEach(() => {
    delete process.env.AUDIT_DB_SINK_ENABLED;
  });

  it('isAuditDbSinkEnabled false default', () => {
    expect(isAuditDbSinkEnabled()).toBe(false);
  });

  it('isAuditDbSinkEnabled true when env set', () => {
    process.env.AUDIT_DB_SINK_ENABLED = 'true';
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('./audit-db.sink');
    expect(mod.isAuditDbSinkEnabled()).toBe(true);
  });

  it('appendAuditEntryToDb no-op when disabled', async () => {
    await expect(appendAuditEntryToDb(makeEntry())).resolves.toBeUndefined();
  });

  it('appendAuditEntryToDb inserts when enabled', async () => {
    process.env.AUDIT_DB_SINK_ENABLED = 'true';
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('./audit-db.sink');
    await mod.appendAuditEntryToDb(makeEntry({ chainIndex: 1 }));
    // Query runner query should have been called
    const { createDataSourceForRole } = require('../../database/data-source');
    const ds = createDataSourceForRole('audit_writer');
    const qr = ds.createQueryRunner();
    expect(qr.query).toHaveBeenCalled();
  });

  it('appendAuditEntryToDb throws on query failure', async () => {
    process.env.AUDIT_DB_SINK_ENABLED = 'true';
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('./audit-db.sink');
    const { createDataSourceForRole } = require('../../database/data-source');
    const ds = createDataSourceForRole('audit_writer');
    const qr = ds.createQueryRunner();
    (qr.query as jest.Mock).mockRejectedValueOnce(new Error('db down'));

    await expect(
      mod.appendAuditEntryToDb(makeEntry({ chainIndex: 2 })),
    ).rejects.toThrow('Audit DB sink append failed');
  });
});
