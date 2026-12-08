-- Product metadata contains limit_code; numeric allowances live here only.
CREATE TABLE public.limits (
    id text PRIMARY KEY DEFAULT public.nanoid('lm'),
    code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9][a-z0-9_-]*$'),
    credits integer CHECK (credits > 0),
    x_credits integer CHECK (x_credits >= 0),
    x_link_credits integer CHECK (x_link_credits >= 0),
    CHECK ((x_credits IS NULL) = (x_link_credits IS NULL)),
    CHECK (x_link_credits <= x_credits)
);
ALTER TABLE public.limits ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Read product limits" ON public.limits FOR SELECT TO authenticated USING (true);
GRANT SELECT ON public.limits TO authenticated;
GRANT ALL ON public.limits TO service_role;

INSERT INTO public.limits(code, credits, x_credits, x_link_credits) VALUES
    ('pro-1k', 1000, 420, 20),
    ('pro-2-5k', 2500, 1050, 50),
    ('pro-5k', 5000, 2100, 100),
    ('pro-10k', 10000, 3150, 150),
    ('pro-20k', 20000, 6300, 300),
    ('pro-40k', 40000, 12600, 600),
    ('pro-100k', 100000, 21000, 1000),
    ('pro-200k', 200000, 42000, 2000),
    ('enterprise-300k', 300000, 63000, 3000),
    ('legacy', NULL, NULL, NULL);

CREATE TABLE public.team_entitlements (
    team_id text PRIMARY KEY REFERENCES public.teams(id) ON DELETE CASCADE,
    status text NOT NULL CHECK (status IN ('active', 'trialing', 'inactive', 'unavailable')),
    limit_id text REFERENCES public.limits(id),
    subscription_id text,
    start_at timestamptz,
    end_at timestamptz,
    observed_at timestamptz NOT NULL,
    upgradable boolean NOT NULL DEFAULT true,
    CHECK (CASE WHEN status IN ('active', 'trialing') THEN
        limit_id IS NOT NULL AND subscription_id IS NOT NULL AND
        start_at IS NOT NULL AND end_at IS NOT NULL AND end_at > start_at
    ELSE limit_id IS NULL AND subscription_id IS NULL AND start_at IS NULL AND end_at IS NULL END)
);

CREATE TABLE public.team_credit_usage (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    team_id text NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
    start_at timestamptz NOT NULL,
    end_at timestamptz NOT NULL CHECK (end_at > start_at),
    credit_limit integer CHECK (credit_limit > 0),
    x_credit_limit integer CHECK (x_credit_limit >= 0),
    x_link_credit_limit integer CHECK (x_link_credit_limit >= 0 AND x_link_credit_limit <= x_credit_limit),
    credits_used bigint NOT NULL DEFAULT 0 CHECK (credits_used >= 0),
    x_credits_used bigint NOT NULL DEFAULT 0 CHECK (x_credits_used BETWEEN 0 AND credits_used),
    x_link_credits_used bigint NOT NULL DEFAULT 0 CHECK (x_link_credits_used BETWEEN 0 AND x_credits_used),
    backfilled_at timestamptz,
    CHECK ((x_credit_limit IS NULL) = (x_link_credit_limit IS NULL)),
    UNIQUE (team_id, start_at, end_at)
);

