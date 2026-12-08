-- Product metadata selects a catalog code and version; allowances live here.
CREATE TABLE public.social_credits (
    code text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9_-]*$'),
    version_key text NOT NULL CHECK (version_key <> '' AND version_key !~ '(^[[:space:]]|[[:space:]]$)'),
    credits integer CHECK (credits > 0),
    x_credits integer CHECK (x_credits >= 0),
    x_link_credits integer CHECK (x_link_credits >= 0),
    PRIMARY KEY (code, version_key),
    CHECK ((x_credits IS NULL) = (x_link_credits IS NULL)),
    CHECK (x_link_credits <= x_credits)
);
ALTER TABLE public.social_credits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.social_credits FROM anon, authenticated;
CREATE POLICY "Read credit catalog" ON public.social_credits FOR SELECT TO authenticated USING (true);
GRANT SELECT ON public.social_credits TO authenticated;
GRANT ALL ON public.social_credits TO service_role;

INSERT INTO public.social_credits(code, version_key, credits, x_credits, x_link_credits) VALUES
    ('pro-1k', 'v1', 1000, 420, 20),
    ('pro-2-5k', 'v1', 2500, 1050, 50),
    ('pro-5k', 'v1', 5000, 2100, 100),
    ('pro-10k', 'v1', 10000, 3150, 150),
    ('pro-20k', 'v1', 20000, 6300, 300),
    ('pro-40k', 'v1', 40000, 12600, 600),
    ('pro-100k', 'v1', 100000, 21000, 1000),
    ('pro-200k', 'v1', 200000, 42000, 2000),
    ('enterprise-300k', 'v1', 300000, 63000, 3000),
    ('legacy', 'v1', NULL, NULL, NULL);

CREATE TABLE public.team_social_credits (
    team_id text PRIMARY KEY REFERENCES public.teams(id) ON DELETE CASCADE,
    status text NOT NULL CHECK (status IN ('active', 'trialing', 'inactive', 'unavailable')),
    credit_code text,
    credit_version_key text,
    subscription_id text,
    start_at timestamptz,
    end_at timestamptz,
    observed_at timestamptz NOT NULL,
    FOREIGN KEY (credit_code, credit_version_key) REFERENCES public.social_credits(code, version_key) MATCH FULL,
    CHECK (CASE WHEN status IN ('active', 'trialing') THEN
        credit_code IS NOT NULL AND subscription_id IS NOT NULL AND
        start_at IS NOT NULL AND end_at IS NOT NULL AND end_at > start_at
    ELSE subscription_id IS NULL AND start_at IS NULL AND end_at IS NULL END)
);

