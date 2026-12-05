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
  let start: string;
  let end: string;

  beforeEach(async () => {
    if (
      !url ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
    )
      throw new Error('Local disposable DB required');
    team = `test_limits_${randomUUID()}`;
    await db.query('insert into teams(id,name) values($1,$1)', [team]);
    const { rows } = await db.query<{ id: string }>(
      'insert into limits(code,post_limit,x_post_limit,x_link_post_limit) values($1,10,3,1),($2,20,6,2) returning id',
      [`${team}-small`, `${team}-large`],
    );
    [small, large] = rows.map((row) => row.id);
    start = new Date(Date.now() - 60_000).toISOString();
    end = new Date(Date.now() + 3_600_000).toISOString();
  });
  afterEach(async () => {
    await db.query('delete from teams where id=$1', [team]);
    await db.query('delete from limits where id=any($1)', [[small, large]]);
  });
  afterAll(async () => {
    await db.end();
  });

  async function increment(id = small) {
    const { rows } = await db.query<{ count: number }>(
      'select increment_team_usage_from_limit($1,$2,$3,$4) as count',
      [team, id, start, end],
    );
    return rows[0].count;
  }
  async function sync(id = small) {
    const { rows } = await db.query<{ id: number }>(
      'select sync_quickstart_x_window_from_limit($1,$2,$3,$4,$5) as id',
      [team, 'sub_test', start, end, id],
    );
    return rows[0].id;
  }

  it('generates lm_ IDs and seeds all documented tiers without inventing enterprise X caps', async () => {
    expect(small).toMatch(/^lm_/);
    const { rows } = await db.query(
      'select code,post_limit,x_post_limit,x_link_post_limit from limits where code in ($1,$2,$3)',
      ['pro-1k', 'enterprise-300k', 'legacy'],
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          code: 'pro-1k',
          post_limit: 1000,
          x_post_limit: 420,
          x_link_post_limit: 20,
        },
        {
          code: 'enterprise-300k',
          post_limit: 300000,
          x_post_limit: null,
          x_link_post_limit: null,
        },
        {
          code: 'legacy',
          post_limit: null,
          x_post_limit: null,
          x_link_post_limit: null,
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
          'insert into limits(code,x_post_limit,x_link_post_limit) values($1,$2,$3)',
          [`${team}-invalid`, ...caps],
        ),
      ).rejects.toThrow();
    }
  });
  it('increments atomically using the referenced post allowance', async () => {
    const counts = await Promise.all(
      Array.from({ length: 20 }, () => increment()),
    );
    expect(new Set(counts).size).toBe(20);
    const { rows } = await db.query(
      'select count,"limit",limit_id from social_post_team_usage where team_id=$1',
      [team],
    );
    expect(rows).toEqual([{ count: 20, limit: 10, limit_id: small }]);
  });
  it('applies upgrades without losing usage and defers post downgrades', async () => {
    await increment();
    await increment(large);
    await increment();
    const { rows } = await db.query(
      'select count,"limit",limit_id from social_post_team_usage where team_id=$1',
      [team],
    );
    expect(rows).toEqual([{ count: 3, limit: 20, limit_id: large }]);
  });
  it('resolves changed catalog values instead of hardcoded tier amounts', async () => {
    await db.query(
      'update limits set post_limit=37,x_post_limit=11,x_link_post_limit=4 where id=$1',
      [small],
    );
    await increment();
    const id = await sync();
    const posts = await db.query<{ limit: number }>(
      'select "limit" from social_post_team_usage where team_id=$1',
      [team],
    );
    const x = await db.query(
      'select total_limit,link_limit,limit_id from quickstart_x_usage_windows where id=$1',
      [id],
    );
    expect(posts.rows[0].limit).toBe(37);
    expect(x.rows[0]).toEqual({
      total_limit: 11,
      link_limit: 4,
      limit_id: small,
    });
  });
  it('links X windows, keeps initialization gates, and defers lowered caps', async () => {
    const id = await sync();
    await sync(large);
    await sync();
    const { rows } = await db.query(
      'select total_limit,link_limit,limit_id,backfilled_at,enforcement_enabled from quickstart_x_usage_windows where id=$1',
      [id],
    );
    expect(rows[0]).toEqual({
      total_limit: 6,
      link_limit: 2,
      limit_id: large,
      backfilled_at: null,
      enforcement_enabled: false,
    });
  });
  it('rejects unknown references without creating usage windows', async () => {
    await expect(increment('lm_unknown')).rejects.toThrow();
    await expect(sync('lm_unknown')).rejects.toThrow();
    expect(
      (
        await db.query(
          'select * from social_post_team_usage where team_id=$1',
          [team],
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await db.query(
          'select * from quickstart_x_usage_windows where team_id=$1',
          [team],
        )
      ).rows,
    ).toHaveLength(0);
  });
  it('takes lowered catalog allowances at rollover without changing past snapshots', async () => {
    await increment(large);
    const previousX = await sync(large);
    await db.query(
      "update social_post_team_usage set start_at=now()-interval '2 hours',end_at=now()-interval '1 hour' where team_id=$1",
      [team],
    );
    await db.query(
      "update quickstart_x_usage_windows set start_at=now()-interval '2 hours',end_at=now()-interval '1 hour',backfilled_at=now(),enforcement_enabled=true where id=$1",
      [previousX],
    );
    await increment(small);
    const currentX = await sync(small);
    expect(currentX).not.toBe(previousX);
    const posts = await db.query(
      'select count,"limit",limit_id from social_post_team_usage where team_id=$1 order by end_at',
      [team],
    );
    expect(posts.rows).toEqual([
      { count: 1, limit: 20, limit_id: large },
      { count: 1, limit: 10, limit_id: small },
    ]);
    const x = await db.query<{ backfilled_at: string | null }>(
      'select total_limit,link_limit,limit_id,enforcement_enabled,backfilled_at from quickstart_x_usage_windows where id=$1',
      [currentX],
    );
    expect(x.rows[0]).toMatchObject({
      total_limit: 3,
      link_limit: 1,
      limit_id: small,
      enforcement_enabled: true,
    });
    expect(x.rows[0].backfilled_at).not.toBeNull();
  });
  it('does not give an uncapped general-post window to a plan without a post allowance', async () => {
    await db.query('update limits set post_limit=null where id=$1', [small]);
    await expect(increment()).rejects.toThrow('no general post allowance');
  });
  it('only treats a verified null-cap record as uncapped', async () => {
    await db.query(
      'update limits set x_post_limit=null,x_link_post_limit=null where id=$1',
      [small],
    );
    const id = await sync();
    const { rows } = await db.query(
      'select total_limit,link_limit,limit_id from quickstart_x_usage_windows where id=$1',
      [id],
    );
    expect(rows[0]).toEqual({
      total_limit: null,
      link_limit: null,
      limit_id: small,
    });
  });
  it('rejects stale or future post billing periods', async () => {
    start = new Date(Date.now() + 60_000).toISOString();
    await expect(increment()).rejects.toThrow('Invalid active');
    start = new Date(Date.now() - 120_000).toISOString();
    end = new Date(Date.now() - 60_000).toISOString();
    await expect(increment()).rejects.toThrow('Invalid active');
  });
  it('denies client roles catalog writes and mutation RPCs', async () => {
    const client = await db.connect();
    try {
      for (const role of ['anon', 'authenticated']) {
        await client.query('begin');
        await client.query(`set local role ${role}`);
        await expect(
          client.query('select increment_team_usage_from_limit($1,$2,$3,$4)', [
            team,
            small,
            start,
            end,
          ]),
        ).rejects.toThrow('permission denied');
        await client.query('rollback');
        await client.query('begin');
        await client.query(`set local role ${role}`);
        await expect(
          client.query(
            'select sync_quickstart_x_window_from_limit($1,$2,$3,$4,$5)',
            [team, 'sub', start, end, small],
          ),
        ).rejects.toThrow('permission denied');
        await client.query('rollback');
        await client.query('begin');
        await client.query(`set local role ${role}`);
        await expect(
          client.query('insert into limits(code) values($1)', [
            `${team}-unauthorized`,
          ]),
        ).rejects.toThrow();
        await client.query('rollback');
      }
    } finally {
      await client.query('rollback');
      client.release();
    }
  });
});