CREATE TABLE public.credit_allocations (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    usage_id bigint NOT NULL REFERENCES public.team_credit_usage(id) ON DELETE CASCADE,
    operation_key text NOT NULL UNIQUE,
    type text NOT NULL CHECK (type IN ('post', 'x_post', 'x_link_post')),
    owner uuid NOT NULL,
    status text NOT NULL CHECK (status IN ('reserved', 'submitting', 'ambiguous', 'consumed', 'released')),
    -- Do not cascade usage from deleted posts, connections, or results.
    post_id text NOT NULL,
    account_id text NOT NULL,
    provider_post_id text,
    result jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX credit_allocations_usage ON public.credit_allocations(usage_id, status);
CREATE UNIQUE INDEX credit_allocations_publication ON public.credit_allocations(account_id, provider_post_id)
    WHERE provider_post_id IS NOT NULL;

ALTER TABLE public.team_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_credit_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.team_entitlements, public.team_credit_usage, public.credit_allocations FROM anon, authenticated;
GRANT SELECT ON public.team_entitlements, public.team_credit_usage TO authenticated;
GRANT ALL ON public.team_entitlements, public.team_credit_usage, public.credit_allocations TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.team_credit_usage_id_seq, public.credit_allocations_id_seq TO service_role;
CREATE POLICY "Read own team entitlement" ON public.team_entitlements FOR SELECT TO authenticated
    USING (public.is_team_member(team_id));
CREATE POLICY "Read own credit usage" ON public.team_credit_usage FOR SELECT TO authenticated
    USING (public.is_team_member(team_id));

CREATE FUNCTION public.sync_team_entitlement(
    p_team_id text, p_status text, p_observed_at timestamptz,
    p_limit_id text DEFAULT NULL, p_subscription_id text DEFAULT NULL,
    p_start_at timestamptz DEFAULT NULL, p_end_at timestamptz DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_plan limits;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || p_team_id, 0));
    INSERT INTO team_entitlements(team_id, status, limit_id, subscription_id, start_at, end_at, observed_at)
    VALUES (p_team_id, p_status, p_limit_id, p_subscription_id, p_start_at, p_end_at, p_observed_at)
    ON CONFLICT (team_id) DO UPDATE SET status = EXCLUDED.status, limit_id = EXCLUDED.limit_id,
        subscription_id = EXCLUDED.subscription_id, start_at = EXCLUDED.start_at,
        end_at = EXCLUDED.end_at, observed_at = EXCLUDED.observed_at
    WHERE team_entitlements.observed_at <= EXCLUDED.observed_at;
    IF NOT FOUND THEN RETURN false; END IF;

    IF p_status IN ('active', 'trialing') THEN
        IF p_start_at > now() OR p_end_at <= now() THEN
            RAISE EXCEPTION 'Invalid active billing period';
        END IF;
        SELECT * INTO STRICT v_plan FROM limits WHERE id = p_limit_id;
        INSERT INTO team_credit_usage(team_id, start_at, end_at, credit_limit, x_credit_limit, x_link_credit_limit)
        VALUES (p_team_id, p_start_at, p_end_at, v_plan.credits, v_plan.x_credits, v_plan.x_link_credits)
        ON CONFLICT (team_id, start_at, end_at) DO UPDATE SET
            credit_limit = CASE WHEN team_credit_usage.credit_limit IS NULL OR EXCLUDED.credit_limit IS NULL
                THEN NULL ELSE greatest(team_credit_usage.credit_limit, EXCLUDED.credit_limit) END,
            x_credit_limit = CASE WHEN team_credit_usage.x_credit_limit IS NULL OR EXCLUDED.x_credit_limit IS NULL
                THEN NULL ELSE greatest(team_credit_usage.x_credit_limit, EXCLUDED.x_credit_limit) END,
            x_link_credit_limit = CASE WHEN team_credit_usage.x_link_credit_limit IS NULL OR EXCLUDED.x_link_credit_limit IS NULL
                THEN NULL ELSE greatest(team_credit_usage.x_link_credit_limit, EXCLUDED.x_link_credit_limit) END;
    END IF;
    RETURN true;
END;
$$;

