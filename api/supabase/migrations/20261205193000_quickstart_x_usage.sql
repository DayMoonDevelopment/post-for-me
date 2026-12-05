-- Independent of general post metering. All mutations serialize on the team,
-- including backfill and reconciliation. Reservations belong to their admission
-- period even if X responds after its boundary; they never expire automatically.
CREATE TABLE public.quickstart_x_usage_windows (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    team_id text NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
    subscription_id text NOT NULL,
    start_at timestamptz NOT NULL,
    end_at timestamptz NOT NULL CHECK (end_at > start_at),
    total_limit integer CHECK (total_limit >= 0),
    link_limit integer CHECK (link_limit >= 0 AND link_limit <= total_limit),
    synced_at timestamptz NOT NULL,
    backfilled_at timestamptz,
    enforcement_enabled boolean NOT NULL DEFAULT false,
    CHECK ((total_limit IS NULL) = (link_limit IS NULL)),
    UNIQUE (team_id, start_at, end_at)
);

CREATE TABLE public.quickstart_x_publications (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    window_id bigint NOT NULL REFERENCES public.quickstart_x_usage_windows(id),
    team_id text NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
    -- No cascading post/account FKs: deleting source data must not erase usage.
    post_id text NOT NULL,
    account_id text NOT NULL,
    operation_key text NOT NULL UNIQUE,
    owner uuid,
    has_link boolean NOT NULL,
    final_text text,
    state text NOT NULL CHECK (state IN ('reserved', 'submitting', 'ambiguous', 'consumed', 'released')),
    provider_post_id text,
    result jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (state <> 'consumed' OR provider_post_id IS NOT NULL),
    UNIQUE (account_id, provider_post_id)
);
CREATE INDEX quickstart_x_publications_window ON public.quickstart_x_publications(window_id, state);
CREATE INDEX quickstart_x_windows_team ON public.quickstart_x_usage_windows(team_id, end_at DESC);

ALTER TABLE public.quickstart_x_usage_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quickstart_x_publications ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Team members read X windows" ON public.quickstart_x_usage_windows
    FOR SELECT TO authenticated USING (public.is_team_member(team_id));
-- Captions and raw provider results remain service-only. Usage reads aggregate
-- through an authorized function instead of exposing the operation ledger.

CREATE FUNCTION public.sync_quickstart_x_window(
    p_team_id text, p_subscription_id text, p_start_at timestamptz,
    p_end_at timestamptz, p_total_limit integer DEFAULT NULL, p_link_limit integer DEFAULT NULL,
    p_observed_at timestamptz DEFAULT now()
) RETURNS bigint LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_id bigint; v_previous quickstart_x_usage_windows;
BEGIN
    IF p_end_at <= p_start_at OR (p_total_limit IS NULL) <> (p_link_limit IS NULL)
       OR p_total_limit < 0 OR p_link_limit < 0 OR p_link_limit > p_total_limit THEN
        RAISE EXCEPTION 'Invalid X entitlement configuration';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('quickstart-x:' || p_team_id, 0));
    -- Ignore out-of-order snapshots. Never replace a newer billing period.
    IF EXISTS (SELECT 1 FROM quickstart_x_usage_windows
               WHERE team_id = p_team_id AND synced_at > p_observed_at) THEN
        RAISE EXCEPTION 'Stale X entitlement snapshot';
    END IF;
    SELECT * INTO v_previous FROM quickstart_x_usage_windows
    WHERE team_id = p_team_id AND end_at <= p_start_at ORDER BY end_at DESC LIMIT 1;
    INSERT INTO quickstart_x_usage_windows(team_id, subscription_id, start_at, end_at,
        total_limit, link_limit, synced_at, backfilled_at, enforcement_enabled)
    VALUES (p_team_id, p_subscription_id, p_start_at, p_end_at,
        p_total_limit, p_link_limit, p_observed_at,
        CASE WHEN v_previous.enforcement_enabled AND v_previous.backfilled_at IS NOT NULL THEN now() END,
        coalesce(v_previous.enforcement_enabled AND v_previous.backfilled_at IS NOT NULL, false))
    ON CONFLICT (team_id, start_at, end_at) DO UPDATE SET
        subscription_id = EXCLUDED.subscription_id,
        -- Apply upgrades immediately, defer lowered numeric limits until rollover.
        total_limit = CASE WHEN EXCLUDED.total_limit IS NULL THEN NULL
            ELSE greatest(quickstart_x_usage_windows.total_limit, EXCLUDED.total_limit) END,
        link_limit = CASE WHEN EXCLUDED.link_limit IS NULL THEN NULL
            ELSE greatest(quickstart_x_usage_windows.link_limit, EXCLUDED.link_limit) END,
        synced_at = EXCLUDED.synced_at
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

