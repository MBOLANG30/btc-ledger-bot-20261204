// BTC Ledger bot: patient scale-in, slow exit, no rebuy.
//
// Idea (see STRATEGY.md): the score is final BTC times (1 - worst drawdown), so a
// trade must earn more than the drawdown it risks, and every trade pays 0.3% plus a
// one-candle fill lag. On the practice window the naive momentum baseline churned
// 440 trades, paid 0.23 BTC in fees and scored 0.62. This bot trades at most a
// handful of times: it buys a modest 20% of holdings in each asset at the open,
// adds 20% once to the single strongest asset after it proves itself (+2% above
// its fill), and exits an asset for good when its 6-hour return falls below -4%
// (or its 90-minute return below -3%). No rebuys: after an exit the money stays
// in BTC. No randomness, no network, no clock: every decision is a pure function
// of the candle lines seen so far, so two runs agree byte for byte.
//
// Money is tracked in exact integers (BigInt, pBTC), mirroring the replay's own
// bookkeeping: a buy's spend is fixed when decided, a fill settles at the next
// candle's open, a sell's quantity is fixed when decided. Signal ratios are plain
// floating point on closes; they only choose between buy, sell and hold.

const STEP_MS = 15 * 60 * 1000;
const START_PBTC = 1000000000000n;
const QTY_PER_UNIT = 1000000000000n;
const BASE_PCT = 20;
const ADD_PCT = 20;
const ADD_TRIG_NUM = 10200n;
const ADD_TRIG_DEN = 10000n;
const EXIT_RET_24 = -0.04;
const CRASH_RET_6 = -0.03;
const LOOKBACK_24 = 24;
const LOOKBACK_6 = 6;
const NO_BUY_AFTER_STEP = 270;
const UNIVERSE = ['ETH', 'SOL', 'RAY'];
const HOLD_LINE = '{"action":"hold"}\n';

const value = (qty, price) => (qty * price) / QTY_PER_UNIT;
const afterFee = (x) => (x * 9970n) / 10000n;
const isDigits = (s) => typeof s === 'string' && /^[0-9]{1,30}$/.test(s);

/** Per-asset state: closes seen, fill price of the base buy, stage, pending order. */
interface AssetState {
  closes: bigint[];
  peak: bigint;
  entry: bigint;
  stage: number;
  entered: boolean;
  exited: boolean;
  pending: { side: 'buy' | 'sell'; amount: bigint; t: number } | null;
}

const states = new Map<string, AssetState>();
let balance = START_PBTC;
const quantities = new Map<string, bigint>(UNIVERSE.map((a) => [a, 0n]));
const latest = new Map<string, bigint>();
let firstT: number | null = null;

function stateOf(asset: string): AssetState {
  let s = states.get(asset);
  if (s === undefined) {
    s = { closes: [], peak: 0n, entry: 0n, stage: 0, entered: false, exited: false, pending: null };
    states.set(asset, s);
  }
  return s;
}

function equity(): bigint {
  let e = balance;
  for (const [a, q] of quantities) {
    if (q > 0n) e += value(q, latest.get(a) as bigint);
  }
  return e;
}

function waitingBuys(): bigint {
  let w = 0n;
  for (const s of states.values()) {
    if (s.pending !== null && s.pending.side === 'buy') w += s.pending.amount;
  }
  return w;
}

/** 24- or 6-period simple return ending at the newest close, or null when too few. */
function periodReturn(closes: bigint[], n: number): number | null {
  const i = closes.length - 1;
  if (i < n) return null;
  return Number(closes[i]) / Number(closes[i - n]) - 1;
}

/** The strongest asset by 24-period return among base-held positions, or null. */
function strongest(): string | null {
  let best: string | null = null;
  let bestR = -Infinity;
  for (const a of UNIVERSE) {
    const s = states.get(a);
    if (s === undefined || s.stage !== 1 || (quantities.get(a) as bigint) === 0n) continue;
    const r = periodReturn(s.closes, LOOKBACK_24);
    if (r !== null && r > bestR) {
      bestR = r;
      best = a;
    }
  }
  return best;
}

