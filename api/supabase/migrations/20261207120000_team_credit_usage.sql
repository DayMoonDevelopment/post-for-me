-- Stripe product metadata selects an exact policy version.
CREATE TABLE public.social_credit_policy (
    code text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9_-]*$'),
    version text NOT NULL CHECK (version <> '' AND version !~ '(^[[:space:]]|[[:space:]]$)'),
    default_stripe_product_id text CHECK (default_stripe_product_id ~ '^prod_[a-zA-Z0-9]+$'),
    credits integer CHECK (credits >= 0),
    x_credits integer CHECK (x_credits >= 0),
    x_link_credits integer CHECK (x_link_credits >= 0 AND x_link_credits <= x_credits),
    upgrade_to_code text,
    upgrade_to_version text,
    PRIMARY KEY (code, version),
    UNIQUE (default_stripe_product_id, version),
    FOREIGN KEY (upgrade_to_code, upgrade_to_version) REFERENCES public.social_credit_policy(code, version) MATCH FULL,
    CHECK ((code, version) IS DISTINCT FROM (upgrade_to_code, upgrade_to_version))
);

-- The two versions share Stripe products and general allowances. Only v2 adds X caps.
INSERT INTO public.social_credit_policy(code, version, default_stripe_product_id, credits, x_credits, x_link_credits)
SELECT t.code, v.version, t.product, t.credits,
    CASE WHEN v.version = 'v2' THEN t.x_credits END,
    CASE WHEN v.version = 'v2' THEN t.x_link_credits END
FROM (VALUES
    ('pro-1k', 'prod_TbqyCjgORFIqrP', 1000, 420, 20),
    ('pro-2-5k', 'prod_TbqylmXOIhk6MZ', 2500, 1050, 50),
    ('pro-5k', 'prod_TbqzQ7mvY17Bwh', 5000, 2100, 100),
    ('pro-10k', 'prod_TbrVBYY6mnWDPL', 10000, 3150, 150),
    ('pro-20k', 'prod_TbrVxVUoE8bp9n', 20000, 6300, 300),
    ('pro-40k', 'prod_TbrV0vf0WYi4mC', 40000, 12600, 600),
    ('pro-100k', 'prod_TbrV0B81foUhKj', 100000, 21000, 1000),
    ('pro-200k', 'prod_TbrVGKFAPwkxWq', 200000, 42000, 2000),
    -- Enterprise is managed separately; no product ID is configured in this checkout.
    ('enterprise-300k', NULL, 300000, 63000, 3000),
    ('legacy', 'prod_SYI6fbdsulvHnI', NULL, NULL, NULL)
) t(code,product,credits,x_credits,x_link_credits)
CROSS JOIN (VALUES ('v1'), ('v2')) v(version);

UPDATE public.social_credit_policy p SET upgrade_to_code = t.next_code, upgrade_to_version = p.version
FROM (VALUES ('pro-1k','pro-2-5k'), ('pro-2-5k','pro-5k'), ('pro-5k','pro-10k'),
    ('pro-10k','pro-20k'), ('pro-20k','pro-40k'), ('pro-40k','pro-100k'), ('pro-100k','pro-200k')) t(code,next_code)
WHERE p.code = t.code;

CREATE TABLE public.team_social_credit_usage_periods (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    team_id text NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
    stripe_subscription_id text NOT NULL CHECK (stripe_subscription_id <> ''),
    credit_code text NOT NULL,
    credit_version text NOT NULL,
    start_at timestamptz NOT NULL,
    end_at timestamptz NOT NULL CHECK (end_at > start_at),
    credits_used bigint NOT NULL DEFAULT 0 CHECK (credits_used >= 0),
    x_credits_used bigint NOT NULL DEFAULT 0 CHECK (x_credits_used BETWEEN 0 AND credits_used),
    x_link_credits_used bigint NOT NULL DEFAULT 0 CHECK (x_link_credits_used BETWEEN 0 AND x_credits_used),
    FOREIGN KEY (credit_code, credit_version) REFERENCES public.social_credit_policy(code, version),
    UNIQUE (team_id, start_at),
    UNIQUE (id, team_id)
);

