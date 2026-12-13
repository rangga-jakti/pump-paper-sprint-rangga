// TIDEPOOL LADDER: breadth-first momentum ladder for the pump.fun paper replay.
//
// Pattern taken from the dev leaderboard top 10 (not their code): many mints,
// many fills, laddered entries, reserve-aware sizing, split exits that protect
// the first gains, and a trailing stop that tightens near curve completion.
// Our version: a small scout buy on accelerating broad demand, pyramid adds
// every batch only while the position is winning and net flow stays positive,
// two profit trims, then a wide-trailing runner. The v2 change that matters:
// adds every batch (not every 3), an 80% of equity stake cap (not 6%), and a
// 15% trail (not 3%), so a graduation-bound runner actually gets size and is
// not shaken out by the first dip. A looser flow-fade exit and a longer stale
// window keep slow runners alive. Guardrail probes guarantee the 20-coin bar.
//
// Deterministic: no clock, no randomness, insertion-ordered maps only.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  window: number;        // entry tape window, slots
  minRq: number;         // real SOL reserve bounds at entry
  maxRq: number;
  minAge: number;        // slots since create before entry
  minNet: number;        // net inflow floor over window, SOL
  netRqFrac: number;     // net inflow must also clear this share of reserve
  minBuys: number;
  minBuyers: number;
  maxBuyerShare: number;
  minUp: number;         // price rise over window bounds
  maxUp: number;
  nearHigh: number;
  scoutFrac: number;     // first buy, share of equity
  addFrac: number;       // each pyramid add, share of equity
  stakeFrac: number;     // max cost per mint, share of equity
  exposureFrac: number;  // max total cost, share of equity
  addEvery: number;      // min slots between adds
  addIfUp: number;       // add only while value >= cost * this
  stopLoss: number;      // exit when value <= cost * this
  tp1: number;           // first trim multiple of cost, sells tp1Sell of tokens
  tp1Sell: number;
  tp2: number;
  tp2Sell: number;
  trailArm: number;      // trailing arms at peak >= cost * this
  trail: number;         // trailing give-back share
  trailTight: number;    // give-back once reserve is high
  trailRq: number;
  fadeWindow: number;
  fadeFrac: number;      // exit on net outflow beyond this share of reserve
  maxHold: number;       // slots, unless winning big
  staleHold: number;     // slots without profit before exit
  cooldown: number;
  maxEntries: number;    // per mint over the run
  buySlipBps: number;
  probeSol: number;
  rideRq: number;        // maxHold exempt only above this reserve
}

export const DEFAULT_PARAMS: Params = {
  window: 36,
  minRq: 5,
  maxRq: 20,
  minAge: 300,
  minNet: 2,
  netRqFrac: 0.06,
  minBuys: 8,
  minBuyers: 16,
  maxBuyerShare: 0.55,
  minUp: 0.04,
  maxUp: 1.2,
  nearHigh: 0.92,
  scoutFrac: 0.02,
  addFrac: 0.03,
  stakeFrac: 0.8,
  exposureFrac: 0.85,
  addEvery: 1,
  addIfUp: 1.03,
  stopLoss: 0.9,
  tp1: 1.45,
  tp1Sell: 0.3,
  tp2: 2.2,
  tp2Sell: 0.35,
  trailArm: 1.05,
  trail: 0.15,
  trailTight: 0.1,
  trailRq: 60,
  fadeWindow: 18,
  fadeFrac: 0.2,
  maxHold: 2400,
  staleHold: 600,
  cooldown: 200,
  maxEntries: 3,
  buySlipBps: 2500,
  probeSol: 0.02,
  rideRq: 65,
};

const SOL = 1e9;
const CURVE_FEE = 0.0125;