function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD_LINE;
  }
  if (c === null || typeof c !== 'object') return HOLD_LINE;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !UNIVERSE.includes(asset) ||
    !Number.isSafeInteger(t) ||
    !isDigits(open as string) ||
    !isDigits(close as string)
  ) {
    return HOLD_LINE;
  }
  const tNum = t as number;
  if (firstT === null) firstT = tNum;
  const step = Math.floor((tNum - firstT) / STEP_MS);
  const o = BigInt(open as string);
  const k = BigInt(close as string);
  const s = stateOf(asset);

  // Settle this asset's pending order: it filled at this candle's open when this
  // is the very next step; a later line means the replay rejected it (no candle),
  // so a rejected base buy may be retried while the window is still young.
  const pd = s.pending;
  if (pd !== null) {
    if (tNum === pd.t + STEP_MS) {
      if (pd.side === 'buy') {
        const q = (afterFee(pd.amount) * QTY_PER_UNIT) / o;
        if (q > 0n) {
          balance -= pd.amount;
          quantities.set(asset, (quantities.get(asset) as bigint) + q);
          s.stage += 1;
          if (s.stage === 1) s.entry = o;
        }
      } else {
        const gross = value(pd.amount, o);
        balance += afterFee(gross);
        quantities.set(asset, (quantities.get(asset) as bigint) - pd.amount);
        if ((quantities.get(asset) as bigint) === 0n) s.stage = 0;
      }
    } else if (pd.side === 'buy') {
      s.entered = false;
    }
    s.pending = null;
  }

  latest.set(asset, k);
  s.closes.push(k);
  const held = (quantities.get(asset) as bigint) > 0n;
  if (held && k > s.peak) s.peak = k;
  const e = equity();
  const r24 = periodReturn(s.closes, LOOKBACK_24);
  const r6 = periodReturn(s.closes, LOOKBACK_6);

  // Exit for good: a 6-hour slide of 4% or a 90-minute crash of 3%. No rebuy.
  if (held && ((r24 !== null && r24 < EXIT_RET_24) || (r6 !== null && r6 < CRASH_RET_6))) {
    const want = e;
    const q = (want * QTY_PER_UNIT) / k;
    const have = quantities.get(asset) as bigint;
    const sellQty = q >= have ? have : q;
    s.pending = { side: 'sell', amount: sellQty, t: tNum };
    s.exited = true;
    s.peak = 0n;
    return '{"action":"sell","pct":100}\n';
  }

  // Scale-in, once, to the single strongest base-held asset: +20% when its close
  // stands 2% above the open its base buy filled at. Only while steps remain.
  if (
    held &&
    s.stage === 1 &&
    s.entry > 0n &&
    step <= NO_BUY_AFTER_STEP &&
    k * ADD_TRIG_DEN > s.entry * ADD_TRIG_NUM &&
    strongest() === asset
  ) {
    const spend = (e * BigInt(ADD_PCT)) / 100n;
    if (spend > 0n && spend <= balance - waitingBuys()) {
      s.pending = { side: 'buy', amount: spend, t: tNum };
      return `{"action":"buy","pct":${ADD_PCT}}\n`;
    }
  }

  // Open: 20% of holdings in each asset on the first steps, nothing after.
  // The step <= 2 window only matters when the step-0 buy was rejected for a
  // missing next candle; on gapless data it fires exactly once, at step 0.
  if (!s.entered && !s.exited && step <= 2) {
    const spend = (e * BigInt(BASE_PCT)) / 100n;
    if (spend > 0n && spend <= balance - waitingBuys()) {
      s.pending = { side: 'buy', amount: spend, t: tNum };
      s.entered = true;
      return `{"action":"buy","pct":${BASE_PCT}}\n`;
    }
  }

  return HOLD_LINE;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  const out = decide(line);
  if (!process.stdout.write(out)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
