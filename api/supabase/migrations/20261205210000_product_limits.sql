-- Product metadata contains limit_code; numeric allowances live here only.
CREATE TABLE public.limits (
    id text PRIMARY KEY DEFAULT public.nanoid('lm'),
    code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9][a-z0-9_-]*$'),
    post_limit integer CHECK (post_limit > 0),
    x_post_limit integer CHECK (x_post_limit >= 0),
    x_link_post_limit integer CHECK (x_link_post_limit >= 0),
    CHECK ((x_post_limit IS NULL) = (x_link_post_limit IS NULL)),
    CHECK (x_link_post_limit <= x_post_limit)
);
ALTER TABLE public.limits ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Read product limits" ON public.limits FOR SELECT TO authenticated USING (true);
GRANT SELECT ON public.limits TO authenticated;
GRANT ALL ON public.limits TO service_role;

INSERT INTO public.limits(code, post_limit, x_post_limit, x_link_post_limit) VALUES
    ('pro-1k', 1000, 420, 20),
    ('pro-2-5k', 2500, 1050, 50),
    ('pro-5k', 5000, 2100, 100),
    ('pro-10k', 10000, 3150, 150),
    ('pro-20k', 20000, 6300, 300),
    ('pro-40k', 40000, 12600, 600),
    ('pro-100k', 100000, 21000, 1000),
    ('pro-200k', 200000, 42000, 2000),
    -- No invented enterprise X allowance. Configure negotiated caps explicitly.
    ('enterprise-300k', 300000, NULL, NULL),
    ('legacy', NULL, NULL, NULL);

-- References identify the admitted plan; numeric columns are period snapshots.
-- Do not infer references for existing windows from coincidentally equal caps.
ALTER TABLE public.social_post_team_usage ADD COLUMN limit_id text REFERENCES public.limits(id);
ALTER TABLE public.quickstart_x_usage_windows ADD COLUMN limit_id text REFERENCES public.limits(id);

CREATE FUNCTION public.sync_quickstart_x_window_from_limit(
    p_team_id text, p_subscription_id text, p_start_at timestamptz,
    p_end_at timestamptz, p_limit_id text, p_observed_at timestamptz DEFAULT now()
) RETURNS bigint LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_limit limits; v_id bigint;
BEGIN
    SELECT * INTO STRICT v_limit FROM limits WHERE id = p_limit_id;
    v_id := sync_quickstart_x_window(p_team_id, p_subscription_id, p_start_at,
        p_end_at, v_limit.x_post_limit, v_limit.x_link_post_limit, p_observed_at);
    -- Keep the prior plan reference when a numeric downgrade was deferred.
    UPDATE quickstart_x_usage_windows SET limit_id = p_limit_id
    WHERE id = v_id AND total_limit IS NOT DISTINCT FROM v_limit.x_post_limit
        AND link_limit IS NOT DISTINCT FROM v_limit.x_link_post_limit;
    RETURN v_id;
END;
$$;

CREATE FUNCTION public.increment_team_usage_from_limit(
    p_team_id text, p_limit_id text, p_start_at timestamptz, p_end_at timestamptz
) RETURNS integer LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_limit limits; v_count integer;
BEGIN
    SELECT * INTO STRICT v_limit FROM limits WHERE id = p_limit_id;
    IF v_limit.post_limit IS NULL THEN RAISE EXCEPTION 'Plan has no general post allowance'; END IF;
    IF NOT (p_start_at <= now() AND p_end_at > now()) OR p_end_at <= p_start_at THEN
        RAISE EXCEPTION 'Invalid active post billing period';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(p_team_id, 0));
    INSERT INTO social_post_team_usage(team_id, count, "limit", limit_id, start_at, end_at)
    VALUES (p_team_id, 1, v_limit.post_limit, p_limit_id, p_start_at, p_end_at)
    ON CONFLICT (team_id, start_at, end_at) DO UPDATE SET
        count = social_post_team_usage.count + 1,
        "limit" = greatest(social_post_team_usage."limit", EXCLUDED."limit"),
        limit_id = CASE WHEN EXCLUDED."limit" >= social_post_team_usage."limit"
            THEN EXCLUDED.limit_id ELSE social_post_team_usage.limit_id END
    RETURNING count INTO v_count;
    RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_quickstart_x_window_from_limit(text,text,timestamptz,timestamptz,text,timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.increment_team_usage_from_limit(text,text,timestamptz,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_quickstart_x_window_from_limit(text,text,timestamptz,timestamptz,text,timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.increment_team_usage_from_limit(text,text,timestamptz,timestamptz) TO service_role;