CREATE TABLE public.team_social_credit_allocations (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    social_credit_usage_period_id bigint NOT NULL,
    operation_key text NOT NULL UNIQUE,
    namespace text NOT NULL DEFAULT 'post' CHECK (namespace = 'post'),
    project_type text NOT NULL CHECK (project_type IN ('quickstart', 'white_label')),
    platform public.social_provider NOT NULL,
    content_type text NOT NULL CHECK (content_type IN ('image', 'video', 'text')),
    tags text[] NOT NULL DEFAULT '{}',
    project_id text NOT NULL,
    team_id text NOT NULL,
    status text NOT NULL CHECK (status IN ('reserved', 'consumed', 'released')),
    post_id text NOT NULL,
    post_result_id text,
    provider_post_id text,
    trigger_run_id text CHECK (trigger_run_id <> ''),
    trigger_attempt integer CHECK (trigger_attempt > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((trigger_run_id IS NULL) = (trigger_attempt IS NULL)),
    FOREIGN KEY (social_credit_usage_period_id, team_id)
        REFERENCES public.team_social_credit_usage_periods(id, team_id) ON DELETE CASCADE
);
CREATE INDEX team_social_credit_allocations_period ON public.team_social_credit_allocations(social_credit_usage_period_id, status);
CREATE INDEX team_social_credit_allocations_result ON public.team_social_credit_allocations(post_result_id)
    WHERE post_result_id IS NOT NULL;
-- Live and historical operation keys store the destination account in position 2.
CREATE UNIQUE INDEX team_social_credit_allocations_publication ON public.team_social_credit_allocations(
    (operation_key::jsonb ->> 1), provider_post_id) WHERE status = 'consumed' AND provider_post_id IS NOT NULL;

ALTER TABLE public.social_credit_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_social_credit_usage_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_social_credit_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.social_credit_policy, public.team_social_credit_usage_periods, public.team_social_credit_allocations FROM anon, authenticated;
GRANT SELECT ON public.social_credit_policy, public.team_social_credit_usage_periods TO authenticated;
GRANT ALL ON public.social_credit_policy, public.team_social_credit_usage_periods, public.team_social_credit_allocations TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.team_social_credit_usage_periods_id_seq, public.team_social_credit_allocations_id_seq TO service_role;
CREATE POLICY "Read credit policy" ON public.social_credit_policy FOR SELECT TO authenticated USING (true);
CREATE POLICY "Read own credit usage periods" ON public.team_social_credit_usage_periods FOR SELECT TO authenticated
    USING (public.is_team_member(team_id));

CREATE FUNCTION public.sync_team_social_credit_usage_period(
    p_team_id text, p_status text, p_observed_at timestamptz,
    p_credit_code text DEFAULT NULL, p_credit_version text DEFAULT NULL,
    p_start_at timestamptz DEFAULT NULL, p_end_at timestamptz DEFAULT NULL,
    p_require_uncapped boolean DEFAULT false, p_stripe_product_id text DEFAULT NULL,
    p_stripe_subscription_id text DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_plan social_credit_policy;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || p_team_id, 0));
    IF p_status IN ('active', 'trialing') THEN
        IF nullif(p_stripe_subscription_id, '') IS NULL THEN RAISE EXCEPTION 'Missing Stripe subscription ID'; END IF;
        IF p_start_at IS NULL OR p_end_at IS NULL OR p_start_at > now() OR p_end_at <= now() OR p_end_at <= p_start_at THEN
            RAISE EXCEPTION 'Invalid active billing period';
        END IF;
        IF EXISTS (SELECT 1 FROM team_social_credit_usage_periods WHERE team_id = p_team_id AND start_at > p_start_at) THEN
            RETURN 'stale';
        END IF;
        SELECT * INTO v_plan FROM social_credit_policy WHERE code = p_credit_code AND version = p_credit_version
            AND (default_stripe_product_id IS NULL OR default_stripe_product_id = p_stripe_product_id)
            AND (NOT p_require_uncapped OR (x_credits IS NULL AND x_link_credits IS NULL));
        IF NOT FOUND THEN p_status := 'unavailable'; END IF;
    END IF;

    IF p_status IN ('active', 'trialing') THEN
        -- A billing-anchor change closes the previous window, without moving credits.
        UPDATE team_social_credit_usage_periods SET end_at = p_start_at
        WHERE team_id = p_team_id AND start_at < p_start_at AND end_at > p_start_at;
        INSERT INTO team_social_credit_usage_periods(team_id, stripe_subscription_id, credit_code, credit_version, start_at, end_at)
        VALUES (p_team_id, p_stripe_subscription_id, v_plan.code, v_plan.version, p_start_at, p_end_at)
        ON CONFLICT (team_id, start_at) DO UPDATE SET credit_code = EXCLUDED.credit_code,
            credit_version = EXCLUDED.credit_version, end_at = EXCLUDED.end_at,
            stripe_subscription_id = EXCLUDED.stripe_subscription_id;
    ELSIF p_status IN ('inactive', 'unavailable') THEN
        UPDATE team_social_credit_usage_periods SET end_at = greatest(p_observed_at, start_at + interval '1 microsecond')
        WHERE team_id = p_team_id AND start_at <= p_observed_at AND end_at > p_observed_at
            AND (p_stripe_subscription_id IS NULL OR stripe_subscription_id = p_stripe_subscription_id);
    ELSE
        RAISE EXCEPTION 'Invalid Stripe credit status';
    END IF;
    RETURN p_status;