CREATE FUNCTION public.reserve_team_credit(
    p_team_id text, p_post_id text, p_account_id text, p_slot text, p_has_link boolean,
    p_owner uuid, p_enforce boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_type text; v_usage team_credit_usage; v_id bigint; v_previous credit_allocations;
    v_total bigint; v_links bigint;
    v_key text := jsonb_build_array(p_post_id, p_account_id, p_slot)::text;
BEGIN
    SELECT CASE WHEN p.is_system AND a.provider = 'x' THEN
        CASE WHEN p_has_link THEN 'x_link_post' ELSE 'x_post' END ELSE 'post' END INTO v_type
    FROM social_posts s JOIN projects p ON p.id = s.project_id
    JOIN social_provider_connections a ON a.id = p_account_id AND a.project_id = p.id
    WHERE s.id = p_post_id AND p.team_id = p_team_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid credit allocation scope'; END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || p_team_id, 0));
    SELECT * INTO v_previous FROM credit_allocations WHERE operation_key = v_key;
    IF FOUND AND v_previous.status <> 'released' THEN
        IF v_previous.status = 'consumed' AND v_previous.result IS NOT NULL THEN
            RETURN jsonb_build_object('status', 'consumed', 'result', v_previous.result);
        END IF;
        RETURN jsonb_build_object('status', 'publication_pending_reconciliation');
    END IF;

    SELECT u.* INTO v_usage FROM team_entitlements e JOIN team_credit_usage u
        ON u.team_id = e.team_id AND u.start_at = e.start_at AND u.end_at = e.end_at
    WHERE e.team_id = p_team_id AND e.status IN ('active', 'trialing')
        AND e.start_at <= now() AND e.end_at > now();
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'quota_unavailable'); END IF;

    IF p_enforce AND v_type <> 'post' AND v_usage.x_credit_limit IS NOT NULL THEN
        IF v_usage.backfilled_at IS NULL THEN RETURN jsonb_build_object('status', 'quota_unavailable'); END IF;
        SELECT count(*), count(*) FILTER (WHERE type = 'x_link_post') INTO v_total, v_links
        FROM credit_allocations WHERE usage_id = v_usage.id AND type <> 'post'
            AND status IN ('reserved', 'submitting', 'ambiguous');
        IF v_usage.x_credits_used + v_total >= v_usage.x_credit_limit THEN
            RETURN jsonb_build_object('status', 'quota_total', 'cap', v_usage.x_credit_limit, 'reset_at', v_usage.end_at);
        END IF;
        IF v_type = 'x_link_post' AND v_usage.x_link_credits_used + v_links >= v_usage.x_link_credit_limit THEN
            RETURN jsonb_build_object('status', 'quota_link', 'cap', v_usage.x_link_credit_limit, 'reset_at', v_usage.end_at);
        END IF;
    END IF;

    INSERT INTO credit_allocations(usage_id, operation_key, type, owner, status, post_id, account_id)
    VALUES (v_usage.id, v_key, v_type, p_owner, 'reserved', p_post_id, p_account_id)
    ON CONFLICT (operation_key) DO UPDATE SET usage_id = EXCLUDED.usage_id, type = EXCLUDED.type,
        owner = EXCLUDED.owner, status = 'reserved', updated_at = now()
    WHERE credit_allocations.status = 'released'
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('status', 'admitted', 'id', v_id);
END;
$$;

CREATE FUNCTION public.transition_team_credit(
    p_id bigint, p_owner uuid, p_status text, p_provider_post_id text DEFAULT NULL,
    p_result jsonb DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_credit credit_allocations; v_team_id text;
BEGIN
    SELECT u.team_id INTO STRICT v_team_id FROM credit_allocations a
        JOIN team_credit_usage u ON u.id = a.usage_id WHERE a.id = p_id;
    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || v_team_id, 0));
    SELECT * INTO STRICT v_credit FROM credit_allocations WHERE id = p_id FOR UPDATE;
    IF v_credit.owner <> p_owner THEN RAISE EXCEPTION 'Credit allocation owner mismatch'; END IF;
    IF v_credit.status = p_status THEN RETURN; END IF;
    IF NOT ((v_credit.status = 'reserved' AND p_status IN ('submitting', 'released', 'ambiguous', 'consumed'))
        OR (v_credit.status IN ('submitting', 'ambiguous') AND p_status IN ('consumed', 'released', 'ambiguous'))) THEN
        RAISE EXCEPTION 'Invalid credit allocation transition';
    END IF;
    IF p_status = 'consumed' AND p_provider_post_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM credit_allocations WHERE account_id = v_credit.account_id
            AND provider_post_id = p_provider_post_id AND id <> p_id
    ) THEN
        -- The actual publication already belongs to another allocation.
        UPDATE credit_allocations SET status = 'released', updated_at = now() WHERE id = p_id;
        RETURN;
    END IF;
    UPDATE credit_allocations SET status = p_status, provider_post_id = p_provider_post_id,
        result = CASE WHEN p_status = 'consumed' THEN p_result END, updated_at = now()
    WHERE id = p_id;
    IF p_status = 'consumed' THEN
        UPDATE team_credit_usage SET credits_used = credits_used + 1,
            x_credits_used = x_credits_used + (v_credit.type IN ('x_post', 'x_link_post'))::int,
            x_link_credits_used = x_link_credits_used + (v_credit.type = 'x_link_post')::int
        WHERE id = v_credit.usage_id;
    END IF;
