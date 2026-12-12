// What calls would cost at API list prices; the providers themselves run on sign-in plans.
export type Priced = {
    provider?: string | null;
    model?: string | null;
    input: number | null;
    output: number | null;
    cacheRead: number | null;
};

// USD per million tokens [input, cache read, output], read 2026-12-12 from
// platform.claude.com/docs/en/about-claude/pricing and developers.openai.com/api/docs/pricing.
// Claude Code writes nearly all its uncached input to the 1-hour cache, so Claude input uses that write price.
// shortcut: one price per tier for every model version and prompt length; split a tier when its versions differ.
const PRICES: Record<string, Record<string, [number, number, number]>> = {
    claude: { opus: [8, 0.2, 20], sonnet: [4, 0.1, 10], haiku: [0.2, 0.01, 0.5] },
    codex: { sol: [2, 0.1, 10], terra: [1, 0.05, 5], luna: [0.1, 0.01, 0.5] },
};

// Null when the call reported no counts or its model has no price here, never zero.
export function cost(u: Priced): number | null {
    const price = Object.entries(PRICES[u.provider ?? ''] ?? {}).find(([tier]) =>
        u.model?.includes(tier),
    )?.[1];
    if (!price || u.input === null) return null;
    return (u.input * price[0] + u.cacheRead! * price[1] + u.output! * price[2]) / 1e6;
}

export const usd = (v: number) =>
    v > 0 && v < 0.0001
        ? '<$0.0001'
        : v.toLocaleString('en-US', {
              style: 'currency',
              currency: 'USD',
              maximumFractionDigits: v < 1 ? 4 : 2,
          });

// Null when no call has a cost; "at least" when some calls have none.
export function costLine(calls: (Priced | null)[]) {
    const known = calls.map((u) => u && cost(u)).filter((c) => c !== null);
    if (!known.length) return null;
    return `${known.length < calls.length ? 'at least ' : ''}${usd(known.reduce((a, b) => a + b, 0))}`;
}