END;
$$;

CREATE FUNCTION public.reserve_team_credit(
    p_team_id text, p_post_id text, p_account_id text, p_slot text, p_has_link boolean,
    p_enforce boolean DEFAULT false, p_content_type text DEFAULT 'text', p_enforce_general boolean DEFAULT false,
    p_trigger_run_id text DEFAULT NULL, p_trigger_attempt integer DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_platform social_provider; v_project_type text; v_project_id text;
    v_usage team_social_credit_usage_periods; v_policy social_credit_policy;
    v_id bigint; v_previous team_social_credit_allocations;
    v_total bigint; v_links bigint; v_result jsonb;
    v_key text := jsonb_build_array(p_post_id, p_account_id, p_slot)::text;
BEGIN
    SELECT a.provider, CASE WHEN p.is_system THEN 'quickstart' ELSE 'white_label' END, p.id
    INTO v_platform, v_project_type, v_project_id
    FROM social_posts s JOIN projects p ON p.id = s.project_id
    JOIN social_provider_connections a ON a.id = p_account_id AND a.project_id = p.id
    WHERE s.id = p_post_id AND p.team_id = p_team_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid credit allocation scope'; END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || p_team_id, 0));
    SELECT * INTO v_previous FROM team_social_credit_allocations WHERE operation_key = v_key;
    IF FOUND AND v_previous.status <> 'released' THEN
        IF v_previous.status = 'consumed' THEN
            SELECT to_jsonb(r) - 'id' - 'created_at' - 'updated_at' INTO v_result
            FROM social_post_results r WHERE r.id = v_previous.post_result_id AND r.success;
            RETURN jsonb_build_object('status', 'consumed', 'result', coalesce(v_result,
                jsonb_build_object('success', true, 'post_id', p_post_id, 'provider_connection_id', p_account_id,
                    'provider_post_id', v_previous.provider_post_id)));
        END IF;
        -- Only a later attempt of the same Trigger run can replace an unfinished hold.
        IF p_trigger_run_id = v_previous.trigger_run_id AND p_trigger_attempt > v_previous.trigger_attempt THEN
            UPDATE team_social_credit_allocations SET status = 'released', updated_at = now() WHERE id = v_previous.id;
        ELSE
            RETURN jsonb_build_object('status', 'publication_pending_reconciliation');
        END IF;
    END IF;

    SELECT * INTO v_usage FROM team_social_credit_usage_periods
    WHERE team_id = p_team_id AND start_at <= now() AND end_at > now()
    ORDER BY start_at DESC LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'quota_unavailable'); END IF;
    SELECT * INTO STRICT v_policy FROM social_credit_policy WHERE code = v_usage.credit_code AND version = v_usage.credit_version;

    IF p_enforce_general AND v_policy.credits IS NOT NULL AND v_policy.upgrade_to_code IS NULL THEN
        SELECT count(*) INTO v_total FROM team_social_credit_allocations
        WHERE social_credit_usage_period_id = v_usage.id AND status = 'reserved';
        IF v_usage.credits_used + v_total >= v_policy.credits THEN
            RETURN jsonb_build_object('status', 'quota_general', 'cap', v_policy.credits, 'reset_at', v_usage.end_at);
        END IF;
    END IF;
    IF p_enforce AND v_platform = 'x' AND v_project_type = 'quickstart'
        AND (v_policy.x_credits IS NOT NULL OR v_policy.x_link_credits IS NOT NULL) THEN
        SELECT count(*), count(*) FILTER (WHERE 'with_link' = ANY(tags)) INTO v_total, v_links
        FROM team_social_credit_allocations WHERE social_credit_usage_period_id = v_usage.id
            AND platform = 'x' AND project_type = 'quickstart' AND status = 'reserved';
        IF v_usage.x_credits_used + v_total >= v_policy.x_credits THEN
            RETURN jsonb_build_object('status', 'quota_total', 'cap', v_policy.x_credits, 'reset_at', v_usage.end_at);
        END IF;
        IF p_has_link AND v_usage.x_link_credits_used + v_links >= v_policy.x_link_credits THEN
            RETURN jsonb_build_object('status', 'quota_link', 'cap', v_policy.x_link_credits, 'reset_at', v_usage.end_at);
        END IF;
    END IF;

    -- A retry gets a fresh identity so a delayed finalization cannot mutate it.
    DELETE FROM team_social_credit_allocations WHERE operation_key = v_key AND status = 'released';
    INSERT INTO team_social_credit_allocations(social_credit_usage_period_id, operation_key, project_type, platform,
        content_type, tags, project_id, team_id, status, post_id, trigger_run_id, trigger_attempt)
    VALUES (v_usage.id, v_key, v_project_type, v_platform, p_content_type,
        CASE WHEN v_platform = 'x' AND p_has_link THEN ARRAY['with_link'] ELSE ARRAY[]::text[] END,
        v_project_id, p_team_id, 'reserved', p_post_id, p_trigger_run_id, p_trigger_attempt) RETURNING id INTO v_id;
    RETURN jsonb_build_object('status', 'admitted', 'id', v_id);