END;
$$;

-- Called only for saved successes. Serialize against live consumption and use
-- the account/provider publication ID even when a story's slot is unknown.
CREATE FUNCTION public.record_historical_team_credit(
    p_team_id text, p_usage_id bigint, p_result_id text, p_has_link boolean, p_dry_run boolean DEFAULT true
) RETURNS text LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_r social_post_results; v_type text; v_a credit_allocations; v_id bigint;
    v_owner uuid := gen_random_uuid(); v_key text;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || p_team_id, 0));
    SELECT r.* INTO STRICT v_r FROM social_post_results r
    JOIN social_posts s ON s.id = r.post_id JOIN projects p ON p.id = s.project_id
    JOIN team_credit_usage u ON u.id = p_usage_id AND u.team_id = p.team_id
    JOIN team_entitlements e ON e.team_id = u.team_id AND e.start_at = u.start_at AND e.end_at = u.end_at
    WHERE p.team_id = p_team_id AND r.id = p_result_id AND r.success
        AND r.created_at >= u.start_at AND r.created_at < u.end_at AND u.end_at > now();
    IF nullif(v_r.provider_post_id, '') IS NULL THEN RETURN 'missing_provider_id'; END IF;
    IF EXISTS (SELECT 1 FROM credit_allocations WHERE account_id = v_r.provider_connection_id
        AND provider_post_id = v_r.provider_post_id AND status = 'consumed') THEN RETURN 'existing'; END IF;

    SELECT CASE WHEN p.is_system AND a.provider = 'x' THEN
        CASE WHEN p_has_link IS NULL THEN NULL WHEN p_has_link THEN 'x_link_post' ELSE 'x_post' END
        ELSE 'post' END INTO v_type
    FROM social_posts s JOIN projects p ON p.id = s.project_id
    JOIN social_provider_connections a ON a.id = v_r.provider_connection_id AND a.project_id = p.id
    WHERE s.id = v_r.post_id;
    IF NOT FOUND THEN RETURN 'missing_account'; END IF;

    -- X publishes once per destination. Reconcile an uncertain live hold
    -- from the saved success without reclassifying it from mutable captions.
    IF v_type IS DISTINCT FROM 'post' THEN
        v_key := jsonb_build_array(v_r.post_id, v_r.provider_connection_id, 'post')::text;
        SELECT * INTO v_a FROM credit_allocations WHERE operation_key = v_key;
        IF FOUND AND v_a.status IN ('reserved', 'submitting', 'ambiguous') THEN
            IF NOT p_dry_run THEN
                PERFORM transition_team_credit(v_a.id, v_a.owner, 'consumed', v_r.provider_post_id,
                    to_jsonb(v_r) - 'id' - 'created_at' - 'updated_at');
            END IF;
            RETURN 'reconciled';
        END IF;
        IF FOUND THEN v_key := NULL; END IF;
    END IF;
    IF v_type IS NULL THEN RETURN 'missing_x_classification'; END IF;
    IF p_dry_run THEN RETURN 'recorded'; END IF;
    INSERT INTO credit_allocations(usage_id, operation_key, type, owner, status, post_id, account_id)
    VALUES (p_usage_id, coalesce(v_key, jsonb_build_array('history', v_r.provider_connection_id, v_r.provider_post_id)::text),
        v_type, v_owner, 'submitting', v_r.post_id, v_r.provider_connection_id) RETURNING id INTO v_id;
    PERFORM transition_team_credit(v_id, v_owner, 'consumed', v_r.provider_post_id,
        to_jsonb(v_r) - 'id' - 'created_at' - 'updated_at');
    RETURN 'recorded';
