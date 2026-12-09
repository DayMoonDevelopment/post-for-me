import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

const url = process.env.QUICKSTART_X_TEST_DATABASE_URL;
const db = new Pool({ connectionString: url, max: 20 });
const suite = url ? describe : describe.skip;

suite('Versioned credit catalog', () => {
  let code: string;

  beforeEach(() => {
    if (
      !url ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
    )
      throw new Error('Local disposable DB required');
    code = `test-credits-${randomUUID()}`;
  });
  afterEach(async () => {
    if (code)
      await db.query('delete from social_credit_policy where code=$1', [code]);
  });
  afterAll(async () => {
    await db.end();
  });

  it('seeds v2 tiers with the configured enterprise X caps', async () => {
    const { rows } = await db.query(
      "select code,credits,x_credits,x_link_credits from social_credit_policy where version='v2' and code in ($1,$2,$3)",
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
  it('shares products and general allowances but keeps v1 uncapped and upgrades within each version', async () => {
    const { rows } =
      await db.query(`select a.code, a.default_stripe_product_id, a.upgrade_to_code,
      a.upgrade_to_version as v1_upgrade, b.upgrade_to_version as v2_upgrade,
      a.x_credits is null and a.x_link_credits is null as v1_uncapped,
      a.default_stripe_product_id is not distinct from b.default_stripe_product_id as same_product,
      a.credits is not distinct from b.credits as same_credits
      from social_credit_policy a join social_credit_policy b on a.code=b.code
      where a.version='v1' and b.version='v2'`);
    expect(rows).toHaveLength(10);
    for (const row of rows) {
      expect(row).toMatchObject({
        v1_uncapped: true,
        same_product: true,
        same_credits: true,
      });
    }
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'pro-1k',
          default_stripe_product_id: 'prod_TbqyCjgORFIqrP',
          upgrade_to_code: 'pro-2-5k',
          v1_upgrade: 'v1',
          v2_upgrade: 'v2',
        }),
        expect.objectContaining({
          code: 'pro-200k',
          upgrade_to_code: null,
          v1_upgrade: null,
          v2_upgrade: null,
        }),
      ]),
    );
  });
  it('accepts multiple versions but rejects duplicate pairs and invalid caps', async () => {
    await db.query(
      "insert into social_credit_policy(code,version) values($1,'v1'),($1,'v2')",
      [code],
    );
    await expect(
      db.query(
        "insert into social_credit_policy(code,version) values($1,'v1')",
        [code],
      ),
    ).rejects.toThrow();
    for (const caps of [
      [1, 2],
      [-1, 0],
    ]) {
      await expect(
        db.query(
          "insert into social_credit_policy(code,version,x_credits,x_link_credits) values($1,'invalid',$2,$3)",
          [code, ...caps],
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
        client.query(
          "insert into social_credit_policy(code,version) values('unauthorized','v1')",
        ),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.query('rollback');
      client.release();
    }
  });
});