END;
$$;

CREATE FUNCTION public.transition_team_credit(
    p_id bigint, p_status text, p_provider_post_id text DEFAULT NULL, p_post_result_id text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_credit team_social_credit_allocations; v_team_id text;
BEGIN
    SELECT team_id INTO v_team_id FROM team_social_credit_allocations WHERE id = p_id;
    IF NOT FOUND THEN RETURN; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || v_team_id, 0));
    SELECT * INTO v_credit FROM team_social_credit_allocations WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR v_credit.status <> 'reserved' THEN RETURN; END IF;
    IF p_status NOT IN ('released', 'consumed') THEN RAISE EXCEPTION 'Invalid credit allocation transition'; END IF;
    IF p_status = 'consumed' AND nullif(p_provider_post_id, '') IS NOT NULL AND EXISTS (
        SELECT 1 FROM team_social_credit_allocations WHERE status = 'consumed'
        AND (operation_key::jsonb ->> 1) = (v_credit.operation_key::jsonb ->> 1)
        AND provider_post_id = p_provider_post_id
    ) THEN
        p_status := 'released';
    END IF;
    UPDATE team_social_credit_allocations SET status = p_status,
        provider_post_id = CASE WHEN p_status = 'consumed' THEN nullif(p_provider_post_id, '') END,
        post_result_id = p_post_result_id, updated_at = now() WHERE id = p_id;
    IF p_status = 'consumed' THEN
        UPDATE team_social_credit_usage_periods SET credits_used = credits_used + 1,
            x_credits_used = x_credits_used + (v_credit.platform = 'x' AND v_credit.project_type = 'quickstart')::int,
            x_link_credits_used = x_link_credits_used + (v_credit.platform = 'x' AND v_credit.project_type = 'quickstart'
                AND 'with_link' = ANY(v_credit.tags))::int
        WHERE id = v_credit.social_credit_usage_period_id;
    END IF;
