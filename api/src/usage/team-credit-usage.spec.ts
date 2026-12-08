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

  async function sync(code = 'pro-1k', observed = new Date().toISOString()) {
    const { rows } = await db.query<{ applied: boolean }>(
      `select sync_team_entitlement($1,'active',$2,id,'sub_test',$3,$4) as applied from limits where code=$5`,
      [team, observed, start, end, code],
    );
    return rows[0].applied;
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
    }>("select reserve_team_credit($1,$2,$3,'post',$4,$5,$6) as r", [
      team,
      postId,
      a,
      linked,
      owner,
      enforce,
    ]);
    return rows[0].r;
  }
  async function transition(id: number, state: string, provider?: string) {
    await db.query('select transition_team_credit($1,$2,$3,$4,$5)', [
      id,
      owner,
      state,
      provider ?? null,
      provider
        ? JSON.stringify({ success: true, provider_post_id: provider })
        : null,
    ]);
  }
  async function save(postId: string, provider: string, a = account) {
    const { rows } = await db.query<{ id: string }>(
      'insert into social_post_results(post_id,provider_connection_id,provider_post_id,success) values($1,$2,$3,true) returning id',
      [postId, a, provider],
    );
    return rows[0].id;
  }
  async function historical(
    resultId: string,
    linked: boolean | null = false,
    dryRun = false,
  ) {
    return (
      await db.query<{ status: string }>(
        'select record_historical_team_credit($1,$2,$3,$4,$5) as status',
        [team, window, resultId, linked, dryRun],
      )
    ).rows[0].status;
  }
  async function verify() {
    return (
      await db.query<{ verified: boolean }>(
        'select verify_team_credit_backfill($1,$2,now()) as verified',
        [team, window],
      )
    ).rows[0].verified;
  }
  async function usage() {
    return (
      await db.query<{
        credits_used: string;
        x_credits_used: string;
        x_link_credits_used: string;
        credit_limit: number | null;
        x_credit_limit: number | null;
        x_link_credit_limit: number | null;
        backfilled_at: Date | null;
      }>('select * from team_credit_usage where id=$1', [window])
    ).rows[0];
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
    await sync();
    window = Number(
      (
        await db.query<{ id: string }>(
          'update team_credit_usage set x_credit_limit=3,x_link_credit_limit=1 where team_id=$1 returning id',
          [team],
        )
      ).rows[0].id,
    );
  });
  afterEach(async () => {
    if (team) await db.query('delete from teams where id=$1', [team]);
  });
  afterAll(async () => {
    await db.end();
  });

  it('shadows by default, fails closed for unverified capped X, and keeps recording after disabling', async () => {
    expect((await reserve(await post())).status).toBe('quota_unavailable');
    for (let i = 0; i < 4; i++) {
      const result = await reserve(await post(), true, account, false);
      expect(result.status).toBe('admitted');
      await transition(result.id, 'submitting');
      await transition(result.id, 'consumed', randomUUID());
    }
    expect(await verify()).toBe(true);
    expect((await reserve(await post())).status).toBe('quota_total');
    expect(await usage()).toMatchObject({
      credits_used: '4',
      x_credits_used: '4',
      x_link_credits_used: '4',
    });
  });

  it('counts parallel holds atomically, releases definitive failures and replays consumed results', async () => {
    await verify();
    const posts = await Promise.all(Array.from({ length: 8 }, () => post()));
    const linked = await reserve(posts[0], true);
    expect(linked.status).toBe('admitted');
    expect((await reserve(posts[1], true)).status).toBe('quota_link');
    const remaining = await Promise.all(posts.slice(2).map((p) => reserve(p)));
    expect(remaining.filter((r) => r.status === 'admitted')).toHaveLength(2);
    expect(remaining.filter((r) => r.status === 'quota_total')).toHaveLength(4);
    await transition(linked.id, 'released');
    const retry = await reserve(posts[1], true);
    await transition(retry.id, 'submitting');
    const provider = randomUUID();
    await Promise.all([
      transition(retry.id, 'consumed', provider),
      transition(retry.id, 'consumed', provider),
    ]);
    expect((await reserve(posts[1])).result).toMatchObject({
      provider_post_id: provider,
    });
    expect(await usage()).toMatchObject({
      credits_used: '1',
      x_credits_used: '1',
      x_link_credits_used: '1',
    });
  });

  it('reconciles history with live holds, blocks partial verification and deduplicates successful results', async () => {
    const postId = await post();
    const live = await reserve(postId, true, account, false);
    await transition(live.id, 'submitting');
    await transition(live.id, 'ambiguous');
    const provider = randomUUID();
    const result = await save(postId, provider);
    expect(await verify()).toBe(false);
    expect(await historical(result, null, true)).toBe('reconciled');
    expect(await usage()).toMatchObject({
      credits_used: '0',
      backfilled_at: null,
    });
    expect(await historical(result, null)).toBe('reconciled');
    expect(await historical(await save(postId, provider), true)).toBe(
      'existing',
    );
    expect(await usage()).toMatchObject({
      credits_used: '1',
      x_link_credits_used: '1',
    });
    const missing = await save(await post(), randomUUID());
    expect(await historical(missing, null)).toBe('missing_x_classification');
    expect(await verify()).toBe(false);
    expect(await historical(missing, false)).toBe('recorded');
    expect(await verify()).toBe(true);
  });

  it('deduplicates a historical write overlapping a live consumption, including a general publication', async () => {
    await db.query('update projects set is_system=false where id=$1', [
      project,
    ]);
    const postId = await post();
    const live = await reserve(postId, true);
    expect(live.status).toBe('admitted');
    await transition(live.id, 'submitting');
    const provider = randomUUID();
    const result = await save(postId, provider);
    await Promise.all([
      historical(result),
      transition(live.id, 'consumed', provider),
    ]);
    expect(await usage()).toMatchObject({
      credits_used: '1',
      x_credits_used: '0',
    });
  });

  it('preserves the upgrade opt-out, ignores stale observations and snapshots caps', async () => {
    await db.query(
      'update team_entitlements set upgradable=false where team_id=$1',
      [team],
    );
    const observed = Date.now();
    await sync('pro-2-5k', new Date(observed + 2).toISOString());
    expect(await sync('pro-1k', new Date(observed + 1).toISOString())).toBe(
      false,
    );
    await sync('pro-1k', new Date(observed + 3).toISOString());
    expect(await usage()).toMatchObject({
      credit_limit: 2500,
      x_credit_limit: 1050,
      x_link_credit_limit: 50,
    });
    expect(
      (
        await db.query(
          'select upgradable from team_entitlements where team_id=$1',
          [team],
        )
      ).rows,
    ).toEqual([{ upgradable: false }]);
  });

  it('restricts mutations and raw allocations to service clients', async () => {
    const client = await db.connect();
    try {
      await client.query('begin');
      await client.query('set local role authenticated');
      expect(
        (
          await client.query('select * from get_current_x_credit_usage($1)', [
            team,
          ])
        ).rows,
      ).toEqual([]);
      await expect(
        client.query('select * from credit_allocations'),
      ).rejects.toThrow('permission denied');
      await client.query('rollback');
      await client.query('begin');
      await client.query('set local role authenticated');
      await expect(
        client.query('select verify_team_credit_backfill($1,$2,now())', [
          team,
          window,
        ]),
      ).rejects.toThrow('permission denied');
    } finally {
      await client.query('rollback');
      client.release();
    }
  });
});
