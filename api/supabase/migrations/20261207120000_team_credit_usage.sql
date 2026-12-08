-- Legacy columns remain writable until all legacy consumers are retired.
ALTER TABLE public.limits
    ADD COLUMN credits integer GENERATED ALWAYS AS (post_limit) STORED,
    ADD COLUMN x_credits integer GENERATED ALWAYS AS (x_post_limit) STORED,
    ADD COLUMN x_link_credits integer GENERATED ALWAYS AS (x_link_post_limit) STORED;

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
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX credit_allocations_usage ON public.credit_allocations(usage_id, status);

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

-- Shadow only: never reject a publication based on a credit limit in this phase.
CREATE FUNCTION public.reserve_team_credit(
    p_team_id text, p_post_id text, p_account_id text, p_slot text, p_has_link boolean, p_owner uuid
) RETURNS bigint LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_type text; v_usage_id bigint; v_id bigint;
    v_key text := jsonb_build_array(p_post_id, p_account_id, p_slot)::text;
BEGIN
    SELECT CASE WHEN p.is_system AND a.provider = 'x' THEN
        CASE WHEN p_has_link THEN 'x_link_post' ELSE 'x_post' END ELSE 'post' END INTO v_type
    FROM social_posts s JOIN projects p ON p.id = s.project_id
    JOIN social_provider_connections a ON a.id = p_account_id AND a.project_id = p.id
    WHERE s.id = p_post_id AND p.team_id = p_team_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid credit allocation scope'; END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || p_team_id, 0));
    SELECT u.id INTO v_usage_id FROM team_entitlements e JOIN team_credit_usage u
        ON u.team_id = e.team_id AND u.start_at = e.start_at AND u.end_at = e.end_at
    WHERE e.team_id = p_team_id AND e.status IN ('active', 'trialing')
        AND e.start_at <= now() AND e.end_at > now();
    IF NOT FOUND THEN RAISE EXCEPTION 'No current team credit window'; END IF;

    INSERT INTO credit_allocations(usage_id, operation_key, type, owner, status, post_id, account_id)
    VALUES (v_usage_id, v_key, v_type, p_owner, 'reserved', p_post_id, p_account_id)
    ON CONFLICT (operation_key) DO UPDATE SET usage_id = EXCLUDED.usage_id, type = EXCLUDED.type,
        owner = EXCLUDED.owner, status = 'reserved', updated_at = now()
    WHERE credit_allocations.status = 'released'
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

CREATE FUNCTION public.transition_team_credit(
    p_id bigint, p_owner uuid, p_status text, p_provider_post_id text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_credit credit_allocations; v_team_id text;
BEGIN
    SELECT u.team_id INTO STRICT v_team_id FROM credit_allocations a
        JOIN team_credit_usage u ON u.id = a.usage_id WHERE a.id = p_id;
    PERFORM pg_advisory_xact_lock(hashtextextended('credits:' || v_team_id, 0));
    SELECT * INTO STRICT v_credit FROM credit_allocations WHERE id = p_id FOR UPDATE;
    IF v_credit.owner <> p_owner THEN RAISE EXCEPTION 'Credit allocation owner mismatch'; END IF;
    IF v_credit.status = p_status THEN RETURN; END IF;
    IF NOT ((v_credit.status = 'reserved' AND p_status IN ('submitting', 'released'))
        OR (v_credit.status IN ('submitting', 'ambiguous') AND p_status IN ('consumed', 'released', 'ambiguous'))) THEN
        RAISE EXCEPTION 'Invalid credit allocation transition';
    END IF;
    UPDATE credit_allocations SET status = p_status, provider_post_id = p_provider_post_id, updated_at = now()
    WHERE id = p_id;
    IF p_status = 'consumed' THEN
        UPDATE team_credit_usage SET credits_used = credits_used + 1,
            x_credits_used = x_credits_used + (v_credit.type IN ('x_post', 'x_link_post'))::int,
            x_link_credits_used = x_link_credits_used + (v_credit.type = 'x_link_post')::int
        WHERE id = v_credit.usage_id;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_team_entitlement(text,text,timestamptz,text,text,timestamptz,timestamptz),
    public.reserve_team_credit(text,text,text,text,boolean,uuid), public.transition_team_credit(bigint,uuid,text,text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_team_entitlement(text,text,timestamptz,text,text,timestamptz,timestamptz),
    public.reserve_team_credit(text,text,text,text,boolean,uuid), public.transition_team_credit(bigint,uuid,text,text)
    TO service_role;
