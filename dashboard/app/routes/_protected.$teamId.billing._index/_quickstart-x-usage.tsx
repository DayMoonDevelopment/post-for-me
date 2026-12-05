import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "~/ui/card";
import type { QuickstartXUsage as Usage } from "~/lib/.server/quickstart-x-entitlements";

export function QuickstartXUsage({
  usage,
  unavailable,
}: {
  usage: Usage | null;
  unavailable: boolean;
}) {
  const verified = usage && !unavailable;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Quickstart X usage</CardTitle>
        <CardDescription>
          Shared across your team’s Quickstart projects and X accounts. Linked
          posts are a subset of total X posts, not an extra allowance.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {verified ? (
          <dl className="grid gap-6 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <dt className="text-sm text-muted-foreground">Total X posts</dt>
              <dd className="text-2xl font-semibold tabular-nums">
                {usage.total_used.toLocaleString()}{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  /{" "}
                  {usage.total_limit === null
                    ? "Uncapped"
                    : usage.total_limit.toLocaleString()}
                </span>
              </dd>
              <dd className="text-sm text-muted-foreground">
                {usage.total_held.toLocaleString()} reserved or awaiting
                reconciliation
              </dd>
            </div>
            <div className="flex flex-col gap-1">
              <dt className="text-sm text-muted-foreground">
                Of those, posts with links
              </dt>
              <dd className="text-2xl font-semibold tabular-nums">
                {usage.links_used.toLocaleString()}{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  /{" "}
                  {usage.link_limit === null
                    ? "Uncapped"
                    : usage.link_limit.toLocaleString()}
                </span>
              </dd>
              <dd className="text-sm text-muted-foreground">
                {usage.links_held.toLocaleString()} linked-post reservations
                included above
              </dd>
            </div>
          </dl>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            X usage and limits could not be verified. This does not mean your
            plan is uncapped. Please try again shortly.
          </p>
        )}
      </CardContent>
      <CardFooter className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
        {verified ? (
          <>
            <p>
              Billing period resets{" "}
              <time dateTime={usage.end_at}>
                {new Date(usage.end_at).toLocaleString("en-US", {
                  timeZone: "UTC",
                })}{" "}
                UTC
              </time>
              .
            </p>
            {!usage.backfilled_at ? (
              <p>
                Historical usage is still being initialized; these counts may be
                incomplete.
              </p>
            ) : null}
          </>
        ) : null}
        <p>
          Custom-credential projects have no Quickstart X caps. General post
          allowances still apply. Hitting an X cap does not automatically
          upgrade your plan.
        </p>
      </CardFooter>
    </Card>
  );
}