CREATE TABLE public.team_social_credit_usage (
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

CREATE TABLE public.social_credit_allocations (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    usage_id bigint NOT NULL REFERENCES public.team_social_credit_usage(id) ON DELETE CASCADE,
    operation_key text NOT NULL UNIQUE,
    namespace text NOT NULL DEFAULT 'post' CHECK (namespace = 'post'),
    project_type text NOT NULL CHECK (project_type IN ('quickstart', 'white_label')),
    platform public.social_provider NOT NULL,
    content_type text NOT NULL CHECK (content_type IN ('image', 'video', 'text')),
    tags text[] NOT NULL DEFAULT '{}',
    owner uuid NOT NULL,
    status text NOT NULL CHECK (status IN ('reserved', 'submitting', 'ambiguous', 'consumed', 'released')),
    -- Do not cascade usage from deleted posts, connections, or results.
    post_id text NOT NULL,
    account_id text NOT NULL,
    post_result_id text REFERENCES public.social_post_results(id) ON DELETE SET NULL,
    provider_post_id text,
    result jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX social_credit_allocations_usage ON public.social_credit_allocations(usage_id, status);
CREATE INDEX social_credit_allocations_post_result ON public.social_credit_allocations(post_result_id)
    WHERE post_result_id IS NOT NULL;
CREATE UNIQUE INDEX social_credit_allocations_publication ON public.social_credit_allocations(account_id, provider_post_id)
    WHERE provider_post_id IS NOT NULL;

ALTER TABLE public.team_social_credits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_social_credit_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_credit_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.team_social_credits, public.team_social_credit_usage, public.social_credit_allocations FROM anon, authenticated;
GRANT SELECT ON public.team_social_credits, public.team_social_credit_usage TO authenticated;
GRANT ALL ON public.team_social_credits, public.team_social_credit_usage, public.social_credit_allocations TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.team_social_credit_usage_id_seq, public.social_credit_allocations_id_seq TO service_role;
CREATE POLICY "Read own team credits" ON public.team_social_credits FOR SELECT TO authenticated
    USING (public.is_team_member(team_id));
CREATE POLICY "Read own credit usage" ON public.team_social_credit_usage FOR SELECT TO authenticated
    USING (public.is_team_member(team_id));

CREATE FUNCTION public.sync_team_credits(
    p_team_id text, p_status text, p_observed_at timestamptz,
    p_credit_code text DEFAULT NULL, p_credit_version_key text DEFAULT NULL, p_subscription_id text DEFAULT NULL,
    p_start_at timestamptz DEFAULT NULL, p_end_at timestamptz DEFAULT NULL,
    p_require_uncapped boolean DEFAULT false
) RETURNS text LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_plan social_credits; v_current team_social_credits; v_status text := p_status;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || p_team_id, 0));
    SELECT * INTO v_current FROM team_social_credits WHERE team_id = p_team_id FOR UPDATE;
    IF v_current.observed_at > p_observed_at THEN RETURN 'stale'; END IF;

    IF p_status IN ('active', 'trialing') THEN
        IF p_start_at > now() OR p_end_at <= now() THEN
            RAISE EXCEPTION 'Invalid active billing period';
        END IF;
        SELECT * INTO v_plan FROM social_credits WHERE code = p_credit_code AND version_key = p_credit_version_key
            AND (NOT p_require_uncapped OR x_credits IS NULL);
        IF NOT FOUND THEN v_status := 'unavailable'; END IF;
    END IF;

    INSERT INTO team_social_credits(team_id, status, credit_code, credit_version_key, subscription_id, start_at, end_at, observed_at)
    VALUES (p_team_id, v_status, v_plan.code, v_plan.version_key,
        CASE WHEN v_status IN ('active', 'trialing') THEN p_subscription_id END,
        CASE WHEN v_status IN ('active', 'trialing') THEN p_start_at END,
        CASE WHEN v_status IN ('active', 'trialing') THEN p_end_at END, p_observed_at)
    ON CONFLICT (team_id) DO UPDATE SET status = EXCLUDED.status,
        credit_code = EXCLUDED.credit_code, credit_version_key = EXCLUDED.credit_version_key,
        subscription_id = EXCLUDED.subscription_id, start_at = EXCLUDED.start_at,
        end_at = EXCLUDED.end_at, observed_at = EXCLUDED.observed_at;

    IF v_status IN ('active', 'trialing') THEN
        INSERT INTO team_social_credit_usage(team_id, start_at, end_at, credit_limit, x_credit_limit, x_link_credit_limit)
        VALUES (p_team_id, p_start_at, p_end_at, v_plan.credits, v_plan.x_credits, v_plan.x_link_credits)
        ON CONFLICT (team_id, start_at, end_at) DO UPDATE SET
            credit_limit = CASE WHEN team_social_credit_usage.credit_limit IS NULL OR EXCLUDED.credit_limit IS NULL
                THEN NULL ELSE greatest(team_social_credit_usage.credit_limit, EXCLUDED.credit_limit) END,
            x_credit_limit = CASE WHEN team_social_credit_usage.x_credit_limit IS NULL OR EXCLUDED.x_credit_limit IS NULL
                THEN NULL ELSE greatest(team_social_credit_usage.x_credit_limit, EXCLUDED.x_credit_limit) END,
            x_link_credit_limit = CASE WHEN team_social_credit_usage.x_link_credit_limit IS NULL OR EXCLUDED.x_link_credit_limit IS NULL
                THEN NULL ELSE greatest(team_social_credit_usage.x_link_credit_limit, EXCLUDED.x_link_credit_limit) END;
    END IF;
    RETURN v_status;
