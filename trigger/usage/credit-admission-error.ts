export class CreditAdmissionError extends Error {
  constructor(
    public details: { code: string; cap?: number; reset_at?: string },
  ) {
    super(
      details.code === "quota_general"
        ? `Post limit (${details.cap}) reached; resets ${details.reset_at}`
        : details.code === "quota_total"
          ? `Quickstart X total limit (${details.cap}) reached; resets ${details.reset_at}`
          : details.code === "quota_link"
            ? `Quickstart X linked-post limit (${details.cap}) reached; resets ${details.reset_at}`
            : "Publication pending reconciliation or quota state unavailable",
    );
  }
}
