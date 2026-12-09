import { afterEach, describe, expect, mock, test } from "bun:test";
import { reserveTeamCredit } from "./credit-allocations";
import { historicalXLink } from "./backfill-team-credit-usage";

const flag = "QUICKSTART_X_ENFORCEMENT_ENABLED";
const original = process.env[flag];
afterEach(() => {
  if (original === undefined) delete process.env[flag];
  else process.env[flag] = original;
});

const scope = {
  teamId: "team",
  postId: "post",
  accountId: "account",
  slot: "post",
  quickstartX: true,
};
const db = (reply: unknown) => {
  const rpc = mock((_name: string, _args: unknown) => ({
    abortSignal: async () => reply,
  }));
  return { rpc, client: { rpc } as never };
};

describe("team credit admission", () => {
  test("records in shadow without a flag and after explicitly turning it off", async () => {
    for (const value of [undefined, "false"]) {
      if (value === undefined) delete process.env[flag];
      else process.env[flag] = value;
      const { client, rpc } = db({
        data: { status: "admitted", id: 1 },
        error: null,
      });
      const hold = await reserveTeamCredit(client, scope, true);
      if (!hold || !("transition" in hold))
        throw new Error("Missing reservation");
      expect(rpc).toHaveBeenCalledWith(
        "reserve_team_credit",
        expect.objectContaining({ p_enforce: false, p_has_link: true }),
      );
      await hold.transition("released");
      expect(rpc).toHaveBeenCalledWith(
        "transition_team_credit",
        expect.objectContaining({ p_id: 1, p_status: "released" }),
      );
    }
  });

  test("an unavailable ledger fails closed only for enforced Quickstart X", async () => {
    process.env[flag] = "true";
    const { client } = db({ data: null, error: { message: "unavailable" } });
    await expect(reserveTeamCredit(client, scope)).rejects.toMatchObject({
      details: { code: "quota_unavailable" },
    });
    await expect(
      reserveTeamCredit(client, { ...scope, quickstartX: false }),
    ).resolves.toBeNull();
    delete process.env[flag];
    await expect(reserveTeamCredit(client, scope)).resolves.toBeNull();
  });

  test("initializes a missing billing period and retries admission once", async () => {
    const reply = mock()
      .mockResolvedValueOnce({ data: { status: "quota_unavailable" } })
      .mockResolvedValueOnce({ data: { status: "admitted", id: 1 } });
    const rpc = mock(() => ({ abortSignal: reply }));
    const initialize = mock(async () => {});
    const hold = await reserveTeamCredit(
      { rpc } as never,
      scope,
      false,
      "text",
      initialize,
    );
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(hold).toHaveProperty("transition");
  });
});

test("historical classification uses final request text before any acknowledged reconstruction", () => {
  const fallback = mock(() => ({
    caption: "https://example.com",
    premium: false,
  }));
  expect(
    historicalXLink(
      { requests: [{ postRequest: { text: "plain" } }] },
      fallback,
    ),
  ).toBe(false);
  expect(fallback).not.toHaveBeenCalled();
  expect(
    historicalXLink({
      requests: [{ postRequest: { text: "https://example.com" } }],
    }),
  ).toBe(true);
  expect(historicalXLink(null)).toBeUndefined();
  expect(historicalXLink(null, fallback)).toBe(true);
});