END;
$$;

CREATE FUNCTION public.reserve_team_credit(
    p_team_id text, p_post_id text, p_account_id text, p_slot text, p_has_link boolean,
    p_owner uuid, p_enforce boolean DEFAULT false, p_content_type text DEFAULT 'text'
) RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_platform social_provider; v_project_type text; v_usage team_social_credit_usage; v_id bigint; v_previous social_credit_allocations;
    v_total bigint; v_links bigint;
    v_key text := jsonb_build_array(p_post_id, p_account_id, p_slot)::text;
BEGIN
    SELECT a.provider, CASE WHEN p.is_system THEN 'quickstart' ELSE 'white_label' END
    INTO v_platform, v_project_type
    FROM social_posts s JOIN projects p ON p.id = s.project_id
    JOIN social_provider_connections a ON a.id = p_account_id AND a.project_id = p.id
    WHERE s.id = p_post_id AND p.team_id = p_team_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid credit allocation scope'; END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || p_team_id, 0));
    SELECT * INTO v_previous FROM social_credit_allocations WHERE operation_key = v_key;
    IF FOUND AND v_previous.status <> 'released' THEN
        IF v_previous.status = 'consumed' AND v_previous.result IS NOT NULL THEN
            RETURN jsonb_build_object('status', 'consumed', 'result', v_previous.result);
        END IF;
        RETURN jsonb_build_object('status', 'publication_pending_reconciliation');
    END IF;

    SELECT u.* INTO v_usage FROM team_social_credits e JOIN team_social_credit_usage u
        ON u.team_id = e.team_id AND u.start_at = e.start_at AND u.end_at = e.end_at
    WHERE e.team_id = p_team_id AND e.status IN ('active', 'trialing')
        AND e.start_at <= now() AND e.end_at > now();
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'quota_unavailable'); END IF;

    IF p_enforce AND v_platform = 'x' AND v_project_type = 'quickstart' AND v_usage.x_credit_limit IS NOT NULL THEN
        IF v_usage.backfilled_at IS NULL THEN RETURN jsonb_build_object('status', 'quota_unavailable'); END IF;
        SELECT count(*), count(*) FILTER (WHERE 'with_link' = ANY(tags)) INTO v_total, v_links
        FROM social_credit_allocations WHERE usage_id = v_usage.id AND namespace = 'post' AND platform = 'x' AND project_type = 'quickstart'
            AND status IN ('reserved', 'submitting', 'ambiguous');
        IF v_usage.x_credits_used + v_total >= v_usage.x_credit_limit THEN
            RETURN jsonb_build_object('status', 'quota_total', 'cap', v_usage.x_credit_limit, 'reset_at', v_usage.end_at);
        END IF;
        IF p_has_link AND v_usage.x_link_credits_used + v_links >= v_usage.x_link_credit_limit THEN
            RETURN jsonb_build_object('status', 'quota_link', 'cap', v_usage.x_link_credit_limit, 'reset_at', v_usage.end_at);
        END IF;
    END IF;

    INSERT INTO social_credit_allocations(usage_id, operation_key, project_type, platform, content_type, tags, owner, status, post_id, account_id)
    VALUES (v_usage.id, v_key, v_project_type, v_platform, p_content_type,
        CASE WHEN v_platform = 'x' AND p_has_link THEN ARRAY['with_link'] ELSE ARRAY[]::text[] END,
        p_owner, 'reserved', p_post_id, p_account_id)
    ON CONFLICT (operation_key) DO UPDATE SET usage_id = EXCLUDED.usage_id,
        project_type = EXCLUDED.project_type, platform = EXCLUDED.platform,
        content_type = EXCLUDED.content_type, tags = EXCLUDED.tags,
        owner = EXCLUDED.owner, status = 'reserved', updated_at = now()
    WHERE social_credit_allocations.status = 'released'
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('status', 'admitted', 'id', v_id);
END;
$$;

