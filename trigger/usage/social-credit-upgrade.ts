type Policy = {
  code: string;
  version: string;
  credits: number | null;
  upgrade_to_code: string | null;
  upgrade_to_version: string | null;
};

export const policyKey = (code: string, version: string) =>
  JSON.stringify([code, version]);

export function selectPolicyUpgrade<T extends Policy>(
  active: T,
  policies: ReadonlyMap<string, T>,
  usage: number,
  scheduledKey?: string,
): T | undefined {
  if (active.credits === null || usage <= active.credits) return;
  const path: T[] = [];
  const seen = new Set([policyKey(active.code, active.version)]);
  let current = active;
  while (current.upgrade_to_code && current.upgrade_to_version) {
    const key = policyKey(current.upgrade_to_code, current.upgrade_to_version);
    const next = policies.get(key);
    if (
      !next ||
      seen.has(key) ||
      current.credits === null ||
      (next.credits !== null && next.credits <= current.credits)
    ) {
      throw new Error(`Invalid social credit upgrade path at ${key}`);
    }
    seen.add(key);
    path.push(next);
    current = next;
  }
  const scheduled =
    scheduledKey === undefined
      ? -1
      : path.findIndex((p) => policyKey(p.code, p.version) === scheduledKey);
  // Don't replace a scheduled policy outside the configured upgrade chain.
  if (scheduledKey !== undefined && scheduled < 0) return;
  if (scheduled >= 0 && (path[scheduled].credits ?? Infinity) >= usage) return;
  const remaining = path.slice(scheduled + 1);
  return (
    remaining.find((p) => (p.credits ?? Infinity) >= usage) ?? remaining.at(-1)
  );
}