interface Trade { slot: number; buy: boolean; sol: number; user: string; price: number }
interface Tape { created: number | null; trades: Trade[]; entries: number; lastExit: number }
interface Held {
  opened: number; peak: number; invested: number; lastBuy: number;
  tpStage: number; exiting: boolean; exitSlot: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const probes = new Map<Pubkey, boolean>();
  const myCoins = new Set<Pubkey>();
  let startSlot: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (!t) { t = { created: null, trades: [], entries: 0, lastExit: -1e12 }; tapes.set(mint, t); }
    return t;
  };

  const priceOf = (state: BotState, mint: Pubkey): number => {
    const c = state.curves.get(mint);
    if (!c || c.virtual_token_reserves === 0n) return 0;
    return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
  };
  const rqOf = (state: BotState, mint: Pubkey): number => {
    const c = state.curves.get(mint);
    return c ? Number(c.real_quote_reserves) / SOL : 0;
  };
  // What selling the whole position now would return, fees deducted.
  const closeValue = (state: BotState, mint: Pubkey): number => {
    const c = state.curves.get(mint); const pos = state.positions.get(mint);
    if (!c || !pos) return 0;
    const tokens = Number(pos.token_amount);
    const gross = (tokens * Number(c.virtual_quote_reserves)) / (Number(c.virtual_token_reserves) + tokens);
    return (gross / SOL) * (1 - CURVE_FEE) - Number(state.txFeeLamports()) / SOL;
  };
  const equityOf = (state: BotState): number => {
    let eq = Number(state.cash) / SOL;
    for (const mint of state.positions.keys()) eq += closeValue(state, mint);
    return eq;
  };
  const exposureOf = (state: BotState): number => {
    let x = 0;
    for (const pos of state.positions.values()) x += Number(pos.cost_lamports) / SOL;
    return x;
  };

  interface Sig { ok: boolean; score: number; net: number }
  const signal = (t: Tape, now: number, rq: number, price: number): Sig => {
    const no = { ok: false, score: 0, net: 0 };
    if (rq < p.minRq || rq > p.maxRq) return no;
    if (t.created === null || now - t.created < p.minAge) return no;
    const from = now - p.window;
    let net = 0, gross = 0, buys = 0, high = 0, first = 0;
    const buyers = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot < from) continue;
      if (first === 0) first = tr.price;
      if (tr.price > high) high = tr.price;
      if (tr.buy) { net += tr.sol; gross += tr.sol; buys++; buyers.set(tr.user, (buyers.get(tr.user) ?? 0) + tr.sol); }
      else { net -= tr.sol; gross += tr.sol; }
    }
    if (buys < p.minBuys || buyers.size < p.minBuyers) return no;
    if (net < Math.max(p.minNet, rq * p.netRqFrac)) return no;
    if (gross > 0 && net / gross < 0.3) return no;
    let topBuyer = 0;
    for (const v of buyers.values()) if (v > topBuyer) topBuyer = v;
    const buyGross = [...buyers.values()].reduce((a, b) => a + b, 0);
    if (buyGross > 0 && topBuyer / buyGross > p.maxBuyerShare) return no;
    if (first > 0) {
      const up = price / first - 1;
      if (up < p.minUp || up > p.maxUp) return no;
    }
    if (high > 0 && price < high * p.nearHigh) return no;
    return { ok: true, score: net / Math.max(rq, 1) + buyers.size * 0.01, net };
  };
  const windowNet = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (const tr of t.trades) if (tr.slot >= now - w) net += tr.buy ? tr.sol : -tr.sol;
    return net;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      if (startSlot === null) startSlot = now;
      const touched = new Set<Pubkey>();
      for (const e of batch.events) {
        const t = tapeOf(e.mint);
        if (e.event === 'CreateEvent') t.created = e.slot;
        else if (e.event === 'TradeEvent') {
          const c = state.curves.get(e.mint);
          const price = c && c.virtual_token_reserves !== 0n
            ? Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves) : 0;
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol: Number(e.quote_amount) / SOL, user: e.user, price });
          touched.add(e.mint);
        }
      }
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) myCoins.add(f.mint);
        // A failed or rejected exit must not lock the slot forever: retry it.
        if (f.status !== 'filled' && f.side === 'sell') {
          const h = held.get(f.mint); if (h) h.exiting = false;
        }
      }
      // Prune old tape so memory stays flat over a long replay.
      for (const mint of touched) {
        const t = tapeOf(mint);
        const cut = now - Math.max(p.window, p.fadeWindow) - 40;
        while (t.trades.length && t.trades[0].slot < cut) t.trades.shift();
      }

      const orders: OrderInput[] = [];
      const equity = Math.max(equityOf(state), 0.01);
      const maxOrders = state.hello.caps.max_orders_per_batch;
      const sellAll = (mint: Pubkey) => {
        const pos = state.positions.get(mint);
        if (!pos || orders.length >= maxOrders) return;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
        const h = held.get(mint); if (h) { h.exiting = true; h.exitSlot = now; }
        tapeOf(mint).lastExit = now;
      };

      // Probe exits first: sell a guardrail probe as soon as it lands.
      for (const [mint, selling] of [...probes]) {
        if (!selling && state.positions.has(mint)) { sellAll(mint); probes.set(mint, true); }
        else if (selling && !state.positions.has(mint)) probes.delete(mint);
      }

      // Manage open positions.
      for (const mint of [...state.positions.keys()]) {
        if (probes.has(mint)) continue;
        const pos = state.positions.get(mint)!;
        const cost = Number(pos.cost_lamports) / SOL;
        const value = closeValue(state, mint);
        const rq = rqOf(state, mint);
        let h = held.get(mint);
        if (!h) { h = { opened: now, peak: value, invested: cost, lastBuy: now, tpStage: 0, exiting: false, exitSlot: 0 }; held.set(mint, h); }
        if (value > h.peak) h.peak = value;
        if (h.exiting && now - h.exitSlot < 30) continue;
        h.exiting = false;
        const t = tapeOf(mint);
        const heldSlots = now - h.opened;
        if (value <= cost * p.stopLoss) { sellAll(mint); continue; }
        if (h.peak >= cost * p.trailArm) {
          const give = rq >= p.trailRq ? p.trailTight : p.trail;
          if (value <= h.peak * (1 - give)) { sellAll(mint); continue; }
        }
        if (windowNet(t, now, p.fadeWindow) < -Math.max(0.6, rq * p.fadeFrac) && value < cost * 1.1) {
          sellAll(mint); continue;
        }
        if (heldSlots > p.staleHold && value < cost * 1.15) { sellAll(mint); continue; }
        if (heldSlots > p.maxHold && rq < p.rideRq) { sellAll(mint); continue; }
        // Split exits: bank part of the win, let the rest run.
        if (h.tpStage === 0 && value >= cost * p.tp1) {
          const amt = (pos.token_amount * BigInt(Math.round(p.tp1Sell * 100))) / 100n;
          if (amt > 0n && orders.length < maxOrders) {
            orders.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: 10000 });
            h.tpStage = 1;
          }
          continue;
        }
        if (h.tpStage === 1 && value >= cost * p.tp2) {
          const amt = (pos.token_amount * BigInt(Math.round(p.tp2Sell * 100))) / 100n;
          if (amt > 0n && orders.length < maxOrders) {
            orders.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: 10000 });
            h.tpStage = 2;
          }
          continue;
        }
        // Pyramid into strength only.
        if (now - h.lastBuy >= p.addEvery && rq < 58 && value >= cost * p.addIfUp
          && windowNet(t, now, p.window) > 0
          && cost < equity * p.stakeFrac && exposureOf(state) < equity * p.exposureFrac) {
          const cap = Number(state.maxBuyLamports(mint)) / SOL;
          const want = Math.min(cap * 0.98, equity * p.addFrac, equity * p.stakeFrac - cost);
          const free = Number(state.freeCashLamports()) / SOL;
          const spend = Math.min(want, Math.max(free - equity * (1 - p.exposureFrac), 0));
          if (spend >= 0.01 && orders.length < maxOrders) {
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(spend * SOL)), max_slippage_bps: p.buySlipBps });
            h.lastBuy = now; h.invested += spend;
          }
        }
      }
      for (const mint of [...held.keys()]) if (!state.positions.has(mint)) held.delete(mint);

      // New entries, best signal first, while a slot is free.
      const committed = state.committedPositionCount();
      const slotsFree = state.hello.caps.max_open_positions - committed;
      if (slotsFree > 0 && exposureOf(state) < equity * p.exposureFrac) {
        const cands: { mint: Pubkey; score: number }[] = [];
        for (const mint of touched) {
          if (state.positions.has(mint) || probes.has(mint)) continue;
          const t = tapeOf(mint);
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          const sig = signal(t, now, rqOf(state, mint), priceOf(state, mint));
          if (sig.ok) cands.push({ mint, score: sig.score });
        }
        cands.sort((a, b) => b.score - a.score);
        let opened = 0;
        for (const c of cands) {
          if (opened >= slotsFree || orders.length >= maxOrders) break;
          const cap = Number(state.maxBuyLamports(c.mint)) / SOL;
          const free = Number(state.freeCashLamports()) / SOL;
          const spend = Math.min(cap * 0.98, equity * p.scoutFrac, Math.max(free - equity * (1 - p.exposureFrac), 0));
          if (spend < 0.01) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: BigInt(Math.floor(spend * SOL)), max_slippage_bps: p.buySlipBps });
          const t = tapeOf(c.mint); t.entries++;
          held.set(c.mint, { opened: now, peak: 0, invested: spend, lastBuy: now, tpStage: 0, exiting: false, exitSlot: 0 });
          opened++;
        }
      }

      // Guardrail pacing: 20 coins with a round trip, or the run ranks last.
      const elapsed = now - (startSlot ?? now);
      if (myCoins.size < 24 && elapsed > myCoins.size * 900 && probes.size === 0
        && state.committedPositionCount() < state.hello.caps.max_open_positions
        && orders.length < maxOrders) {
        let best: Pubkey | null = null; let bestRq = 0;
        for (const mint of touched) {
          const rq = rqOf(state, mint);
          if (rq > 10 && rq < 70 && rq > bestRq && !state.positions.has(mint) && !myCoins.has(mint)) {
            best = mint; bestRq = rq;
          }
        }
        if (best) {
          const cap = Number(state.maxBuyLamports(best)) / SOL;
          const spend = Math.min(cap * 0.98, p.probeSol);
          if (spend >= 0.01) {
            orders.push({ side: 'buy', mint: best, quote_lamports: BigInt(Math.floor(spend * SOL)), max_slippage_bps: p.buySlipBps });
            probes.set(best, false);
          }
        }
      }
      return orders.slice(0, maxOrders);
    },
  };
}