CREATE FUNCTION public.reserve_quickstart_x_publication(
    p_post_id text, p_account_id text, p_owner uuid, p_final_text text,
    p_has_link boolean, p_enforce boolean
) RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
    v_team text; v_system boolean; v_window quickstart_x_usage_windows;
    v_op quickstart_x_publications; v_total bigint; v_links bigint; v_known jsonb;
    v_key text := 'live:' || p_post_id || ':' || p_account_id;
BEGIN
    -- Never trust team/project/is_system values supplied in a task payload.
    SELECT p.team_id, p.is_system INTO v_team, v_system
    FROM social_posts s JOIN projects p ON p.id = s.project_id
    JOIN social_provider_connections a ON a.id = p_account_id AND a.project_id = p.id
    WHERE s.id = p_post_id AND a.provider = 'x';
    IF v_team IS NULL THEN RAISE EXCEPTION 'Invalid X publication scope'; END IF;
    IF NOT v_system THEN RETURN jsonb_build_object('status', 'bypass'); END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('quickstart-x:' || v_team, 0));
    SELECT * INTO v_op FROM quickstart_x_publications WHERE operation_key = v_key;
    -- A retry of a pre-ledger success is also a known success, even while
    -- rollout backfill is incomplete. Do not send it to X a second time.
    SELECT jsonb_build_object('success', true, 'post_id', r.post_id,
        'provider_connection_id', r.provider_connection_id, 'provider_post_id', r.provider_post_id,
        'provider_post_url', r.provider_post_url, 'details', r.details)
    INTO v_known FROM social_post_results r
    WHERE r.post_id = p_post_id AND r.provider_connection_id = p_account_id
        AND r.success AND r.provider_post_id IS NOT NULL ORDER BY r.created_at LIMIT 1;
    IF v_known IS NOT NULL THEN
        RETURN jsonb_build_object('status', 'consumed', 'result', v_known);
    END IF;
    IF v_op.id IS NOT NULL AND v_op.state <> 'released' THEN
        RETURN jsonb_build_object('status', v_op.state, 'id', v_op.id, 'result', v_op.result);
    END IF;
    SELECT * INTO v_op FROM quickstart_x_publications
    WHERE post_id = p_post_id AND account_id = p_account_id AND state = 'consumed'
    ORDER BY id LIMIT 1;
    IF FOUND THEN
        RETURN jsonb_build_object('status', 'consumed', 'id', v_op.id, 'result', coalesce(v_op.result,
            jsonb_build_object('success', true, 'post_id', p_post_id, 'provider_connection_id', p_account_id,
                'provider_post_id', v_op.provider_post_id,
                'provider_post_url', 'https://twitter.com/user/status/' || v_op.provider_post_id)));
    END IF;
    SELECT * INTO v_window FROM quickstart_x_usage_windows
    WHERE team_id = v_team AND start_at <= now() AND end_at > now()
    ORDER BY synced_at DESC LIMIT 1;
    IF NOT FOUND OR v_window.synced_at < now() - interval '10 minutes' THEN
        RAISE EXCEPTION 'X quota state unavailable or stale';
    END IF;
    SELECT count(*), count(*) FILTER (WHERE has_link) INTO v_total, v_links
    FROM quickstart_x_publications
    WHERE window_id = v_window.id AND state <> 'released';
    IF p_enforce AND v_window.enforcement_enabled AND v_window.total_limit IS NOT NULL THEN
        IF v_window.backfilled_at IS NULL THEN RAISE EXCEPTION 'X usage not initialized'; END IF;
        IF v_total >= v_window.total_limit THEN
            RETURN jsonb_build_object('status', 'quota_total', 'cap', v_window.total_limit, 'reset_at', v_window.end_at);
        END IF;
        IF p_has_link AND v_links >= v_window.link_limit THEN
            RETURN jsonb_build_object('status', 'quota_link', 'cap', v_window.link_limit, 'reset_at', v_window.end_at);
        END IF;
    END IF;
    INSERT INTO quickstart_x_publications(window_id, team_id, post_id, account_id,
        operation_key, owner, has_link, final_text, state)
    VALUES (v_window.id, v_team, p_post_id, p_account_id, v_key, p_owner, p_has_link, p_final_text, 'reserved')
    ON CONFLICT (operation_key) DO UPDATE SET window_id = EXCLUDED.window_id,
        owner = EXCLUDED.owner, has_link = EXCLUDED.has_link, final_text = EXCLUDED.final_text,
        state = 'reserved', updated_at = now()
    RETURNING * INTO v_op;
    RETURN jsonb_build_object('status', 'admitted', 'id', v_op.id);
