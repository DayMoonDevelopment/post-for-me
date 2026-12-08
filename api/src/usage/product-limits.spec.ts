import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

const url = process.env.QUICKSTART_X_TEST_DATABASE_URL;
const db = new Pool({ connectionString: url, max: 20 });
const suite = url ? describe : describe.skip;

suite('Product limits catalog', () => {
  let team: string;
  let small: string;
  let large: string;

  beforeEach(async () => {
    if (
      !url ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
    )
      throw new Error('Local disposable DB required');
    team = `test_limits_${randomUUID()}`;
    await db.query('insert into teams(id,name) values($1,$1)', [team]);
    const { rows } = await db.query<{ id: string }>(
      'insert into limits(code,credits,x_credits,x_link_credits) values($1,10,3,1),($2,20,6,2) returning id',
      [`${team}-small`, `${team}-large`],
    );
    [small, large] = rows.map((row) => row.id);
  });
  afterEach(async () => {
    await db.query('delete from teams where id=$1', [team]);
    await db.query('delete from limits where id=any($1)', [[small, large]]);
  });
  afterAll(async () => {
    await db.end();
  });

  it('generates lm_ IDs and seeds all documented tiers with the configured enterprise X caps', async () => {
    expect(small).toMatch(/^lm_/);
    const { rows } = await db.query(
      'select code,credits,x_credits,x_link_credits from limits where code in ($1,$2,$3)',
      ['pro-1k', 'enterprise-300k', 'legacy'],
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          code: 'pro-1k',
          credits: 1000,
          x_credits: 420,
          x_link_credits: 20,
        },
        {
          code: 'enterprise-300k',
          credits: 300000,
          x_credits: 63000,
          x_link_credits: 3000,
        },
        {
          code: 'legacy',
          credits: null,
          x_credits: null,
          x_link_credits: null,
        },
      ]),
    );
  });
  it('rejects duplicate codes and invalid subset or partial caps', async () => {
    await expect(
      db.query('insert into limits(code) values($1)', [`${team}-small`]),
    ).rejects.toThrow();
    for (const caps of [
      [1, 2],
      [-1, 0],
      [null, 1],
      [1, null],
    ]) {
      await expect(
        db.query(
          'insert into limits(code,x_credits,x_link_credits) values($1,$2,$3)',
          [`${team}-invalid`, ...caps],
        ),
      ).rejects.toThrow();
    }
  });
  it('denies catalog writes to client roles', async () => {
    const client = await db.connect();
    try {
      await client.query('begin');
      await client.query('set local role authenticated');
      await expect(
        client.query("insert into limits(code) values('unauthorized')"),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.query('rollback');
      client.release();
    }
  });
});