END;
$$;

CREATE FUNCTION public.link_team_credit_post_result(p_result_id text)
RETURNS void LANGUAGE sql SET search_path = public AS $$
    UPDATE team_social_credit_allocations a SET post_result_id = r.id, updated_at = now()
    FROM social_post_results r
    WHERE r.id = p_result_id AND r.success AND nullif(r.provider_post_id, '') IS NOT NULL
        AND a.status = 'consumed' AND a.post_result_id IS NULL AND a.post_id = r.post_id
        AND (a.operation_key::jsonb ->> 1) = r.provider_connection_id AND a.provider_post_id = r.provider_post_id;
$$;

CREATE FUNCTION public.record_historical_team_credit(
    p_team_id text, p_usage_id bigint, p_result_id text, p_has_link boolean, p_dry_run boolean DEFAULT true
) RETURNS text LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_r social_post_results; v_platform social_provider; v_project_type text; v_project_id text;
    v_content_type text; v_a team_social_credit_allocations; v_id bigint; v_key text;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || p_team_id, 0));
    SELECT r.* INTO STRICT v_r FROM social_post_results r
    JOIN social_posts s ON s.id = r.post_id JOIN projects p ON p.id = s.project_id
    JOIN team_social_credit_usage_periods u ON u.id = p_usage_id AND u.team_id = p.team_id
    WHERE p.team_id = p_team_id AND r.id = p_result_id AND r.success
        AND r.created_at >= u.start_at AND r.created_at < u.end_at AND (p_dry_run OR u.end_at > now());
    IF EXISTS (SELECT 1 FROM team_social_credit_allocations WHERE team_id = p_team_id AND status = 'consumed'
        AND (post_result_id = v_r.id OR ((operation_key::jsonb ->> 1) = v_r.provider_connection_id
            AND provider_post_id = nullif(v_r.provider_post_id, '')))) THEN
        IF NOT p_dry_run THEN PERFORM link_team_credit_post_result(v_r.id); END IF;
        RETURN 'existing';
    END IF;
    IF nullif(v_r.provider_post_id, '') IS NULL THEN RETURN 'missing_provider_id'; END IF;

    SELECT a.provider, CASE WHEN p.is_system THEN 'quickstart' ELSE 'white_label' END, p.id
    INTO v_platform, v_project_type, v_project_id
    FROM social_posts s JOIN projects p ON p.id = s.project_id
    JOIN social_provider_connections a ON a.id = v_r.provider_connection_id AND a.project_id = p.id
    WHERE s.id = v_r.post_id;
    IF NOT FOUND THEN RETURN 'missing_account'; END IF;

    v_key := jsonb_build_array(v_r.post_id, v_r.provider_connection_id, 'post')::text;
    SELECT * INTO v_a FROM team_social_credit_allocations WHERE operation_key = v_key;
    IF NOT FOUND AND v_platform <> 'x' THEN
        SELECT a.* INTO v_a FROM social_post_result_post_media rm
        JOIN team_social_credit_allocations a ON a.operation_key = jsonb_build_array(
            v_r.post_id, v_r.provider_connection_id, 'story:' || rm.social_post_media_id)::text
        WHERE rm.social_post_result_id = v_r.id
            AND 1 = (SELECT count(*) FROM social_post_result_post_media WHERE social_post_result_id = v_r.id);
    END IF;
    IF FOUND AND v_a.status = 'reserved' THEN
        IF NOT p_dry_run THEN PERFORM transition_team_credit(v_a.id, 'consumed', v_r.provider_post_id, v_r.id); END IF;
        RETURN 'reconciled';
    END IF;
    IF FOUND OR v_platform <> 'x' THEN
        v_key := jsonb_build_array(v_r.post_id, v_r.provider_connection_id, 'history', v_r.provider_post_id)::text;
    END IF;
    IF v_platform = 'x' AND v_project_type = 'quickstart' AND p_has_link IS NULL THEN RETURN 'missing_x_classification'; END IF;
    IF p_dry_run THEN RETURN 'recorded'; END IF;
    SELECT CASE WHEN bool_or(split_part(split_part(m.url, '?', 1), '#', 1) ~* '\.(mp4|webm|mov|avi|qt)$') THEN 'video'
        WHEN bool_or(split_part(split_part(m.url, '?', 1), '#', 1) !~* '\.pdf$') THEN 'image' ELSE 'text' END INTO v_content_type
    FROM social_post_result_post_media rm JOIN social_post_media m ON m.id = rm.social_post_media_id
    WHERE rm.social_post_result_id = v_r.id;
    INSERT INTO team_social_credit_allocations(social_credit_usage_period_id, operation_key, project_type, platform,
        content_type, tags, project_id, team_id, status, post_id)
    VALUES (p_usage_id, v_key, v_project_type, v_platform, v_content_type,
        CASE WHEN v_platform = 'x' AND p_has_link THEN ARRAY['with_link'] ELSE ARRAY[]::text[] END,
        v_project_id, p_team_id, 'reserved', v_r.post_id) RETURNING id INTO v_id;
    PERFORM transition_team_credit(v_id, 'consumed', v_r.provider_post_id, v_r.id);
    RETURN 'recorded';
