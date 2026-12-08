// Keep the database sync contract aligned with the dashboard Stripe webhook.
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../../../supabase';

export class ProductLimitConfigurationError extends Error {}

/** A configured but unknown code is an error, never an uncapped fallback. */
export async function resolveProductLimits(
  supabase: SupabaseClient<Database>,
  metadata: Record<string, string>,
) {
  const code = metadata.limit_code;
  if (!code || code !== code.trim())
    throw new ProductLimitConfigurationError(
      'Missing or invalid product limit_code metadata',
    );
  const { data, error } = await supabase
    .from('limits')
    .select('*')
    .eq('code', code)
    .single();
  if (error && error.code !== 'PGRST116') throw error;
  if (!data)
    throw new ProductLimitConfigurationError(
      `Unknown product limit_code: ${code}`,
    );
  return data;
}

/** Read current Stripe state, never a webhook's potentially stale snapshot. */
async function resolveTeamEntitlement(
  stripe: Stripe,
  customerId: string,
  supabase: SupabaseClient<Database>,
) {
  const subscriptions = await stripe.subscriptions.list({
    customer: customerId,
    status: 'all',
    limit: 100,
  });
  const active = subscriptions.data.filter(
    (s) => s.status === 'active' || s.status === 'trialing',
  );
  if (subscriptions.has_more || active.length > 1)
    throw new ProductLimitConfigurationError(
      'Cannot verify a unique active billing subscription',
    );
  if (active.length === 0) return null;
  const subscription = await stripe.subscriptions.retrieve(active[0].id, {
    expand: ['items.data.price.product'],
  });
  if (subscription.status !== 'active' && subscription.status !== 'trialing')
    throw new Error('Billing subscription changed during entitlement sync');
  const candidates: {
    item: Stripe.SubscriptionItem;
    product: Stripe.Product;
  }[] = [];
  const products: { item: Stripe.SubscriptionItem; product: Stripe.Product }[] =
    [];
  for (const item of subscription.items.data) {
    const id =
      typeof item.price.product === 'string'
        ? item.price.product
        : item.price.product.id;
    if (id === process.env.STRIPE_CREDS_ADDON_PRODUCT_ID) continue;
    const product =
      typeof item.price.product === 'string'
        ? await stripe.products.retrieve(id)
        : item.price.product;
    if ('deleted' in product && product.deleted)
      throw new ProductLimitConfigurationError(
        'Deleted billing subscription product',
      );
    products.push({ item, product });
    if (
      id === process.env.STRIPE_API_PRODUCT_ID ||
      product.metadata.limit_code !== undefined
    ) {
      candidates.push({ item, product });
    }
  }
  // A single custom product still requires an explicit catalog code. Only a
  // verified catalog record with null X caps is uncapped.
  if (candidates.length === 0 && products.length === 1)
    candidates.push(products[0]);
  if (candidates.length !== 1)
    throw new ProductLimitConfigurationError(
      'Cannot verify a unique entitlement product',
    );
  const { item, product } = candidates[0];
  const plan = await resolveProductLimits(supabase, product.metadata);
  if (
    product.id === process.env.STRIPE_API_PRODUCT_ID &&
    plan.x_post_limit !== null
  )
    throw new ProductLimitConfigurationError(
      'Legacy products must be uncapped',
    );
  const limits = {
    total: plan.x_post_limit,
    links: plan.x_link_post_limit,
    limitId: plan.id,
  };
  const start = item.current_period_start;
  const end = item.current_period_end;
  const now = Date.now() / 1000;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start > now ||
    end <= now ||
    end <= start
  ) {
    throw new Error('Invalid active billing period');
  }
  return {
    subscriptionId: subscription.id,
    start: new Date(start * 1000).toISOString(),
    end: new Date(end * 1000).toISOString(),
    status: subscription.status,
    ...limits,
  };
}

export async function syncTeamEntitlement(
  supabase: SupabaseClient<Database>,
  stripe: Stripe,
  teamId: string,
  customerId: string,
) {
  const observedAt = new Date().toISOString();
  let entitlement: Awaited<ReturnType<typeof resolveTeamEntitlement>>;
  try {
    entitlement = await resolveTeamEntitlement(stripe, customerId, supabase);
  } catch (error) {
    if (error instanceof ProductLimitConfigurationError) {
      const { error: syncError } = await supabase.rpc('sync_team_entitlement', {
        p_team_id: teamId,
        p_status: 'unavailable',
        p_observed_at: observedAt,
      });
      if (syncError) throw syncError;
    }
    throw error;
  }
  const { data, error } = await supabase.rpc('sync_team_entitlement', {
    p_team_id: teamId,
    p_status: entitlement?.status ?? 'inactive',
    p_observed_at: observedAt,
    ...(entitlement && {
      p_subscription_id: entitlement.subscriptionId,
      p_start_at: entitlement.start,
      p_end_at: entitlement.end,
      p_limit_id: entitlement.limitId,
    }),
  });
  if (error) throw error;
  return { entitlement, applied: data };
}
