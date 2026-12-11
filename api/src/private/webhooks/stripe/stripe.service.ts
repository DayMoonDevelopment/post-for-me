import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';

import { KyselyService } from '../../../kysely/kysely.service';

import { StripeSyncService } from './stripe-sync.service';
import { SupabaseService } from '../../../supabase/supabase.service';
import {
  ProductLimitConfigurationError,
  syncTeamSocialCreditUsagePeriod,
} from './team-social-credit-usage-period';

@Injectable()
export class StripeWebhookService {
  private readonly logger = new Logger(StripeWebhookService.name);
  private readonly stripe: Stripe;
  private readonly webhookSecret: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly kysely: KyselyService,
    private readonly syncService: StripeSyncService,
    private readonly supabase: SupabaseService,
  ) {
    const secretKey = this.configService.get<string>('STRIPE_SECRET_KEY');
    const webhookSecret = this.configService.get<string>(
      'STRIPE_WEBHOOK_SECRET',
    );

    if (!secretKey) {
      throw new Error('STRIPE_SECRET_KEY is not defined');
    }
    if (!webhookSecret) {
      throw new Error('STRIPE_WEBHOOK_SECRET is not defined');
    }

    // Pin the API version explicitly so SDK upgrades don't silently shift
    // response shapes. This matches what stripe@18.x is built against —
    // bump in lockstep when upgrading the SDK and re-running tests.
    this.stripe = new Stripe(secretKey, {
      typescript: true,
      apiVersion: '2025-08-27.basil',
    });
    this.webhookSecret = webhookSecret;
  }

  constructEvent(rawBody: Buffer, signature: string): Stripe.Event {
    return this.stripe.webhooks.constructEvent(
      rawBody,
      signature,
      this.webhookSecret,
    );
  }

  async handleEvent(event: Stripe.Event): Promise<void> {
    // The mirror is current-state, not an event log — we don't persist
    // the envelope. Upserts in applyEvent are idempotent on replay; if
    // the mirror drifts, recover with `bun run stripe:sync`.
    try {
      const results = await Promise.allSettled([
        this.syncService.applyEvent(this.kysely.db, event),
        this.syncCreditUsagePeriod(event),
      ]);
      const failures = results.filter((result) => result.status === 'rejected');
      if (failures.length === 1) throw failures[0].reason;
      if (failures.length > 1)
        throw new AggregateError(
          failures.map<unknown>((failure) => failure.reason),
        );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Failed to apply stripe event ${event.id} (${event.type}): ${message}`,
      );
      throw err;
    }
  }

  private async syncCreditUsagePeriod(event: Stripe.Event) {
    if (
      event.type !== 'customer.subscription.created' &&
      event.type !== 'customer.subscription.updated' &&
      event.type !== 'customer.subscription.deleted'
    )
      return;
    const customer = event.data.object.customer;
    const customerId = typeof customer === 'string' ? customer : customer.id;
    const db = this.supabase.supabaseServiceRole;
    const { data: team, error } = await db
      .from('teams')
      .select('id')
      .eq('stripe_customer_id', customerId)
      .maybeSingle();
    if (error) throw error;
    if (!team)
      throw new Error(
        'Cannot resolve team for social credit usage period sync',
      );
    try {
      await syncTeamSocialCreditUsagePeriod(
        db,
        this.stripe,
        team.id,
        customerId,
        event.data.object.id,
      );
    } catch (error) {
      if (!(error instanceof ProductLimitConfigurationError)) throw error;
      this.logger.warn(
        `Social credit policy unavailable for ${team.id}: ${error.message}`,
      );
    }
  }
}
