import type { Pool, PoolClient } from 'pg';
import { DatabaseService } from './database.service';

describe('DatabaseService.afterCommit', () => {
  const log: string[] = [];
  // One pooled connection, handed out again and again.
  const client = {
    query: (sql: string) => {
      if (/^(COMMIT|ROLLBACK)$/.test(sql)) log.push(sql);
      return Promise.resolve({ rows: [] });
    },
    release: () => undefined,
  } as unknown as PoolClient;
  const db = new DatabaseService({ connect: () => Promise.resolve(client) } as unknown as Pool);
  const ctx = { userId: '', role: 'system', officeId: '' };

  beforeEach(() => log.splice(0));

  it('runs after the commit, once, and cannot fail the write', async () => {
    const result = await db.withRlsContext(ctx, async (c) => {
      db.afterCommit(c, () => {
        throw new Error('push');
      });
      db.afterCommit(c, () => log.push('then'));
      return 'written';
    });
    expect(result).toBe('written');
    await db.withRlsContext(ctx, async () => undefined);
    expect(log).toEqual(['COMMIT', 'then', 'COMMIT']);
  });

  it('is dropped by a rollback, for the next transaction on the connection too', async () => {
    await expect(
      db.withRlsContext(ctx, async (c) => {
        db.afterCommit(c, () => log.push('then'));
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    await db.withTransaction(async () => undefined);
    expect(log).toEqual(['ROLLBACK', 'COMMIT']);
  });
});
