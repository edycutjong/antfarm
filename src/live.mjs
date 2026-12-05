// Live-race gate: pure decisions, no I/O. The numbers it reads live in the database (table `budget`, `live_log`),
// so a kill switch or a cap changes without a deploy. Order of checks = what the visitor should be told first.
import tiers from '../data/tiers.json' with { type: 'json' };
import live from '../data/live.json' with { type: 'json' };
import { CREDITS_PER_USD } from './cost.mjs';

export const LIVE_OPTIONS = live.options;
export const liveCaps = () => Object.fromEntries(tiers.ants.map((a) => [a.ant, a.live_usd_cap ?? a.usd_cap]));
/** What one live race may cost at most: every ant's cap. The budget is reserved up front and settled to the real estimate. */
export const worstCaseUsd = () => Object.values(liveCaps()).reduce((s, x) => s + x, 0);
export const usdToCredits = (usd) => usd * CREDITS_PER_USD;

const money = (x) => '$' + Number(x).toFixed(Number(x) < 0.1 ? 4 : 2);

/** budget: row of `budget`; usedToday/ipUsedToday: live races started today (UTC); reserve: worst-case usd of one race. */
export function decide({ budget, usedToday, ipUsedToday, reserve }) {
  if (!budget.live_enabled) {
    return { ok: false, reason: 'closed', message: budget.note || 'Live racing is closed right now: the demo-budget switch is off. The replays on this page are recordings of real races.' };
  }
  if (Number(budget.est_usd_spent) + reserve > Number(budget.est_usd_cap) + 1e-12) {
    return { ok: false, reason: 'budget', message: `The demo budget cannot cover another race: ${money(budget.est_usd_spent)} of ${money(budget.est_usd_cap)} spent (estimated), and one race can cost up to ${money(reserve)}. The replays on this page are recordings of real races.` };
  }
  if (usedToday >= budget.global_daily) {
    return { ok: false, reason: 'global', message: budget.global_daily === 0 ? 'Live races are paused: the daily cap is set to 0. The replays on this page are recordings of real races.' : `Today's ${budget.global_daily} live ${budget.global_daily === 1 ? 'race is' : 'races are'} used up (the count resets at 00:00 UTC). The replays on this page are recordings of real races.` };
  }
  if (ipUsedToday >= budget.per_ip_daily) {
    return { ok: false, reason: 'per_ip', message: budget.per_ip_daily === 0 ? 'Live races are paused: the per-connection daily cap is set to 0. The replays on this page are recordings of real races.' : `You have used today's ${budget.per_ip_daily} live ${budget.per_ip_daily === 1 ? 'race' : 'races'} from this connection (the count resets at 00:00 UTC). The replays on this page are recordings of real races.` };
  }
  return { ok: true, reason: 'open', message: 'Live racing is open.' };
}

export const findOption = (id) => LIVE_OPTIONS.find((o) => o.id === id) ?? null;