CREATE FUNCTION public.transition_team_credit(
    p_id bigint, p_owner uuid, p_status text, p_provider_post_id text DEFAULT NULL,
    p_result jsonb DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_credit social_credit_allocations; v_team_id text;
BEGIN
    SELECT u.team_id INTO STRICT v_team_id FROM social_credit_allocations a
        JOIN team_social_credit_usage u ON u.id = a.usage_id WHERE a.id = p_id;
    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || v_team_id, 0));
    SELECT * INTO STRICT v_credit FROM social_credit_allocations WHERE id = p_id FOR UPDATE;
    IF v_credit.owner <> p_owner THEN RAISE EXCEPTION 'Credit allocation owner mismatch'; END IF;
    IF v_credit.status = p_status THEN RETURN; END IF;
    IF NOT ((v_credit.status = 'reserved' AND p_status IN ('submitting', 'released', 'ambiguous', 'consumed'))
        OR (v_credit.status IN ('submitting', 'ambiguous') AND p_status IN ('consumed', 'released', 'ambiguous'))) THEN
        RAISE EXCEPTION 'Invalid credit allocation transition';
    END IF;
    IF p_status = 'consumed' AND p_provider_post_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM social_credit_allocations WHERE account_id = v_credit.account_id
            AND provider_post_id = p_provider_post_id AND id <> p_id
    ) THEN
        -- The actual publication already belongs to another allocation.
        UPDATE social_credit_allocations SET status = 'released', updated_at = now() WHERE id = p_id;
        RETURN;
    END IF;
    UPDATE social_credit_allocations SET status = p_status, provider_post_id = p_provider_post_id,
        result = CASE WHEN p_status = 'consumed' THEN p_result END, updated_at = now()
    WHERE id = p_id;
    IF p_status = 'consumed' THEN
        UPDATE team_social_credit_usage SET credits_used = credits_used + 1,
            x_credits_used = x_credits_used + (v_credit.namespace = 'post' AND v_credit.platform = 'x' AND v_credit.project_type = 'quickstart')::int,
            x_link_credits_used = x_link_credits_used + (v_credit.namespace = 'post' AND v_credit.platform = 'x' AND v_credit.project_type = 'quickstart' AND 'with_link' = ANY(v_credit.tags))::int
        WHERE id = v_credit.usage_id;
    END IF;
END;
$$;

-- The result is saved after provider submission. Keep the first saved success
-- linked to the allocation without changing usage or publication identity.
CREATE FUNCTION public.link_team_credit_post_result(p_result_id text)
RETURNS void LANGUAGE sql SET search_path = public AS $$
    UPDATE social_credit_allocations a SET post_result_id = r.id, updated_at = now()
    FROM social_post_results r
    WHERE r.id = p_result_id AND r.success AND nullif(r.provider_post_id, '') IS NOT NULL
        AND a.status = 'consumed' AND a.post_result_id IS NULL AND a.post_id = r.post_id
        AND a.account_id = r.provider_connection_id AND a.provider_post_id = r.provider_post_id;
$$;

