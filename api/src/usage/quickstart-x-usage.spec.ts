import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

// Opt-in integration suite. Never use a production database; each test creates
// and deletes only its own uniquely named team and source records.
const url = process.env.QUICKSTART_X_TEST_DATABASE_URL;
const db = new Pool({ connectionString: url, max: 20 });
const suite = url ? describe : describe.skip;

suite('Quickstart X transactional ledger', () => {
  let team: string;
  let project: string;
  let account: string;
  let window: number;
  let start: string;
  let end: string;
  const owner = randomUUID();

  async function sync(
    total: number | null = 3,
    links: number | null = 1,
    observed = new Date().toISOString(),
  ) {
    const { rows } = await db.query<{ id: string }>(
      'select sync_quickstart_x_window($1,$2,$3,$4,$5,$6,$7) as id',
      [team, 'sub_test', start, end, total, links, observed],
    );
    return Number(rows[0].id);
  }
  async function post(p = project) {
    const { rows } = await db.query<{ id: string }>(
      "insert into social_posts(project_id,caption,api_key) values($1,'caption','test') returning id",
      [p],
    );
    return rows[0].id;
  }
  async function reserve(
    postId: string,
    linked = false,
    a = account,
    enforce = true,
  ) {
    const { rows } = await db.query<{
      r: {
        status: string;
        id: number;
        cap?: number;
        reset_at?: string;
        result?: unknown;
      };
    }>('select reserve_quickstart_x_publication($1,$2,$3,$4,$5,$6) as r', [
      postId,
      a,
      owner,
      linked ? 'example.com' : 'caption',
      linked,
      enforce,
    ]);
    return rows[0].r;
  }
  async function transition(id: number, state: string, provider?: string) {
    await db.query(
      'select transition_quickstart_x_publication($1,$2,$3,$4,$5)',
      [
        id,
        owner,
        state,
        provider ?? null,
        provider
          ? JSON.stringify({ success: true, provider_post_id: provider })
          : null,
      ],
    );
  }
  async function historical(postId: string, provider: string, linked = false) {
    const { rows } = await db.query<{ recorded: boolean }>(
      'select record_historical_quickstart_x_publication($1,$2,$3,$4,$5,$6) as recorded',
      [window, postId, account, provider, linked, 'history'],
    );
    return rows[0].recorded;
  }
  beforeEach(async () => {
    if (
      !url ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
    )
      throw new Error('Local disposable DB required');
    team = `test_x_${randomUUID()}`;
    await db.query('insert into teams(id,name) values($1,$1)', [team]);
    const p = await db.query<{ id: string }>(
      'insert into projects(name,team_id) values($1,$1) returning id',
      [team],
    );
    project = p.rows[0].id;
    await db.query('update projects set is_system = true where id = $1', [
      project,
    ]);
    const a = await db.query<{ id: string }>(
      "insert into social_provider_connections(project_id,provider,social_provider_user_id) values($1,'x',$2) returning id",
      [project, randomUUID()],
    );
    account = a.rows[0].id;
    start = new Date(Date.now() - 60_000).toISOString();
    end = new Date(Date.now() + 3_600_000).toISOString();
    window = await sync();
    await db.query(
      'update quickstart_x_usage_windows set backfilled_at=now(), enforcement_enabled=true where id=$1',
      [window],
    );
  });
  afterEach(async () => {
    if (team) await db.query('delete from teams where id=$1', [team]);
  });
  afterAll(async () => {
    await db.end();
  });

  it('records credits alongside the untouched legacy ledger and preserves the upgrade opt-out', async () => {
    const observed = Date.now();
    const syncCredits = (code: string, observation: number) =>
      db.query(
        `select sync_team_entitlement($1,'active',$2,id,'sub_test',$3,$4) as applied
       from limits where code=$5`,
        [team, new Date(observation).toISOString(), start, end, code],
      );
    await syncCredits('pro-2-5k', observed);
    await db.query(
      'update team_entitlements set upgradable=false where team_id=$1',
      [team],
    );
    const postId = await post();
    const allocate = (slot: string, hasLink: boolean) =>
      db.query<{ id: string | null }>(
        'select reserve_team_credit($1,$2,$3,$4,$5,$6) as id',
        [team, postId, account, slot, hasLink, owner],
      );
    const credit = (await allocate('post', true)).rows[0].id;
    expect(credit).not.toBeNull();
    expect((await allocate('post', true)).rows[0].id).toBeNull();
    const transitionCredit = (status: string) =>
      db.query('select transition_team_credit($1,$2,$3,$4)', [
        credit,
        owner,
        status,
        'published',
      ]);
    await transitionCredit('submitting');
    await Promise.all([
      transitionCredit('consumed'),
      transitionCredit('consumed'),
    ]);
    await syncCredits('pro-1k', observed + 2);
    expect((await syncCredits('pro-2-5k', observed + 1)).rows[0].applied).toBe(
      false,
    );
    expect(
      (
        await db.query(
          'select upgradable from team_entitlements where team_id=$1',
          [team],
        )
      ).rows,
    ).toEqual([{ upgradable: false }]);
    expect(
      (
        await db.query(
          'select credit_limit, credits_used, x_credits_used, x_link_credits_used from team_credit_usage where team_id=$1',
          [team],
        )
      ).rows,
    ).toEqual([
      {
        credit_limit: 2500,
        credits_used: '1',
        x_credits_used: '1',
        x_link_credits_used: '1',
      },
    ]);
    expect(
      (
        await db.query(
          'select id from quickstart_x_publications where team_id=$1',
          [team],
        )
      ).rows,
    ).toEqual([]);
  });

  it('admits only one last-slot winner across concurrent workers and accounts', async () => {
    await sync(3, 1);
    const posts = await Promise.all(Array.from({ length: 20 }, () => post()));
    const admitted = await Promise.all(
      posts.map((id, i) => reserve(id, i % 2 === 0)),
    );
    expect(admitted.filter((r) => r.status === 'admitted')).toHaveLength(3);
    const { rows } = await db.query<{ total: number; links: number }>(
      'select count(*)::int as total, count(*) filter(where has_link)::int as links from quickstart_x_publications where team_id=$1',
      [team],
    );
    expect(rows[0].total).toBe(3);
    expect(rows[0].links).toBeLessThanOrEqual(1);
  });

  it('links are a subset: exhausting links leaves plain capacity, total blocks both', async () => {
    expect((await reserve(await post(), true)).status).toBe('admitted');
    expect(await reserve(await post(), true)).toMatchObject({
      status: 'quota_link',
      cap: 1,
    });
    expect((await reserve(await post())).status).toBe('admitted');
    expect((await reserve(await post())).status).toBe('admitted');
    for (const linked of [true, false]) {
      const result = await reserve(await post(), linked);
      expect(result).toMatchObject({
        status: 'quota_total',
        cap: 3,
      });
      expect(new Date(result.reset_at!).toISOString()).toBe(end);
    }
  });

  it.each([
    [420, 0],
    [400, 20],
    [419, 1],
  ])(
    'accepts the $10 allocation %i plain + %i linked',
    async (plain, linked) => {
      await sync(420, 20);
      // Historical imports exercise real aggregate availability without 420 roundtrips.
      const id = await post();
      await db.query(
        `insert into quickstart_x_publications(window_id,team_id,post_id,account_id,operation_key,has_link,state,provider_post_id)
      select $1,$2,$3,$4,'allocation:'||$2||':'||i, i <= $5,'consumed',i::text from generate_series(1,$6::int) i`,
        [window, team, id, account, linked, plain + linked],
      );
      expect((await reserve(await post())).status).toBe('quota_total');
    },
  );

  it('shares capacity across Quickstart projects and X accounts', async () => {
    const { rows: p } = await db.query<{ id: string }>(
      'insert into projects(name,team_id,is_system) values($1,$1,true) returning id',
      [team],
    );
    const { rows: a } = await db.query<{ id: string }>(
      "insert into social_provider_connections(project_id,provider,social_provider_user_id) values($1,'x',$2) returning id",
      [p[0].id, randomUUID()],
    );
    await reserve(await post(), true);
    expect((await reserve(await post(p[0].id), true, a[0].id)).status).toBe(
      'quota_link',
    );
    expect((await reserve(await post(p[0].id), false, a[0].id)).status).toBe(
      'admitted',
    );
  });

  it('is idempotent across retries and replays a known provider success', async () => {
    const id = await post();
    const r = await reserve(id, true);
    expect((await reserve(id, true)).status).toBe('reserved');
    await transition(r.id, 'submitting');
    expect((await reserve(id)).status).toBe('submitting');
    await transition(r.id, 'consumed', 'provider-id');
    await transition(r.id, 'consumed', 'provider-id');
    expect(await reserve(id)).toMatchObject({
      status: 'consumed',
      result: { success: true, provider_post_id: 'provider-id' },
    });
    expect(
      (
        await db.query<{ n: number }>(
          'select count(*)::int n from quickstart_x_publications where team_id=$1',
          [team],
        )
      ).rows[0].n,
    ).toBe(1);
  });

  it('releases definitive failures, but never expires ambiguous holds', async () => {
    const id = await post();
    const r = await reserve(id, true);
    await transition(r.id, 'released');
    const retry = await reserve(id, true);
    expect(retry.status).toBe('admitted');
    expect(retry.id).toBe(r.id);
    await transition(r.id, 'submitting');
    await transition(r.id, 'ambiguous');
    await db.query(
      "update quickstart_x_publications set updated_at=now()-interval '60 days' where id=$1",
      [r.id],
    );
    expect((await reserve(id)).status).toBe('ambiguous');
    expect((await reserve(await post(), true)).status).toBe('quota_link');
  });

  it('rejects invalid owners, scope and malformed database entitlements', async () => {
    const r = await reserve(await post());
    await expect(
      db.query("select transition_quickstart_x_publication($1,$2,'released')", [
        r.id,
        randomUUID(),
      ]),
    ).rejects.toThrow('owner mismatch');
    await expect(reserve('not-a-post')).rejects.toThrow(
      'Invalid X publication scope',
    );
    await expect(sync(3, null)).rejects.toThrow('Invalid X entitlement');
    await expect(sync(3, 4)).rejects.toThrow('Invalid X entitlement');
  });

  it('bypasses custom credentials and supports verified uncapped products', async () => {
    await db.query('update projects set is_system=false where id=$1', [
      project,
    ]);
    expect((await reserve(await post())).status).toBe('bypass');
    await db.query('update projects set is_system=true where id=$1', [project]);
    await sync(null, null);
    const rows = await Promise.all(
      Array.from({ length: 8 }, async () => reserve(await post(), true)),
    );
    expect(rows.every((r) => r.status === 'admitted')).toBe(true);
  });

  it('keeps usage on upgrades and defers numeric downgrades', async () => {
    await reserve(await post(), true);
    await sync(10, 4);
    await sync(3, 1);
    const { rows } = await db.query(
      'select total_limit,link_limit from quickstart_x_usage_windows where id=$1',
      [window],
    );
    expect(rows[0]).toEqual({ total_limit: 10, link_limit: 4 });
    expect(
      (
        await db.query<{ n: number }>(
          'select count(*)::int n from quickstart_x_publications where window_id=$1',
          [window],
        )
      ).rows[0].n,
    ).toBe(1);
    await expect(
      sync(100, 10, new Date(Date.now() - 60_000).toISOString()),
    ).rejects.toThrow('Stale X entitlement');
  });

  it('fails closed for unverified, stale or uninitialized capped state', async () => {
    await db.query(
      'update quickstart_x_usage_windows set backfilled_at=null where id=$1',
      [window],
    );
    await expect(reserve(await post())).rejects.toThrow('not initialized');
    await db.query(
      "update quickstart_x_usage_windows set synced_at=now()-interval '11 minutes' where id=$1",
      [window],
    );
    await expect(reserve(await post())).rejects.toThrow('unavailable or stale');
  });

  it('keeps in-flight work in its admission period and inherits enforcement on rollover', async () => {
    const id = await post();
    const r = await reserve(id, true);
    await transition(r.id, 'submitting');
    // Move the fixture's period across now, leaving this operation in the old window.
    const boundary = new Date(Date.now() - 1000).toISOString();
    await db.query(
      'update quickstart_x_usage_windows set end_at=$2 where id=$1',
      [window, boundary],
    );
    start = boundary;
    const next = await sync(2, 1);
    expect(
      (
        await db.query(
          'select enforcement_enabled,backfilled_at is not null ready from quickstart_x_usage_windows where id=$1',
          [next],
        )
      ).rows[0],
    ).toEqual({ enforcement_enabled: true, ready: true });
    await transition(r.id, 'consumed', 'boundary-id');
    expect(await historical(id, 'boundary-id', true)).toBe(false);
    expect(
      (
        await db.query<{ window_id: string }>(
          'select window_id from quickstart_x_publications where id=$1',
          [r.id],
        )
      ).rows[0].window_id,
    ).toBe(String(window));
    expect((await reserve(await post(), true)).status).toBe('admitted');
  });

  it('deduplicates history and concurrent live success, preserving over-cap real counts', async () => {
    const id = await post();
    const r = await reserve(id, true);
    await transition(r.id, 'submitting');
    await Promise.all([
      historical(id, 'live-id', true),
      transition(r.id, 'consumed', 'live-id'),
    ]);
    expect(await historical(id, 'live-id', true)).toBe(false);
    for (let i = 0; i < 4; i++) await historical(await post(), `history-${i}`);
    expect(
      (
        await db.query<{ n: number }>(
          'select count(*)::int n from quickstart_x_publications where window_id=$1',
          [window],
        )
      ).rows[0].n,
    ).toBe(5);
    expect((await reserve(await post())).status).toBe('quota_total');
  });

  it('does not republish an already-backfilled successful post/account', async () => {
    const id = await post();
    await historical(id, 'old-provider-id');
    expect(await reserve(id)).toMatchObject({
      status: 'consumed',
      result: { provider_post_id: 'old-provider-id' },
    });
  });

  it('replays saved pre-ledger successes before historical initialization', async () => {
    const id = await post();
    await db.query(
      'insert into social_post_results(post_id,provider_connection_id,provider_post_id,success) values($1,$2,$3,true)',
      [id, account, 'pre-ledger-id'],
    );
    expect(await reserve(id)).toMatchObject({
      status: 'consumed',
      result: { provider_post_id: 'pre-ledger-id', success: true },
    });
  });

  it('restricts mutation RPCs and aggregate reads for nonmembers', async () => {
    const client = await db.connect();
    try {
      await client.query('begin');
      await client.query('set local role authenticated');
      await expect(
        client.query(
          "select sync_quickstart_x_window('x','sub',now(),now()+interval '1 day')",
        ),
      ).rejects.toThrow('permission denied');
      await client.query('rollback');
      await client.query('begin');
      await client.query('set local role authenticated');
      expect(
        (await client.query('select * from get_quickstart_x_usage($1)', [team]))
          .rows,
      ).toEqual([]);
      await expect(
        client.query('select * from quickstart_x_publications'),
      ).rejects.toThrow('permission denied');
    } finally {
      await client.query('rollback');
      client.release();
    }
  });

  it('shows authorized team aggregates without exposing the ledger', async () => {
    const r = await reserve(await post(), true);
    await transition(r.id, 'submitting');
    await transition(r.id, 'consumed', 'visible-id');
    await reserve(await post());
    const client = await db.connect();
    const user = randomUUID();
    try {
      await client.query('begin');
      await client.query('insert into auth.users(id,email) values($1,$2)', [
        user,
        `${user}@example.invalid`,
      ]);
      await client.query(
        'insert into team_users(team_id,user_id) values($1,$2)',
        [team, user],
      );
      await client.query("select set_config('request.jwt.claims',$1,true)", [
        JSON.stringify({ sub: user, role: 'authenticated' }),
      ]);
      await client.query("select set_config('request.jwt.claim.sub',$1,true)", [
        user,
      ]);
      await client.query('set local role authenticated');
      const { rows } = await client.query(
        'select * from get_quickstart_x_usage($1)',
        [team],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        total_limit: 3,
        link_limit: 1,
        total_used: '1',
        links_used: '1',
        total_held: '1',
        links_held: '0',
      });
    } finally {
      await client.query('rollback');
      client.release();
    }
  });

  it('records observation-only traffic without enforcing caps before rollout', async () => {
    await db.query(
      'update quickstart_x_usage_windows set total_limit=0,link_limit=0 where id=$1',
      [window],
    );
    expect((await reserve(await post(), true, account, false)).status).toBe(
      'admitted',
    );
    expect((await reserve(await post())).status).toBe('quota_total');
  });
});