END;
$$;

-- Re-check coverage in the database before marking a current window ready.
CREATE FUNCTION public.verify_team_credit_backfill(p_team_id text, p_usage_id bigint, p_cutoff timestamptz)
RETURNS boolean LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || p_team_id, 0));
    UPDATE team_credit_usage u SET backfilled_at = now()
    FROM team_entitlements e
    WHERE u.id = p_usage_id AND u.team_id = p_team_id AND e.team_id = u.team_id
        AND e.start_at = u.start_at AND e.end_at = u.end_at AND u.end_at > now()
        AND p_cutoff BETWEEN u.start_at AND now()
        AND NOT EXISTS (
            SELECT 1 FROM projects p JOIN social_posts s ON s.project_id = p.id
            JOIN social_post_results r ON r.post_id = s.id
            WHERE p.team_id = u.team_id AND r.success AND r.created_at >= u.start_at AND r.created_at < u.end_at
                AND NOT EXISTS (SELECT 1 FROM credit_allocations a WHERE a.account_id = r.provider_connection_id
                    AND a.provider_post_id = r.provider_post_id AND a.status = 'consumed')
        );
    RETURN FOUND;
END;
$$;

CREATE FUNCTION public.get_current_x_credit_usage(p_team_id text)
RETURNS TABLE(start_at timestamptz, end_at timestamptz, total_used bigint, links_used bigint,
    total_held bigint, links_held bigint, total_limit integer, link_limit integer, backfilled_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT u.start_at, u.end_at, u.x_credits_used, u.x_link_credits_used,
        h.total, h.links, u.x_credit_limit, u.x_link_credit_limit, u.backfilled_at
    FROM team_entitlements e JOIN team_credit_usage u
        ON u.team_id = e.team_id AND u.start_at = e.start_at AND u.end_at = e.end_at
    CROSS JOIN LATERAL (
        SELECT count(*) AS total, count(*) FILTER (WHERE a.type = 'x_link_post') AS links
        FROM credit_allocations a WHERE a.usage_id = u.id AND a.type <> 'post'
            AND a.status IN ('reserved', 'submitting', 'ambiguous')
    ) h
    WHERE e.team_id = p_team_id AND public.is_team_member(p_team_id)
        AND u.start_at <= now() AND u.end_at > now();
$$;

REVOKE ALL ON FUNCTION public.get_current_x_credit_usage(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_current_x_credit_usage(text) TO authenticated;
REVOKE ALL ON FUNCTION public.record_historical_team_credit(text,bigint,text,boolean,boolean),
    public.verify_team_credit_backfill(text,bigint,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_historical_team_credit(text,bigint,text,boolean,boolean),
    public.verify_team_credit_backfill(text,bigint,timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.sync_team_entitlement(text,text,timestamptz,text,text,timestamptz,timestamptz),
    public.reserve_team_credit(text,text,text,text,boolean,uuid,boolean), public.transition_team_credit(bigint,uuid,text,text,jsonb)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_team_entitlement(text,text,timestamptz,text,text,timestamptz,timestamptz),
    public.reserve_team_credit(text,text,text,text,boolean,uuid,boolean), public.transition_team_credit(bigint,uuid,text,text,jsonb)
    TO service_role;