-- Called only for saved successes. Serialize against live consumption and use
-- the account/provider publication ID even when a story's slot is unknown.
CREATE FUNCTION public.record_historical_team_credit(
    p_team_id text, p_usage_id bigint, p_result_id text, p_has_link boolean, p_dry_run boolean DEFAULT true
) RETURNS text LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_r social_post_results; v_platform social_provider; v_project_type text; v_content_type text; v_a social_credit_allocations; v_id bigint;
    v_owner uuid := gen_random_uuid(); v_key text;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || p_team_id, 0));
    SELECT r.* INTO STRICT v_r FROM social_post_results r
    JOIN social_posts s ON s.id = r.post_id JOIN projects p ON p.id = s.project_id
    JOIN team_social_credit_usage u ON u.id = p_usage_id AND u.team_id = p.team_id
    WHERE p.team_id = p_team_id AND r.id = p_result_id AND r.success
        AND r.created_at >= u.start_at AND r.created_at < u.end_at AND u.end_at > now()
        AND (p_dry_run OR EXISTS (SELECT 1 FROM team_social_credits e
            WHERE e.team_id = u.team_id AND e.start_at = u.start_at AND e.end_at = u.end_at));
    IF nullif(v_r.provider_post_id, '') IS NULL THEN RETURN 'missing_provider_id'; END IF;
    IF EXISTS (SELECT 1 FROM social_credit_allocations WHERE account_id = v_r.provider_connection_id
        AND provider_post_id = v_r.provider_post_id AND status = 'consumed') THEN
        IF NOT p_dry_run THEN PERFORM link_team_credit_post_result(v_r.id); END IF;
        RETURN 'existing';
    END IF;

    SELECT a.provider, CASE WHEN p.is_system THEN 'quickstart' ELSE 'white_label' END
    INTO v_platform, v_project_type
    FROM social_posts s JOIN projects p ON p.id = s.project_id
    JOIN social_provider_connections a ON a.id = v_r.provider_connection_id AND a.project_id = p.id
    WHERE s.id = v_r.post_id;
    IF NOT FOUND THEN RETURN 'missing_account'; END IF;

    -- Reconcile the matching live hold without changing its classification.
    v_key := jsonb_build_array(v_r.post_id, v_r.provider_connection_id, 'post')::text;
    SELECT * INTO v_a FROM social_credit_allocations WHERE operation_key = v_key;
    IF NOT FOUND AND v_platform <> 'x' THEN
        SELECT a.* INTO v_a FROM social_post_result_post_media rm
        JOIN social_credit_allocations a ON a.operation_key = jsonb_build_array(
            v_r.post_id, v_r.provider_connection_id, 'story:' || rm.social_post_media_id)::text
        WHERE rm.social_post_result_id = v_r.id
            AND 1 = (SELECT count(*) FROM social_post_result_post_media
                WHERE social_post_result_id = v_r.id);
    END IF;
    IF FOUND AND v_a.status IN ('reserved', 'submitting', 'ambiguous') THEN
        IF NOT p_dry_run THEN
            PERFORM transition_team_credit(v_a.id, v_a.owner, 'consumed', v_r.provider_post_id,
                to_jsonb(v_r) - 'id' - 'created_at' - 'updated_at');
            PERFORM link_team_credit_post_result(v_r.id);
        END IF;
        RETURN 'reconciled';
    END IF;
    IF FOUND OR v_platform <> 'x' THEN v_key := NULL; END IF;
    IF v_platform = 'x' AND v_project_type = 'quickstart' AND p_has_link IS NULL THEN
        RETURN 'missing_x_classification';
    END IF;
    IF p_dry_run THEN RETURN 'recorded'; END IF;
    -- Historical media has no stored type. Use the source URL extension, with
    -- the media processor's image fallback for unknown types (except PDFs).
    SELECT CASE WHEN bool_or(split_part(split_part(m.url, '?', 1), '#', 1) ~* '\.(mp4|webm|mov|avi|qt)$') THEN 'video'
        WHEN bool_or(split_part(split_part(m.url, '?', 1), '#', 1) !~* '\.pdf$') THEN 'image'
        ELSE 'text' END INTO v_content_type
    FROM social_post_result_post_media rm JOIN social_post_media m ON m.id = rm.social_post_media_id
    WHERE rm.social_post_result_id = v_r.id;
    INSERT INTO social_credit_allocations(usage_id, operation_key, project_type, platform, content_type, tags, owner, status, post_id, account_id)
    VALUES (p_usage_id, coalesce(v_key, jsonb_build_array('history', v_r.provider_connection_id, v_r.provider_post_id)::text),
        v_project_type, v_platform, v_content_type,
        CASE WHEN v_platform = 'x' AND p_has_link THEN ARRAY['with_link'] ELSE ARRAY[]::text[] END,
        v_owner, 'submitting', v_r.post_id, v_r.provider_connection_id) RETURNING id INTO v_id;
    PERFORM transition_team_credit(v_id, v_owner, 'consumed', v_r.provider_post_id,
        to_jsonb(v_r) - 'id' - 'created_at' - 'updated_at');
    PERFORM link_team_credit_post_result(v_r.id);
    RETURN 'recorded';