END;
$$;

CREATE FUNCTION public.transition_quickstart_x_publication(
    p_id bigint, p_owner uuid, p_state text, p_provider_post_id text DEFAULT NULL,
    p_result jsonb DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_op quickstart_x_publications;
BEGIN
    SELECT * INTO STRICT v_op FROM quickstart_x_publications WHERE id = p_id;
    PERFORM pg_advisory_xact_lock(hashtextextended('quickstart-x:' || v_op.team_id, 0));
    SELECT * INTO STRICT v_op FROM quickstart_x_publications WHERE id = p_id FOR UPDATE;
    IF v_op.owner IS DISTINCT FROM p_owner THEN RAISE EXCEPTION 'X operation owner mismatch'; END IF;
    IF v_op.state = p_state THEN RETURN; END IF;
    IF v_op.state = 'consumed' THEN RAISE EXCEPTION 'X operation already consumed; replay instead'; END IF;
    IF NOT ((v_op.state = 'reserved' AND p_state IN ('submitting', 'released'))
        OR (v_op.state = 'submitting' AND p_state IN ('consumed', 'released', 'ambiguous'))
        OR (v_op.state = 'ambiguous' AND p_state IN ('consumed', 'released'))) THEN
        RAISE EXCEPTION 'Invalid X operation transition';
    END IF;
    IF p_state = 'consumed' AND p_provider_post_id IS NULL THEN RAISE EXCEPTION 'X provider ID required'; END IF;
    -- A concurrent historical backfill may have discovered this publication
    -- while the live request was in flight. Fold that row into this operation.
    IF p_state = 'consumed' THEN
        DELETE FROM quickstart_x_publications WHERE account_id = v_op.account_id
            AND provider_post_id = p_provider_post_id AND id <> p_id AND operation_key LIKE 'history:%';
    END IF;
    UPDATE quickstart_x_publications SET state = p_state,
        provider_post_id = p_provider_post_id, result = p_result, updated_at = now()
    WHERE id = p_id;
END;
$$;

CREATE FUNCTION public.record_historical_quickstart_x_publication(
    p_window_id bigint, p_post_id text, p_account_id text,
    p_provider_post_id text, p_has_link boolean, p_final_text text
) RETURNS boolean LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_team text;
BEGIN
    SELECT team_id INTO STRICT v_team FROM quickstart_x_usage_windows WHERE id = p_window_id;
    PERFORM pg_advisory_xact_lock(hashtextextended('quickstart-x:' || v_team, 0));
    IF NOT EXISTS (SELECT 1 FROM social_posts s JOIN projects p ON p.id = s.project_id
        JOIN social_provider_connections a ON a.id = p_account_id AND a.project_id = p.id
        WHERE s.id = p_post_id AND p.team_id = v_team AND p.is_system AND a.provider = 'x') THEN
        RAISE EXCEPTION 'Invalid historical X scope';
    END IF;
    IF p_provider_post_id IS NULL OR p_provider_post_id = '' THEN RAISE EXCEPTION 'Missing X provider ID'; END IF;
    -- Provider identity deduplicates results, reruns and already-finalized live work.
    IF EXISTS (SELECT 1 FROM quickstart_x_publications
        WHERE account_id = p_account_id AND provider_post_id = p_provider_post_id) THEN RETURN false; END IF;
    -- Known live success whose finalization was interrupted: reconcile the hold
    -- instead of charging twice. Keep the original admission window.
    UPDATE quickstart_x_publications SET state = 'consumed', provider_post_id = p_provider_post_id,
        updated_at = now(), result = jsonb_build_object('success', true, 'post_id', p_post_id,
            'provider_connection_id', p_account_id, 'provider_post_id', p_provider_post_id,
            'provider_post_url', 'https://twitter.com/user/status/' || p_provider_post_id)
    WHERE operation_key = 'live:' || p_post_id || ':' || p_account_id
        AND state IN ('reserved', 'submitting', 'ambiguous');
    IF FOUND THEN RETURN true; END IF;
    INSERT INTO quickstart_x_publications(window_id, team_id, post_id, account_id,
        operation_key, has_link, final_text, state, provider_post_id)
    VALUES (p_window_id, v_team, p_post_id, p_account_id,
        'history:' || p_account_id || ':' || p_provider_post_id, p_has_link, p_final_text, 'consumed', p_provider_post_id);
    RETURN true;
END;
$$;

CREATE FUNCTION public.get_quickstart_x_usage(p_team_id text)
RETURNS TABLE(window_id bigint, start_at timestamptz, end_at timestamptz,
    total_limit integer, link_limit integer, total_used bigint, links_used bigint,
    total_held bigint, links_held bigint, backfilled_at timestamptz, enforcement_enabled boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT w.id, w.start_at, w.end_at, w.total_limit, w.link_limit,
        count(l.id) FILTER (WHERE l.state = 'consumed'),
        count(l.id) FILTER (WHERE l.state = 'consumed' AND l.has_link),
        count(l.id) FILTER (WHERE l.state IN ('reserved', 'submitting', 'ambiguous')),
        count(l.id) FILTER (WHERE l.state IN ('reserved', 'submitting', 'ambiguous') AND l.has_link),
        w.backfilled_at, w.enforcement_enabled
    FROM public.quickstart_x_usage_windows w LEFT JOIN public.quickstart_x_publications l ON l.window_id = w.id
    WHERE w.team_id = p_team_id AND w.start_at <= now() AND w.end_at > now()
        AND (auth.role() = 'service_role' OR public.is_team_member(p_team_id))
    GROUP BY w.id ORDER BY w.synced_at DESC LIMIT 1;
$$;

REVOKE ALL ON public.quickstart_x_usage_windows, public.quickstart_x_publications FROM anon, authenticated;
GRANT SELECT ON public.quickstart_x_usage_windows TO authenticated;
GRANT ALL ON public.quickstart_x_usage_windows, public.quickstart_x_publications TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.quickstart_x_usage_windows_id_seq, public.quickstart_x_publications_id_seq TO service_role;
REVOKE ALL ON FUNCTION public.sync_quickstart_x_window(text,text,timestamptz,timestamptz,integer,integer,timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_quickstart_x_publication(text,text,uuid,text,boolean,boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.transition_quickstart_x_publication(bigint,uuid,text,text,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_historical_quickstart_x_publication(bigint,text,text,text,boolean,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_quickstart_x_usage(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_quickstart_x_window(text,text,timestamptz,timestamptz,integer,integer,timestamptz),
    public.reserve_quickstart_x_publication(text,text,uuid,text,boolean,boolean),
    public.transition_quickstart_x_publication(bigint,uuid,text,text,jsonb),
    public.record_historical_quickstart_x_publication(bigint,text,text,text,boolean,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_quickstart_x_usage(text) TO authenticated, service_role;