END;
$$;

CREATE FUNCTION public.get_current_x_credit_usage(p_team_id text)
RETURNS TABLE(start_at timestamptz, end_at timestamptz, total_used bigint, links_used bigint,
    total_held bigint, links_held bigint, total_limit integer, link_limit integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT u.start_at, u.end_at, u.x_credits_used, u.x_link_credits_used, h.total, h.links, p.x_credits, p.x_link_credits
    FROM team_social_credit_usage_periods u JOIN social_credit_policy p ON p.code = u.credit_code AND p.version = u.credit_version
    CROSS JOIN LATERAL (
        SELECT count(*) AS total, count(*) FILTER (WHERE 'with_link' = ANY(a.tags)) AS links
        FROM team_social_credit_allocations a WHERE a.social_credit_usage_period_id = u.id
            AND a.platform = 'x' AND a.project_type = 'quickstart' AND a.status = 'reserved'
    ) h
    WHERE u.team_id = p_team_id AND public.is_team_member(p_team_id) AND u.start_at <= now() AND u.end_at > now()
    ORDER BY u.start_at DESC LIMIT 1;
$$;

CREATE FUNCTION public.get_social_credit_periods_over_threshold(p_threshold integer)
RETURNS TABLE(team_id text, count bigint, "limit" integer, start_at timestamptz, end_at timestamptz,
    stripe_customer_id text, team_name text)
LANGUAGE sql STABLE SET search_path = public AS $$
    SELECT u.team_id, u.credits_used, p.credits, u.start_at, u.end_at, t.stripe_customer_id, t.name
    FROM team_social_credit_usage_periods u JOIN social_credit_policy p ON p.code = u.credit_code AND p.version = u.credit_version
    JOIN teams t ON t.id = u.team_id
    WHERE u.start_at <= now() AND u.end_at > now() AND p.credits IS NOT NULL
        AND u.credits_used::numeric * 100 >= p.credits::numeric * p_threshold;
$$;

REVOKE ALL ON FUNCTION public.get_current_x_credit_usage(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_current_x_credit_usage(text) TO authenticated;
REVOKE ALL ON FUNCTION public.sync_team_social_credit_usage_period(text,text,timestamptz,text,text,timestamptz,timestamptz,boolean,text,text),
    public.reserve_team_credit(text,text,text,text,boolean,boolean,text,boolean,text,integer), public.transition_team_credit(bigint,text,text,text),
    public.record_historical_team_credit(text,bigint,text,boolean,boolean), public.link_team_credit_post_result(text),
    public.get_social_credit_periods_over_threshold(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_team_social_credit_usage_period(text,text,timestamptz,text,text,timestamptz,timestamptz,boolean,text,text),
    public.reserve_team_credit(text,text,text,text,boolean,boolean,text,boolean,text,integer), public.transition_team_credit(bigint,text,text,text),
    public.record_historical_team_credit(text,bigint,text,boolean,boolean), public.link_team_credit_post_result(text),
    public.get_social_credit_periods_over_threshold(integer) TO service_role;
