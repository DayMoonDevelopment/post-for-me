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

  async function sync(
    code: string | null = 'pro-200k',
    observed = new Date().toISOString(),
    version: string | null = team,
    status = 'active',
    productId?: string,
    subscriptionId: string | null = 'sub_current',
  ) {
    const { rows } = await db.query<{ status: string }>(
      `select sync_team_social_credit_usage_period($1,$2,$3,$4,$5,$6,$7,false,
        coalesce($8, (select default_stripe_product_id from social_credit_policy where code=$4 and version=$5)), $9) as status`,
      [
        team,
        status,
        observed,
        code,
        version,
        start,
        end,
        productId,
        subscriptionId,
      ],
    );
    return rows[0].status;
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
    contentType = 'image',
    enforceGeneral = false,
    owner?: { runId: string; attempt: number },
  ) {
    const { rows } = await db.query<{
      r: {
        status: string;
        id: number;
        cap?: number;
        reset_at?: string;
        result?: unknown;
      };
    }>("select reserve_team_credit($1,$2,$3,'post',$4,$5,$6,$7,$8,$9) as r", [
      team,
      postId,
      a,
      linked,
      enforce,
      contentType,
      enforceGeneral,
      owner?.runId,
      owner?.attempt,
    ]);
    return rows[0].r;
  }
  async function transition(id: number, state: string, provider?: string) {
    await db.query('select transition_team_credit($1,$2,$3)', [
      id,
      state,
      provider ?? null,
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
  async function usage() {
    return (
      await db.query<{
        credits_used: string;
        x_credits_used: string;
        x_link_credits_used: string;
        credit_code: string;
        credit_version: string;
      }>('select * from team_social_credit_usage_periods where id=$1', [window])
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
    await db.query(
      "insert into social_credit_policy(code,version,credits,x_credits,x_link_credits) values ('pro-200k',$1,2,3,1)",
      [team],
    );
    await sync();
    window = Number(
      (
        await db.query<{ id: string }>(
          'select id from team_social_credit_usage_periods where team_id=$1',
          [team],
        )
      ).rows[0].id,
    );
  });
  afterEach(async () => {
    if (team) {
      await db.query('delete from teams where id=$1', [team]);
      await db.query('delete from social_credit_policy where version=$1', [
        team,
      ]);
    }
  });
  afterAll(async () => {
    await db.end();
  });

  it('does not close a replacement subscription period on an old subscription event', async () => {
    const hold = await reserve(await post());
    await transition(hold.id, 'consumed', 'published');
    expect(
      await sync(
        undefined,
        undefined,
        undefined,
        'active',
        undefined,
        'sub_replacement',
      ),
    ).toBe('active');
    for (const status of ['inactive', 'unavailable']) {
      await sync(null, undefined, null, status, undefined, 'sub_current');
      expect((await reserve(await post())).status).toBe('admitted');
    }
    expect(await usage()).toMatchObject({
      stripe_subscription_id: 'sub_replacement',
      credits_used: '1',
    });
    await sync(null, undefined, null, 'inactive', undefined, 'sub_replacement');
    expect((await reserve(await post())).status).toBe('quota_unavailable');
  });

  it('enforces immediately against shadow usage without a backfill gate', async () => {
    for (let i = 0; i < 4; i++) {
      const result = await reserve(await post(), true, account, false);
      expect(result.status).toBe('admitted');
      await transition(result.id, 'consumed', randomUUID());
    }
    expect((await reserve(await post())).status).toBe('quota_total');
    expect(await usage()).toMatchObject({
      credits_used: '4',
      x_credits_used: '4',
      x_link_credits_used: '4',
    });
  });

  it('counts parallel holds atomically, releases definitive failures and replays consumed results', async () => {
    const posts = await Promise.all(Array.from({ length: 8 }, () => post()));
    const linked = await reserve(posts[0], true);
    expect(linked.status).toBe('admitted');
    expect((await reserve(posts[1], true)).status).toBe('quota_link');
    const remaining = await Promise.all(posts.slice(2).map((p) => reserve(p)));
    expect(remaining.filter((r) => r.status === 'admitted')).toHaveLength(2);
    expect(remaining.filter((r) => r.status === 'quota_total')).toHaveLength(4);
    await transition(linked.id, 'released');
    const retry = await reserve(posts[1], true);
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

  it.each([false, true])(
    'replaces an earlier hold only on a later attempt of the same run (enforcement=%s)',
    async (enforce) => {
      const postId = await post();
      const admit = (runId: string, attempt: number) =>
        reserve(postId, true, account, enforce, 'image', enforce, {
          runId,
          attempt,
        });
      const first = await admit('run-a', 1);
      expect(first.status).toBe('admitted');
      expect((await admit('run-b', 2)).status).toBe(
        'publication_pending_reconciliation',
      );
      expect((await admit('run-a', 1)).status).toBe(
        'publication_pending_reconciliation',
      );
      // The existing hold uses the only link slot. Replacement must not count it twice.
      const attempts = await Promise.all([
        admit('run-a', 2),
        admit('run-a', 2),
      ]);
      expect(attempts.map(({ status }) => status).sort()).toEqual([
        'admitted',
        'publication_pending_reconciliation',
      ]);
      const retry = attempts.find(({ status }) => status === 'admitted')!;
      expect(retry.id).not.toBe(first.id);
      expect((await admit('run-a', 1)).status).toBe(
        'publication_pending_reconciliation',
      );
      await transition(first.id, 'consumed', 'stale-result');
      expect((await usage()).credits_used).toBe('0');
      await transition(retry.id, 'consumed', 'published');
      expect(await admit('run-a', 3)).toMatchObject({
        status: 'consumed',
        result: { provider_post_id: 'published' },
      });
      expect((await usage()).credits_used).toBe('1');
    },
  );

  it('releases the old hold when a retry is denied by the current policy', async () => {
    const postId = await post();
    const first = await reserve(postId, true, account, true, 'image', false, {
      runId: 'run-a',
      attempt: 1,
    });
    await db.query(
      'update social_credit_policy set x_link_credits = 0 where version = $1',
      [team],
    );
    expect(
      (
        await reserve(postId, true, account, true, 'image', false, {
          runId: 'run-a',
          attempt: 2,
        })
      ).status,
    ).toBe('quota_link');
    const { rows } = await db.query<{ status: string }>(
      'select status from team_social_credit_allocations where id = $1',
      [first.id],
    );
    expect(rows).toEqual([{ status: 'released' }]);
  });

  it('reconciles history with live holds, deduplicates successful results', async () => {
    const postId = await post();
    const live = await reserve(postId, true, account, false);
    const provider = randomUUID();
    const result = await save(postId, provider);
    expect(await historical(result, null, true)).toBe('reconciled');
    expect(await usage()).toMatchObject({
      credits_used: '0',
    });
    expect(await historical(result, null)).toBe('reconciled');
    expect(
      (
        await db.query(
          'select post_result_id from team_social_credit_allocations where id=$1',
          [live.id],
        )
      ).rows,
    ).toEqual([{ post_result_id: result }]);
    expect(await historical(await save(postId, provider), true)).toBe(
      'existing',
    );
    expect(await usage()).toMatchObject({
      credits_used: '1',
      x_link_credits_used: '1',
    });
    const missing = await save(await post(), randomUUID());
    expect(await historical(missing, null)).toBe('missing_x_classification');
    expect(await historical(missing, false)).toBe('recorded');
  });

  it('deduplicates a historical write overlapping a live consumption, including a general publication', async () => {
    await db.query('update projects set is_system=false where id=$1', [
      project,
    ]);
    const postId = await post();
    const live = await reserve(postId, true);
    expect(live.status).toBe('admitted');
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
    expect(
      (
        await db.query(
          'select namespace,project_type,platform,content_type,tags,status from team_social_credit_allocations where social_credit_usage_period_id=$1',
          [window],
        )
      ).rows,
    ).toEqual([
      {
        namespace: 'post',
        project_type: 'white_label',
        platform: 'x',
        content_type: 'image',
        tags: ['with_link'],
        status: 'consumed',
      },
    ]);
  });

  it('derives historical video classification and linked X accounting', async () => {
    const postId = await post();
    const result = await save(postId, randomUUID());
    await db.query(
      `with media as (
        insert into social_post_media(post_id,url) values
          ($1,'https://example.com/photo.jpg'),($1,'https://example.com/clip.MP4?token=test') returning id
      ) insert into social_post_result_post_media(social_post_result_id,social_post_media_id)
        select $2,id from media`,
      [postId, result],
    );
    expect(await historical(result, true)).toBe('recorded');
    expect(
      (
        await db.query(
          'select project_type,platform,content_type,tags,post_result_id from team_social_credit_allocations where social_credit_usage_period_id=$1',
          [window],
        )
      ).rows,
    ).toEqual([
      {
        project_type: 'quickstart',
        platform: 'x',
        content_type: 'video',
        tags: ['with_link'],
        post_result_id: result,
      },
    ]);
    expect(await usage()).toMatchObject({
      credits_used: '1',
      x_credits_used: '1',
      x_link_credits_used: '1',
    });
  });

  it('previews history in an existing window before billing is resynced', async () => {
    const result = await save(await post(), randomUUID());
    expect(await sync(null, undefined, null, 'inactive')).toBe('inactive');
    expect(await historical(result, true, true)).toBe('recorded');
    await expect(historical(result, true)).rejects.toThrow();
    expect(await usage()).toMatchObject({
      credits_used: '0',
    });
  });

  it('retains the saved result ID and usage even after result deletion', async () => {
    const postId = await post();
    const providerId = randomUUID();
    const hold = await reserve(postId, false, account, false);
    await transition(hold.id, 'consumed', providerId);
    const result = await save(postId, providerId);
    const duplicate = await save(postId, providerId);
    const unrelated = await save(await post(), providerId);
    const linkedResult = async () =>
      (
        await db.query<{ post_result_id: string | null }>(
          'select post_result_id from team_social_credit_allocations where id=$1',
          [hold.id],
        )
      ).rows[0].post_result_id;

    await db.query('select link_team_credit_post_result($1)', [unrelated]);
    expect(await historical(result, null, true)).toBe('existing');
    expect(await linkedResult()).toBeNull();
    await db.query('select link_team_credit_post_result($1)', [result]);
    expect(await historical(duplicate, false)).toBe('existing');
    expect(await linkedResult()).toBe(result);
    await db.query('delete from social_post_results where id=$1', [result]);
    expect(await linkedResult()).toBe(result);
    expect(await usage()).toMatchObject({ credits_used: '1' });
  });

  it('updates an existing period policy without resetting usage and rejects unknown pairs', async () => {
    const held = await reserve(await post());
    await transition(held.id, 'consumed', randomUUID());
    expect(await sync('pro-2-5k', undefined, 'v1')).toBe('active');
    expect(await usage()).toMatchObject({
      credit_code: 'pro-2-5k',
      credit_version: 'v1',
      credits_used: '1',
    });
    expect(await sync('pro-2-5k', undefined, 'missing')).toBe('unavailable');
    expect((await reserve(await post())).status).toBe('quota_unavailable');
    expect(await sync('pro-1k', undefined, 'v1', 'trialing')).toBe('trialing');
    expect(await usage()).toMatchObject({
      credit_code: 'pro-1k',
      credit_version: 'v1',
      credits_used: '1',
    });
  });

  it('only blocks general publications for finite terminal policies with enforcement enabled', async () => {
    for (let i = 0; i < 2; i++) {
      const held = await reserve(
        await post(),
        false,
        account,
        false,
        'image',
        true,
      );
      await transition(held.id, 'consumed', randomUUID());
    }
    expect(
      (await reserve(await post(), false, account, false, 'image', true))
        .status,
    ).toBe('quota_general');
    expect((await reserve(await post(), false, account, false)).status).toBe(
      'admitted',
    );
    await db.query(
      'update team_social_credit_usage_periods set credits_used=1000 where id=$1',
      [window],
    );
    await sync('pro-1k', undefined, 'v1');
    expect(
      (await reserve(await post(), false, account, false, 'image', true))
        .status,
    ).toBe('admitted');
    await sync('legacy', undefined, 'v1');
    expect(
      (await reserve(await post(), false, account, true, 'image', true)).status,
    ).toBe('admitted');
  });

  it('rejects mismatched Stripe products and accepts both versions for the mapped product', async () => {
    expect(
      await sync('pro-1k', undefined, 'v2', 'active', 'prod_TbqylmXOIhk6MZ'),
    ).toBe('unavailable');
    expect(
      await sync('pro-1k', undefined, 'v1', 'active', 'prod_TbqyCjgORFIqrP'),
    ).toBe('active');
    expect(
      await sync('pro-1k', undefined, 'v2', 'active', 'prod_TbqyCjgORFIqrP'),
    ).toBe('active');
    expect(await usage()).toMatchObject({
      credit_code: 'pro-1k',
      credit_version: 'v2',
    });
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
        client.query('select * from team_social_credit_allocations'),
      ).rejects.toThrow('permission denied');
      await client.query('rollback');
      await client.query('begin');
      await client.query('set local role authenticated');
      await expect(
        client.query('select transition_team_credit($1,$2)', [
          window,
          'consumed',
        ]),
      ).rejects.toThrow('permission denied');
    } finally {
      await client.query('rollback');
      client.release();
    }
  });
});