END;
$$;

-- Re-check coverage in the database before marking a current window ready.
CREATE FUNCTION public.verify_team_credit_backfill(p_team_id text, p_usage_id bigint, p_cutoff timestamptz)
RETURNS boolean LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || p_team_id, 0));
    UPDATE team_social_credit_usage u SET backfilled_at = now()
    FROM team_social_credits e
    WHERE u.id = p_usage_id AND u.team_id = p_team_id AND e.team_id = u.team_id
        AND e.start_at = u.start_at AND e.end_at = u.end_at AND u.end_at > now()
        AND p_cutoff BETWEEN u.start_at AND now()
        AND NOT EXISTS (
            SELECT 1 FROM projects p JOIN social_posts s ON s.project_id = p.id
            JOIN social_post_results r ON r.post_id = s.id
            WHERE p.team_id = u.team_id AND r.success AND r.created_at >= u.start_at AND r.created_at < u.end_at
                AND NOT EXISTS (SELECT 1 FROM social_credit_allocations a WHERE a.account_id = r.provider_connection_id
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
    FROM team_social_credits e JOIN team_social_credit_usage u
        ON u.team_id = e.team_id AND u.start_at = e.start_at AND u.end_at = e.end_at
    CROSS JOIN LATERAL (
        SELECT count(*) AS total, count(*) FILTER (WHERE 'with_link' = ANY(a.tags)) AS links
        FROM social_credit_allocations a WHERE a.usage_id = u.id AND a.namespace = 'post' AND a.platform = 'x' AND a.project_type = 'quickstart'
            AND a.status IN ('reserved', 'submitting', 'ambiguous')
    ) h
    WHERE e.team_id = p_team_id AND public.is_team_member(p_team_id)
        AND u.start_at <= now() AND u.end_at > now();
$$;

REVOKE ALL ON FUNCTION public.get_current_x_credit_usage(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_current_x_credit_usage(text) TO authenticated;
REVOKE ALL ON FUNCTION public.record_historical_team_credit(text,bigint,text,boolean,boolean),
    public.verify_team_credit_backfill(text,bigint,timestamptz), public.link_team_credit_post_result(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_historical_team_credit(text,bigint,text,boolean,boolean),
    public.verify_team_credit_backfill(text,bigint,timestamptz), public.link_team_credit_post_result(text) TO service_role;

REVOKE ALL ON FUNCTION public.sync_team_credits(text,text,timestamptz,text,text,text,timestamptz,timestamptz,boolean),
    public.reserve_team_credit(text,text,text,text,boolean,uuid,boolean,text), public.transition_team_credit(bigint,uuid,text,text,jsonb)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_team_credits(text,text,timestamptz,text,text,text,timestamptz,timestamptz,boolean),
    public.reserve_team_credit(text,text,text,text,boolean,uuid,boolean,text), public.transition_team_credit(bigint,uuid,text,text,jsonb)
    TO service_role;
