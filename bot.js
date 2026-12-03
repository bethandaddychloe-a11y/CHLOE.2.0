'use strict';
/* Scalping bot, server side.
   The server's job: (1) the "analysts" give a direction and a score for each pair from broker candles,
   (2) it keeps the settings, (3) it shows the numbers in the Bot tab.
   The Expert Advisor on your VPS does the trading itself (opens the stack, trails every position, steps the lot up and down),
   so open trades keep being managed even if this server is asleep or offline. The server never holds your broker password. */

const PAIRS = ['XAUUSD', 'BTCUSD', 'USTEC'];
const NAME = { XAUUSD: 'Gold', BTCUSD: 'Bitcoin', USTEC: 'Nasdaq' };
const num = (x, lo, hi, d) => { x = parseFloat(x); return isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
const r2 = x => Math.round(x * 100) / 100;

/* every setting, its limits and what it means. The Bot tab and the Expert Advisor both use these names. */
const FIELDS = {
  startLot:      { lo: 0.01, hi: 1,    d: 0.01, step: 0.01, label: 'Start lot', hint: 'The lot every new stack starts at, and the lot it falls back towards after losses.' },
  lotUp:         { lo: 0,    hi: 0.5,  d: 0.02, step: 0.01, label: 'Lot step up after a profit', hint: 'Added to the lot when a stack (all its positions together) ends in profit.' },
  lotDown:       { lo: 0,    hi: 0.5,  d: 0.01, step: 0.01, label: 'Lot step down after a loss', hint: 'Taken off the lot when a stack ends at a loss. It never goes below the minimum lot.' },
  minLot:        { lo: 0.01, hi: 1,    d: 0.01, step: 0.01, label: 'Smallest lot', hint: 'The lot never goes below this.' },
  maxLot:        { lo: 0.01, hi: 5,    d: 0.10, step: 0.01, label: 'Biggest lot', hint: 'The lot never goes above this, however many wins in a row.' },
  startPos:      { lo: 1,    hi: 30,   d: 5,    step: 1,    label: 'Positions per stack', hint: 'How many positions open together on one signal, while the account is small.' },
  addEveryUsd:   { lo: 1,    hi: 100000, d: 20, step: 1,    label: 'Add 1 position for every ($) of growth', hint: 'One more position for each time equity grows by this much above the base equity.' },
  baseEq:        { lo: 1,    hi: 100000, d: 10, step: 1,    label: 'Base equity ($)', hint: 'The account size the starting number of positions is meant for.' },
  maxPos:        { lo: 1,    hi: 40,   d: 15,   step: 1,    label: 'Most positions in a stack', hint: 'The number of positions never goes above this.' },
  trigger:       { lo: 0.05, hi: 50,   d: 0.50, step: 0.05, label: 'Profit that starts the trailing stop ($ per 0.01 lot)', hint: 'When a position is this much in profit, it stops waiting and starts trailing. Scales with the lot, so the price distance stays the same.' },
  trailPct:      { lo: 20,   hi: 100,  d: 60,   step: 5,    label: 'Trail gap (% of the trigger)', hint: 'How far behind the best price the stop follows. Smaller holds less of a pullback, bigger gives the trade more room.' },
  lockPct:       { lo: 0,    hi: 80,   d: 30,   step: 5,    label: 'Profit always locked once trailing (% of the trigger)', hint: 'Once the trailing stop starts, the stop never sits below this much profit.' },
  riskCap:       { lo: 5,    hi: 50,   d: 30,   step: 1,    label: 'Most equity the whole stack may risk (%)', hint: 'If all positions hit their stop together, you lose about this much. The bot opens fewer positions (or a smaller lot) rather than go above it.' },
  slAtr:         { lo: 0.3,  hi: 3,    d: 0.8,  step: 0.1,  label: 'Stop loss size (x ATR of the chart the bot reads)', hint: 'The stop distance is this many times the average 5 minute candle range.' },
  slMin:         { lo: 1,    hi: 6,    d: 2,    step: 0.5,  label: 'Stop is never closer than (x the trigger distance)', hint: 'Keeps the stop from being tighter than normal price noise.' },
  maxSpreadFrac: { lo: 0.1,  hi: 1,    d: 0.5,  step: 0.05, label: 'Skip when the spread is over (x the trigger distance)', hint: 'A wide spread eats the small profit a scalp aims for, so the bot waits.' },
  minScore:      { lo: 20,   hi: 90,   d: 45,   step: 5,    label: 'Analysts must agree by at least (score out of 100)', hint: 'Higher means fewer but better-agreed entries.' },
  beAt:          { lo: 0,    hi: 95,   d: 50,   step: 5,    label: 'Move the stop to breakeven at (% of the trigger, 0 = off)', hint: 'Once a position is this far towards the trigger, its stop moves up to the entry price so a trade that was winning cannot turn into a loss.' },
  giveBack:      { lo: 0,    hi: 90,   d: 50,   step: 5,    label: 'Close early if profit falls back by (% of its best, 0 = off)', hint: 'Before trailing starts: if a position was in profit and then gives back this share of its best profit, it is closed right away at the market, on the tick.' },
  streakN:       { lo: 0,    hi: 10,   d: 2,    step: 1,    label: 'Pause after this many losing stacks in a row (0 = off)', hint: 'Losing streaks usually mean a choppy market. After this many losses in a row the bot stops opening new stacks for a while.' },
  pauseMin:      { lo: 1,    hi: 240,  d: 10,   step: 1,    label: 'How long the pause lasts (minutes)', hint: 'No new stacks for this long after a losing streak. A win clears the streak.' },
  learnMin:      { lo: 10,   hi: 200,  d: 30,   step: 5,    label: 'Learning brain: stacks needed before it may veto (count)', hint: 'The brain studies every finished stack. It is not allowed to veto anything until it has seen this many, and has proven in its own test that it works.' },
  learnThr:      { lo: 0.3,  hi: 0.7,  d: 0.45, step: 0.01, label: 'Learning brain: veto a setup when its win chance is below (0.45 = 45%)', hint: 'Higher is pickier. Only used once the brain is trusted.' },
  learnEps:      { lo: 0,    hi: 50,   d: 10,   step: 5,    label: 'Learning brain: let this % of vetoed setups through so it keeps learning', hint: 'Without a few test trades it could never find out it was wrong about a setup type.' },
  chalRisk:      { lo: 0,    hi: 100000000, d: 0, step: 0.01, hidden: true, label: 'Challenge: risk per trade ($)', hint: 'Set by the Trade tab.' },
  chalGoal:      { lo: 0,    hi: 100000000, d: 0, step: 0.01, hidden: true, label: 'Challenge: goal equity', hint: 'Set by the Trade tab.' },
  dayTrades:     { lo: 0,    hi: 20,   d: 0,    step: 1,    hidden: true, label: 'Challenge: trades per day', hint: 'Set by the Trade tab.' },
  tpR:           { lo: 0,    hi: 10,   d: 0,    step: 0.1,  hidden: true, label: 'Challenge: reward in x risk', hint: 'Set by the Trade tab.' },
  cooldown:      { lo: 0,    hi: 3600, d: 20,   step: 5,    label: 'Wait after a stack closes (seconds)', hint: 'Pause before the next stack on the same pair.' },
  dayLoss:       { lo: 2,    hi: 90,   d: 25,   step: 1,    label: 'Stop for the day after losing (% of the day-start equity)', hint: 'No new stacks for the rest of the day once equity is this far below where the day began.' },
  ddStop:        { lo: 5,    hi: 90,   d: 40,   step: 1,    label: 'Stop the bot after a drop of (% from the equity peak)', hint: 'Safety stop: the bot switches itself off and (if ticked) closes everything.' },
  targetEq:      { lo: 0,    hi: 100000000, d: 0, step: 10,  label: 'Target equity ($, 0 = none)', hint: 'The bot stops and (if ticked) closes everything when equity reaches this.' },
};
const FLAGS = { closeOnStop: true, news: true, fast: true, learn: false };
const KEYS = Object.keys(FIELDS);

module.exports = function makeBot(D) {
  const { state, saveState, telegram, E, ENV } = D;
  const eaKey = () => ENV.EA_KEY || '';

  function init() {
    const b = state.bot = state.bot || {};
    b.cfg = Object.assign({ enabled: false, pairs: PAIRS.slice(), resetN: 0, closeN: 0 }, b.cfg || {});
    KEYS.forEach(k => { b.cfg[k] = num(b.cfg[k], FIELDS[k].lo, FIELDS[k].hi, FIELDS[k].d); });
    Object.keys(FLAGS).forEach(k => { b.cfg[k] = b.cfg[k] == null ? FLAGS[k] : !!b.cfg[k]; });
    b.cfg.pairs = (b.cfg.pairs || []).filter(s => PAIRS.includes(s));
    if (!b.cfg.migNas) { b.cfg.migNas = true; if (!b.cfg.pairs.includes('USTEC')) b.cfg.pairs.push('USTEC'); }   // USDJPY was replaced by Nasdaq
    if (!b.cfg.migV2) {      // one-time: the learner is an experiment (off until the Proof tab shows it helps), and weak signals are skipped
      b.cfg.migV2 = true; b.cfg.learn = false; if (b.cfg.minScore < 55) b.cfg.minScore = 55;
      if (b.sig) b.sig.cfgSig = TUNE.map(k => k + '=' + b.cfg[k]).join('|');
    }
    if (!b.cfg.migV3) {      // v2: results showed Nasdaq losing and weak scores losing, so the bot stops trading Nasdaq (it is still scored) and needs a higher score
      b.cfg.migV3 = true; b.cfg.pairs = b.cfg.pairs.filter(s => s !== 'USTEC'); if (b.cfg.minScore < 60) b.cfg.minScore = 60;
      const g = SG(); g.nVer = Math.max(g.nVer, 1) + 1; g.ver = 'v' + g.nVer; g.verAt = Date.now(); g.cfgSig = tuneSig(); g.open = [];
    }
    b.views = b.views || {}; b.cycles = b.cycles || []; b.seen = b.seen || []; b.tel = b.tel || null; b.notes = b.notes || {};
    return b;
  }
  const B = () => state.bot || init();

  /* ---------------- the analysts ---------------- */
  function emaSeries(a, n) { const k = 2 / (n + 1), out = new Array(a.length); let e = a[0]; for (let i = 0; i < a.length; i++) { e = i === 0 ? a[0] : a[i] * k + e * (1 - k); out[i] = e; } return out; }
  function rsiLast(c, n) { if (c.length < n + 2) return 50; let ag = 0, al = 0; for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; if (d > 0) ag += d; else al -= d; } ag /= n; al /= n; for (let i = n + 1; i < c.length; i++) { const d = c[i] - c[i - 1]; ag = (ag * (n - 1) + (d > 0 ? d : 0)) / n; al = (al * (n - 1) + (d < 0 ? -d : 0)) / n; } return al === 0 ? 100 : 100 - 100 / (1 + ag / al); }
  function atrLast(cs, n) { let s = 0, k = 0; for (let i = Math.max(1, cs.length - n); i < cs.length; i++) { const a = cs[i], p = cs[i - 1]; s += Math.max(a.h - a.l, Math.abs(a.h - p.c), Math.abs(a.l - p.c)); k++; } return k ? s / k : 0; }

  /* Pure function: closed 5 minute candles (c5), closed 1 minute candles or null (c1), closed 1 hour candles or null (cH),
     the news lean ('bullish', 'bearish', 'neutral') and the 5 minute strategy reading (scalp: {dir, conf} or null). */
  function scoreView(c5, c1, cH, bias, scalp, minScore, lab) {
    lab = lab || { main: '5 min', big: '1 hour' };
    if (!c5 || c5.length < 60) return { dir: 'WAIT', score: 0, atr: 0, parts: [], reason: 'not enough ' + lab.main + ' candles yet' };
    const px = c5[c5.length - 1].c, closes = c5.map(c => c.c), parts = [];
    const atr = atrLast(c5, 14);
    if (!(atr > 0)) return { dir: 'WAIT', score: 0, atr: 0, parts: [], reason: 'no price movement' };
    const e20 = emaSeries(closes, 20), e50 = emaSeries(closes, 50), n = closes.length - 1;
    // 1. trend analyst: 5 minute averages
    let t = 0, tn = 'mixed';
    if (e20[n] > e50[n] && px > e20[n]) { t = 25; tn = '20 above 50, price above the 20'; }
    else if (e20[n] < e50[n] && px < e20[n]) { t = -25; tn = '20 below 50, price below the 20'; }
    else if (e20[n] > e50[n]) { t = 8; tn = '20 above 50 but price under the 20'; }
    else if (e20[n] < e50[n]) { t = -8; tn = '20 below 50 but price over the 20'; }
    parts.push({ name: 'Trend (' + lab.main + ')', v: t, note: tn });
    // 2. bigger picture analyst: 1 hour averages (or the long 5 minute averages when 1 hour candles are missing)
    let h = 0, hn = 'no data';
    if (cH && cH.length >= 55) { const hc = cH.map(c => c.c), h20 = emaSeries(hc, 20), h50 = emaSeries(hc, 50), m = hc.length - 1; if (h20[m] > h50[m] && hc[m] > h50[m]) { h = 20; hn = lab.big + ' averages point up'; } else if (h20[m] < h50[m] && hc[m] < h50[m]) { h = -20; hn = lab.big + ' averages point down'; } else hn = lab.big + ' is mixed'; }
    else if (closes.length >= 210) { const l1 = emaSeries(closes, 100), l2 = emaSeries(closes, 200); if (l1[n] > l2[n] && px > l2[n]) { h = 20; hn = 'long averages point up'; } else if (l1[n] < l2[n] && px < l2[n]) { h = -20; hn = 'long averages point down'; } else hn = 'long averages mixed'; }
    parts.push({ name: 'Bigger picture', v: h, note: hn });
    // 3. momentum analyst: RSI on 5 minutes, and the fast 1 minute averages
    const rs = rsiLast(closes, 14); let m1 = 0, mn = 'RSI ' + Math.round(rs);
    if (rs >= 65) m1 += 15; else if (rs >= 55) m1 += 10; else if (rs <= 35) m1 -= 15; else if (rs <= 45) m1 -= 10;
    if (c1 && c1.length >= 30) { const q = c1.map(c => c.c), f9 = emaSeries(q, 9), f21 = emaSeries(q, 21), k = q.length - 1; if (f9[k] > f21[k] && q[k] > f9[k]) { m1 += 10; mn += ', 1 min up'; } else if (f9[k] < f21[k] && q[k] < f9[k]) { m1 -= 10; mn += ', 1 min down'; } else mn += ', 1 min mixed'; }
    else { const d = closes[n] - closes[n - 3]; if (d > 0.3 * atr) { m1 += 8; mn += ', last 3 candles up'; } else if (d < -0.3 * atr) { m1 -= 8; mn += ', last 3 candles down'; } }
    parts.push({ name: 'Momentum', v: m1, note: mn });
    // 4. structure analyst: breakout of the last 12 candles, and Chloe's own 5 minute strategies
    let s = 0, sn = 'inside the range';
    let hi = -Infinity, lo = Infinity; for (let i = n - 12; i < n; i++) { if (c5[i].h > hi) hi = c5[i].h; if (c5[i].l < lo) lo = c5[i].l; }
    if (px > hi) { s += 10; sn = 'broke the 12 candle high'; } else if (px < lo) { s -= 10; sn = 'broke the 12 candle low'; }
    if (scalp && (scalp.dir === 'BUY' || scalp.dir === 'SELL') && scalp.conf >= 50) { const w = Math.round(25 * Math.min(1, scalp.conf / 70)); s += scalp.dir === 'BUY' ? w : -w; sn += '; strategy says ' + scalp.dir + ' (' + scalp.conf + '%)'; }
    parts.push({ name: 'Structure and strategies', v: s, note: sn });
    // 5. news analyst
    const nv = bias === 'bullish' ? 10 : bias === 'bearish' ? -10 : 0;
    parts.push({ name: 'News lean', v: nv, note: bias || 'neutral' });
    let score = Math.max(-100, Math.min(100, parts.reduce((a, p) => a + p.v, 0)));
    let dir = score >= minScore ? 'BUY' : score <= -minScore ? 'SELL' : 'WAIT', reason = dir === 'WAIT' ? 'analysts do not agree enough (' + score + ', need ' + minScore + ')' : 'analysts agree';
    const stretch = Math.abs(px - e20[n]) / atr;
    if (dir !== 'WAIT' && stretch > 2.5) { reason = 'price is stretched ' + stretch.toFixed(1) + ' ATR from its average, waiting for a pullback'; dir = 'WAIT'; }
    if (dir === 'BUY' && rs > 85) { reason = 'RSI ' + Math.round(rs) + ' is too stretched to buy'; dir = 'WAIT'; }
    if (dir === 'SELL' && rs < 15) { reason = 'RSI ' + Math.round(rs) + ' is too stretched to sell'; dir = 'WAIT'; }
    return { dir, score, atr, px, parts, reason };
  }

  const biasCache = {};
  async function viewFor(sym) {
    const c = B().cfg, closed = (cs, tf) => { if (!cs) return null; const last = cs[cs.length - 1], t = Date.parse(last.t.replace(' ', 'T') + 'Z'), mins = { M1: 1, M5: 5, H1: 60 }[tf]; return isFinite(t) && Date.now() < t + mins * 60000 ? cs.slice(0, -1) : cs; };
    if (c.fast) {   // fast mode: read the 1 minute chart live (including the candle still forming), with 5 minutes as the bigger picture
      const r1 = D.brokerGet(sym, 'M1', 60), r5 = D.brokerGet(sym, 'M5', 240);
      if (!r1 || !r5) return { dir: 'WAIT', score: 0, atr: 0, parts: [], reason: 'waiting for 1 and 5 minute prices from MT5 (the Expert Advisor sends them)', at: Date.now() };
      let bias = 'neutral'; const bc = biasCache[sym]; if (bc && Date.now() - bc.at < 300000) bias = bc.v; else { try { bias = await D.biasFor(sym) || 'neutral'; } catch (e) {} biasCache[sym] = { at: Date.now(), v: bias }; }
      const v = scoreView(r1, null, closed(r5, 'M5'), bias, null, c.minScore, { main: '1 min', big: '5 min' }); v.at = Date.now(); v.hasM1 = true; v.hasH1 = false; return v;
    }
    const raw5 = D.brokerGet(sym, 'M5', 240);
    if (!raw5) return { dir: 'WAIT', score: 0, atr: 0, parts: [], reason: 'waiting for 5 minute prices from MT5 (the Expert Advisor sends them)', at: Date.now() };
    const c5 = closed(raw5, 'M5'), c1 = closed(D.brokerGet(sym, 'M1', 180), 'M1'), cH = closed(D.brokerGet(sym, 'H1', 900), 'H1');
    let bias = 'neutral'; const bc = biasCache[sym]; if (bc && Date.now() - bc.at < 300000) bias = bc.v; else { try { bias = await D.biasFor(sym) || 'neutral'; } catch (e) {} biasCache[sym] = { at: Date.now(), v: bias }; }
    const scalp = null; // Chloe 2 has no separate 5 minute strategy engine; the other four analysts decide
    const v = scoreView(c5, c1, cH, bias, scalp, c.minScore); v.at = Date.now(); v.hasM1 = !!c1; v.hasH1 = !!cH;
    return v;
  }
  /* spreads are wide in the first minutes after the London and New York opens (both summer and winter clock times are covered) */
  function quietOpen(v) {
    const d = new Date(), h = d.getUTCHours(), m = d.getUTCMinutes();
    if (v && v.dir !== 'WAIT' && (((h === 7 || h === 8) && m < 10) || ((h === 13 || h === 14) && m >= 30 && m < 40))) return Object.assign({}, v, { dir: 'WAIT', reason: 'first minutes after a session open: spreads are wide, waiting' });
    return v;
  }
  async function refreshViews() {
    const b = B(); let any = false;
    for (const sym of PAIRS) { const old = b.views[sym]; if (old && Date.now() - old.at < 10000) continue; try { b.views[sym] = quietOpen(applyLearner(sym, await viewFor(sym))); any = true; } catch (e) { b.views[sym] = { dir: 'WAIT', score: 0, atr: 0, parts: [], reason: 'analysis error: ' + e.message, at: Date.now() }; } }
    try { scorerStep(); } catch (e) { console.log('scorer: ' + e.message); }
    return any;
  }

  /* ---------------- what the bot would do right now (an estimate from standard contract sizes) ---------------- */
  const VPU = { XAUUSD: () => 100, BTCUSD: () => 1, USTEC: () => 1 }; // (Nasdaq: an estimate, the Expert Advisor uses the broker's real contract value) dollars per 1.00 of price per 1.00 lot
  function posTarget(eq, c) { return Math.max(1, Math.min(c.maxPos, c.startPos + Math.floor(Math.max(0, eq - c.baseEq) / Math.max(1, c.addEveryUsd)))); }
  function preview(sym, eq, lot) {
    const c = B().cfg, v = B().views[sym]; if (!v || !(v.atr > 0) || !(eq > 0)) return null;
    const vpu = VPU[sym](v.px || 1), trig = c.trigger / (vpu * 0.01), sl = Math.max(c.slAtr * v.atr, c.slMin * trig), perPos = sl * vpu * lot, want = posTarget(eq, c), cap = eq * c.riskCap / 100, fit = Math.floor(cap / perPos + 1e-9);
    return { sym, trigDist: trig, slDist: sl, riskPerPos: r2(perPos), want, allowed: Math.max(0, Math.min(want, fit)), capMoney: r2(cap), minLotRisk: r2(sl * vpu * c.minLot) };
  }

  /* ---------------- the Expert Advisor talks here (called from the /ea/poll route) ---------------- */
  function ingest(b0) {
    const b = B(), t = b0 && b0.bot; if (!t || typeof t !== 'object') return;
    const prevOpen = ((b.tel && b.tel.open) || []).map(o => o.sym);
    b.tel = { at: Date.now(), lot: +t.lot || 0, tpos: +t.tpos || 0, status: String(t.status || '').slice(0, 160), eq: +t.eq || 0, dayStart: +t.dayStart || 0, peak: +t.peak || 0, open: (Array.isArray(t.open) ? t.open : []).slice(0, 40).map(o => ({ sym: String(o.sym), dir: String(o.dir), vol: +o.vol, profit: +o.profit, armed: !!o.armed })), halted: String(t.halted || ''), version: String(t.v || '') };
    const msgs = []; for (const o of b.tel.open) if (!prevOpen.includes(o.sym) && L().lastAct[o.sym]) L().open[o.sym] = L().lastAct[o.sym];
    for (const c of (Array.isArray(t.cyc) ? t.cyc : []).slice(-10)) {
      const id = String(c.id); if (!id || b.seen.includes(id)) continue;
      b.seen.push(id); if (b.seen.length > 200) b.seen = b.seen.slice(-200);
      const row = { ver: SG().ver, id, sym: String(c.sym), dir: String(c.dir), lots: +c.lots, n: +c.n, net: r2(+c.net || 0), at: +c.at || Date.now(), lotAfter: +c.lotAfter || 0 };
      try { learnClose(row); } catch (e) {}
      b.cycles.push(row); if (b.cycles.length > 150) b.cycles = b.cycles.slice(-150);
      msgs.push('CHLOE BOT: ' + (NAME[row.sym] || row.sym) + ' ' + row.dir + ' stack of ' + row.n + ' x ' + row.lots.toFixed(2) + ' closed ' + (row.net >= 0 ? '+' : '') + row.net.toFixed(2) + '. Next lot ' + (row.lotAfter ? row.lotAfter.toFixed(2) : '-') + '. Equity ' + (b.tel.eq ? b.tel.eq.toFixed(2) : '-') + '.');
    }
    if (b.tel.halted && b.notes.halted !== b.tel.halted) { b.notes.halted = b.tel.halted; if (/stopped|target|drop|day/i.test(b.tel.halted)) msgs.push('CHLOE BOT: ' + b.tel.halted); }
    if (!b.tel.halted) b.notes.halted = '';
    msgs.forEach(m => { try { telegram(m); } catch (e) {} });
    try { chalTick(b.tel); } catch (e) {}
  }


  /* ---------------- the learning brain ----------------
     Every time a stack opens, Chloe remembers what the analysts looked like (agreement, session, pair, volatility ...).
     When the stack closes she records win or loss and re-trains a small, heavily-regularised logistic model on all the stacks so far.
     She tests herself honestly: each new result is first predicted by the model trained on the PREVIOUS results.
     The brain can only make the bot pickier (veto a setup that looks like past losers). It never raises lot size or risk,
     and it only starts vetoing once its own track record shows it separates winners from losers. */
  const FN = ['bias', 'strength', 'agree', 'trend', 'bigger', 'momentum', 'structure', 'news', 'asia', 'london', 'ny', 'XAUUSD', 'BTCUSD', 'USTEC', 'vol', 'weekend'];
  const FD = { strength: 'a strong analyst score', agree: 'many analysts agreeing', trend: 'the 1-minute trend agreeing', bigger: 'the 5-minute picture agreeing', momentum: 'momentum agreeing', structure: 'a breakout or structure signal', news: 'the news lean agreeing', asia: 'the Asian session', london: 'the London session', ny: 'the New York session', XAUUSD: 'trading Gold', BTCUSD: 'trading Bitcoin', USTEC: 'trading Nasdaq', vol: 'higher than usual volatility', weekend: 'weekends' };
  const sig = z => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  function L() { const b = B(); b.learn = b.learn || {}; const l = b.learn; l.w = l.w || FN.map(() => 0); l.samples = l.samples || []; l.pq = l.pq || []; l.atrAvg = l.atrAvg || {}; l.lastAct = l.lastAct || {}; l.open = l.open || {}; l.vetoes = l.vetoes || 0; l.passes = l.passes || 0; return l; }
  function feats(sym, v, now) {
    const l = L(), dir = v.dir === 'BUY' ? 1 : -1, p = v.parts || [], al = i => (p[i] ? Math.sign(p[i].v) * dir : 0);
    const rel = v.px > 0 && v.atr > 0 ? v.atr / v.px : 0; if (rel > 0) l.atrAvg[sym] = l.atrAvg[sym] ? l.atrAvg[sym] * 0.9995 + rel * 0.0005 : rel;
    const vol = rel > 0 && l.atrAvg[sym] > 0 ? Math.max(-1, Math.min(1, Math.log(rel / l.atrAvg[sym]))) : 0, d = new Date(now), h = d.getUTCHours(), wd = d.getUTCDay();
    const agree = [0, 1, 2, 3, 4].filter(i => al(i) > 0).length / 5;
    return [1, Math.min(1, Math.abs(v.score) / 100), agree, al(0), al(1), al(2), al(3), al(4), h < 7 ? 1 : 0, h >= 7 && h < 12 ? 1 : 0, h >= 12 && h < 21 ? 1 : 0, sym === 'XAUUSD' ? 1 : 0, sym === 'BTCUSD' ? 1 : 0, sym === 'USTEC' ? 1 : 0, vol, wd === 0 || wd === 6 ? 1 : 0].map(x => +x.toFixed(3));
  }
  const dot = (w, x) => w.reduce((s, wi, i) => s + wi * x[i], 0);
  function fit(samples, lam) {     // ridge logistic regression by gradient descent (the bias is not penalised)
    const n = samples.length, w = FN.map(() => 0); if (!n) return w;
    for (let it = 0; it < 400; it++) {
      const g = FN.map(() => 0);
      for (const s of samples) { const e = sig(dot(w, s.x)) - s.y; for (let i = 0; i < w.length; i++) g[i] += e * s.x[i]; }
      for (let i = 0; i < w.length; i++) w[i] -= 0.4 * (g[i] / n + (i ? lam * w[i] / n : 0));
    }
    return w.map(x => +x.toFixed(4));
  }
  function trust() {
    const c = B().cfg, l = L(), n = l.samples.length, pq = l.pq.slice(-60);
    if (n < c.learnMin) return { ok: false, why: 'still collecting results (' + n + ' of ' + c.learnMin + ' stacks needed before it may veto anything)' };
    const keep = pq.filter(q => q.p >= c.learnThr), skip = pq.filter(q => q.p < c.learnThr);
    if (skip.length < 10 || keep.length < 10) return { ok: false, why: 'not enough test results yet to prove it can tell winners from losers' };
    const kw = keep.filter(q => q.y).length / keep.length, sw = skip.filter(q => q.y).length / skip.length, pool = pq.filter(q => q.y).length / pq.length, z = (kw - sw) / Math.sqrt(Math.max(0.01, pool * (1 - pool)) * (1 / keep.length + 1 / skip.length));
    if (kw - sw < 0.15 || z < 1.65) return { ok: false, why: 'in its own test it did not separate winners from losers well enough yet (picked ' + Math.round(kw * 100) + '% winners, would-skip ' + Math.round(sw * 100) + '%)', kw, sw };
    return { ok: true, why: 'trusted: in its own test the stacks it would take won ' + Math.round(kw * 100) + '% against ' + Math.round(sw * 100) + '% for those it would skip', kw, sw };
  }
  function applyLearner(sym, v) {      // called for every fresh view; may turn BUY/SELL into WAIT, never the other way
    const c = B().cfg, l = L(); if (!v || (v.dir !== 'BUY' && v.dir !== 'SELL')) return v;
    const now = Date.now(), x = feats(sym, v, now), p = sig(dot(l.w, x)); v.learnP = +p.toFixed(3);
    if (c.learn) {
      const t = trust();
      if (t.ok && p < c.learnThr) {
        const key = sym + v.dir + Math.floor(now / 600000), hsh = [...key].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
        if (hsh % 100 < c.learnEps) l.passes++;          // a few vetoed setups are let through so the brain keeps learning about them
        else { l.vetoes++; return Object.assign(v, { dir: 'WAIT', reason: 'learning brain says no: setups like this have won only about ' + Math.round(p * 100) + '% for you so far (' + v.dir + ' was ' + v.score + ')' }); }
      }
    }
    l.lastAct[sym] = { x, dir: v.dir, score: v.score, at: now };
    return v;
  }
  function learnClose(row) {
    const l = L(), c = B().cfg, snap = l.open[row.sym]; delete l.open[row.sym];
    if (!snap || Date.now() - snap.at > 6 * 3600000 || row.net === 0) return;
    const y = row.net > 0 ? 1 : 0, p = sig(dot(l.w, snap.x));
    l.pq.push({ p: +p.toFixed(3), y }); if (l.pq.length > 120) l.pq = l.pq.slice(-120);
    l.samples.push({ x: snap.x, y, sym: row.sym, at: row.at }); if (l.samples.length > 300) l.samples = l.samples.slice(-300);
    l.w = fit(l.samples, 3);
  }
  function learnSummary() {
    const c = B().cfg, l = L(), n = l.samples.length, wins = l.samples.filter(s => s.y).length, t = trust();
    const ws = FN.map((k, i) => ({ k, w: l.w[i] })).filter(o => o.k !== 'bias' && FD[o.k] && Math.abs(o.w) >= 0.15).sort((a, b) => Math.abs(b.w) - Math.abs(a.w)).slice(0, 6);
    return { on: !!c.learn, n, wins, trusted: t.ok, why: t.why, vetoes: l.vetoes, passes: l.passes, minNeeded: c.learnMin, thr: c.learnThr, learned: n < 8 ? [] : ws.map(o => ({ good: o.w > 0, text: FD[o.k] })), baseRate: n ? Math.round(wins / n * 100) : null };
  }
  /* only one pair at a time: keep the pair that already has a stack open, otherwise the pair the analysts agree on most */
  function focus() {
    const b = B(), c = b.cfg, open = ((b.tel && b.tel.open) || []).map(o => o.sym), now = Date.now();
    const busy = PAIRS.find(s => open.includes(s)); if (busy) return { sym: busy, why: 'has a stack open' };
    let best = null;
    for (const s of PAIRS) { const v = b.views[s]; if (!c.pairs.includes(s) || !v || v.dir === 'WAIT' || now - v.at > 150000) continue; if (!best || Math.abs(v.score) > Math.abs(best.score)) best = { sym: s, score: v.score, why: 'agrees most' }; }
    return best;
  }

  /* lines appended to the plain-text reply the EA reads */
  async function lines() {
    const b = B(), c = b.cfg, out = [];
    await refreshViews();
    const kv = ['enabled=' + (c.enabled ? 1 : 0), 'reset=' + c.resetN, 'closeAll=' + c.closeN, 'pairs=' + c.pairs.join(',')];
    KEYS.forEach(k => kv.push(k + '=' + (k === 'chalGoal' && chalHold() ? 1 : c[k]))); Object.keys(FLAGS).forEach(k => kv.push(k + '=' + (c[k] ? 1 : 0)));
    out.push('BOTCFG|' + kv.join('|'));
    const now = Date.now(); let hold = '';
    if (c.news && D.inBlackout && D.inBlackout()) hold = 'news blackout around a scheduled release';
    if (D.paused && D.paused()) hold = 'paused from Telegram (/resume)';
    if (hold) out.push('BOTHOLD|' + hold);
    const fo = focus();
    for (const sym of PAIRS) { let v = b.views[sym]; if (v && fo && sym !== fo.sym && v.dir !== 'WAIT') v = Object.assign({}, v, { dir: 'WAIT', reason: 'one pair at a time: ' + (NAME[fo.sym] || fo.sym) + ' ' + fo.why }); if (v) out.push('BOTVIEW|' + sym + '|' + v.dir + '|' + v.score + '|' + (v.atr ? +v.atr.toPrecision(6) : 0) + '|' + Math.round((now - v.at) / 1000) + '|' + String(v.reason || '').replace(/[|\n]/g, ' ').slice(0, 90)); }
    return out;
  }


  /* ---------------- the trading challenge (Trade tab) ----------------
     Level n: start balance S, goal = growth% of S, risk per trade = riskPct% of the goal, target balance = S + goal.
     The EA takes at most `perDay` trades a day, sized so each stop risks about the level's risk, with the target set at the
     reward that makes one win equal the goal. When equity reaches the target (and nothing is open) the level is ticked done,
     the bot rests until the next UTC day, and the next level starts from the real balance. */
  const utcDay = () => new Date().toISOString().slice(0, 10);
  const CH0 = { on: false, finished: false, days: 20, growth: 33, riskPct: 50, perDay: 2, cur: null, done: [], hold: '', startedAt: 0 };
  function CH() { const b = B(); b.chal = Object.assign({}, CH0, b.chal || {}); b.chal.done = b.chal.done || []; return b.chal; }
  const chalHold = () => { const h = state.bot && state.bot.chal; return !!(h && h.on && h.hold === utcDay()); };
  function mkLevel(n, start, h) {
    const goal = r2(start * h.growth / 100), risk = r2(goal * h.riskPct / 100);
    return { n, start: r2(start), goal, risk, target: r2(start + goal), day: utcDay() };
  }
  function chalApply() {
    const h = CH(), c = B().cfg;
    if (h.on && h.cur) {
      c.chalRisk = h.cur.risk; c.chalGoal = h.cur.target; c.dayTrades = h.perDay;
      c.tpR = h.riskPct > 0 ? Math.min(10, +(100 / h.riskPct).toFixed(2)) : 2;
    } else { c.chalRisk = 0; c.chalGoal = 0; c.dayTrades = 0; c.tpR = 0; }
  }
  function chalTick(t) {
    const h = CH(); if (!h.on || !h.cur || !t || !(t.eq > 0)) return;
    let ch = false; const eq = t.eq, today = utcDay(), flat = !(t.open && t.open.length);
    if (flat && eq >= h.cur.target) {
      h.done.push(Object.assign({}, h.cur, { eqDone: r2(eq), doneAt: Date.now() }));
      if (h.cur.n >= h.days) { h.on = false; h.finished = true; h.cur = null; B().cfg.enabled = false; try { telegram('CHLOE CHALLENGE: all ' + h.days + ' levels are done.'); } catch (e) {} }
      else { const n = h.cur.n + 1; h.cur = mkLevel(n, eq, h); h.hold = today; try { telegram('CHLOE CHALLENGE: level ' + (n - 1) + ' done at ' + eq.toFixed(2) + '. Level ' + n + ' starts tomorrow, target ' + h.cur.target.toFixed(2) + '.'); } catch (e) {} }
      ch = true;
    } else if (flat && h.cur.day !== today && h.hold !== today) {      // a new day on the same level: rebuild it from the real balance
      h.cur = mkLevel(h.cur.n, eq, h); ch = true;
    }
    if (ch) { chalApply(); saveState(); }
  }
  async function chalAction(x) {
    const h = CH(), b = B(), c = b.cfg, err = m => ({ ok: false, error: m });
    if (x.action === 'stop') { h.on = false; c.enabled = false; chalApply(); await saveState(); return { ok: true }; }
    if (x.action === 'start') {
      const eq = b.tel && b.tel.eq || 0; if (!(eq > 0)) return err('Chloe has not seen the account balance yet. Start the EA in MT5 first (the Bot tab shows EA connected).');
      if (!eaKey()) return err('EA_KEY is not set on the server.');
      const days = Math.round(num(x.days, 1, 60, h.days)), growth = num(x.growth, 1, 200, h.growth), riskPct = num(x.riskPct, 10, 100, h.riskPct), perDay = Math.round(num(x.perDay, 1, 10, h.perDay));
      Object.assign(h, { on: true, finished: false, days, growth, riskPct, perDay, done: [], hold: '', startedAt: Date.now() });
      h.cur = mkLevel(1, eq, h);
      c.pairs = c.pairs.length ? c.pairs : PAIRS.slice(); c.targetEq = 0; c.ddStop = Math.max(c.ddStop, 60); c.resetN++; c.enabled = true;
      chalApply(); for (const s of PAIRS) delete b.views[s];
      await saveState(); return { ok: true };
    }
    return err('Unknown action');
  }
  function chalView() {
    const h = CH(), b = B(), t = b.tel, eq = t && t.eq || 0, today = utcDay();
    const rows = []; let s = h.cur ? h.cur.start : (eq || 0);
    if (h.cur) for (let n = h.cur.n; n <= h.days; n++) { const L = n === h.cur.n ? h.cur : mkLevel(n, s, h); rows.push({ n, start: L.start, goal: L.goal, risk: L.risk, target: L.target }); s = L.target; }
    const todayCy = b.cycles.filter(x => new Date(x.at).toISOString().slice(0, 10) === today).length;
    const openN = t && t.open && t.open.length ? 1 : 0;
    return { on: h.on, finished: h.finished, days: h.days, growth: h.growth, riskPct: h.riskPct, perDay: h.perDay, cur: h.cur, done: h.done, rows, holdToday: chalHold(), tradesToday: Math.min(h.perDay, todayCy + openN), eq, status: t ? t.status : '', connected: !!(t && Date.now() - t.at < 120000), tpR: b.cfg.tpR, utc: today };
  }

  /* ---------------- proof: every signal is scored, not only the trades that were taken ----------------
     Each time the analysts give a BUY or SELL, Chloe writes down the entry price, a stop (same size the bot uses) and a target at 2x the stop,
     then follows the 1 minute candles that come after. Whichever is hit first decides the result in R (1R = the stop distance).
     A candle that touches both counts as a loss. A signal that is still open after 4 hours is closed at its price. A small spread cost is taken off every result. */
  const ENGINE_VER = 'v1', COST = { XAUUSD: 0.25, BTCUSD: 20, USTEC: 1.5 }, TUNE = ['minScore', 'slAtr', 'slMin', 'trigger', 'beAt', 'giveBack', 'fast'];
  const sessOf = t => { const h = new Date(t).getUTCHours(); return h < 7 ? 'Asia' : h < 12 ? 'London' : h < 21 ? 'New York' : 'Late'; };
  const tsOf = c => Date.parse(String(c.t).replace(' ', 'T') + 'Z');
  function SG() {
    const b = B(); b.sig = b.sig || {}; const g = b.sig;
    g.open = g.open || []; g.done = g.done || []; g.last = g.last || {}; g.ver = g.ver || ENGINE_VER; g.verAt = g.verAt || Date.now();
    if (!g.cfgSig) g.cfgSig = tuneSig(); g.nVer = g.nVer || 1; return g;
  }
  const tuneSig = () => { const c = B().cfg; return TUNE.map(k => k + '=' + c[k]).join('|'); };
  const H4 = 4 * 3600000;
  function fixedExit(o, cs, k, cost, from, risk) {      // a stop at 1R and a target at k x R; a candle that touches both counts as a loss
    const buy = o.dir === 'BUY', tp = buy ? o.entry + k * risk : o.entry - k * risk;
    for (const c of cs) {
      const ts = tsOf(c); if (!(ts >= from)) continue;
      if (buy ? c.l <= o.sl : c.h >= o.sl) return { R: -1 - cost, out: 'loss' };
      if (buy ? c.h >= tp : c.l <= tp) return { R: k - cost, out: 'win' };
      if (ts + 60000 - o.t >= H4) return { R: (buy ? c.c - o.entry : o.entry - c.c) / risk - cost, out: 'timeout' };
    }
    return null;
  }
  function botExit(o, cs, cost, from, risk) {           // an approximation of the bot's own exits: breakeven, give-back, then a trailing stop once the trigger is reached
    const cf = B().cfg, buy = o.dir === 'BUY', trig = o.trig, beD = cf.beAt / 100 * trig, lockD = cf.lockPct / 100 * trig, trailD = cf.trailPct / 100 * trig;
    let peak = 0, stop = -risk;
    for (const c of cs) {
      const ts = tsOf(c); if (!(ts >= from)) continue;
      const lo = buy ? c.l - o.entry : o.entry - c.h, hi = buy ? c.h - o.entry : o.entry - c.l, cl = buy ? c.c - o.entry : o.entry - c.c;
      if (lo <= stop) return { R: stop / risk - cost, out: stop < 0 ? 'loss' : 'stop' };
      if (hi > peak) peak = hi;
      if (peak >= trig) { const want = Math.max(lockD, peak - trailD); if (lo <= want) return { R: want / risk - cost, out: 'trail' }; if (want > stop) stop = want; }
      else if (cf.beAt > 0 && peak >= beD) { if (cf.giveBack > 0 && cl <= peak * (1 - cf.giveBack / 100)) return { R: cl / risk - cost, out: 'giveback' }; if (stop < 0) stop = 0; }
      if (ts + 60000 - o.t >= H4) return { R: cl / risk - cost, out: 'timeout' };
    }
    return null;
  }
  function scorerStep() {
    const b = B(), g = SG(), c = b.cfg, now = Date.now(); let ch = false;
    // 1. resolve open signals: the same signal is followed under several exit rules at once
    for (let i = g.open.length - 1; i >= 0; i--) {
      const o = g.open[i], cs = D.brokerGet(o.sym, 'M1', 600); if (!cs) { if (now - o.t > 12 * 3600000) { g.open.splice(i, 1); ch = true; } continue; }
      const risk = Math.abs(o.entry - o.sl), cost = (COST[o.sym] || 0) / risk, from = Math.ceil(o.t / 60000) * 60000;
      const rs = { r1: fixedExit(o, cs, 1, cost, from, risk), r15: fixedExit(o, cs, 1.5, cost, from, risk), r2: fixedExit(o, cs, 2, cost, from, risk), r3: fixedExit(o, cs, 3, cost, from, risk), bot: o.trig > 0 ? botExit(o, cs, cost, from, risk) : 'na' };
      if (rs.r2 && rs.r1 && rs.r15 && rs.r3 && rs.bot) {
        const alt = { r1: rs.r1.R, r15: rs.r15.R, r3: rs.r3.R }; if (rs.bot !== 'na') alt.bot = rs.bot.R;
        g.done.push({ id: o.id, sym: o.sym, dir: o.dir, t: o.t, score: o.score, sess: o.sess, ver: o.ver, R: +rs.r2.R.toFixed(3), out: rs.r2.out, alt: Object.fromEntries(Object.entries(alt).map(([k, v]) => [k, +v.toFixed(3)])) });
        g.open.splice(i, 1); ch = true;
      }
    }
    if (g.done.length > 1500) g.done = g.done.slice(-1500);
    // 2. record fresh signals
    const blackout = c.news && D.inBlackout && D.inBlackout();
    for (const sym of PAIRS) {
      const v = b.views[sym]; if (!v || (v.dir !== 'BUY' && v.dir !== 'SELL') || !(v.atr > 0) || now - v.at > 60000 || blackout) continue;
      if (g.last[sym] && now - g.last[sym] < 10 * 60000) continue;
      if (g.open.filter(o => o.sym === sym).length >= 8) continue;
      const m1 = D.brokerGet(sym, 'M1', 60); if (!m1) continue;
      const last = m1[m1.length - 1], px = last.c, ts = tsOf(last); if (!(px > 0) || !isFinite(ts) || now - ts > 150000) continue;
      const vpu = VPU[sym](px), trig = c.trigger / (vpu * 0.01), sl = Math.max(c.slAtr * v.atr, c.slMin * trig); if (!(sl > 0)) continue;
      const buy = v.dir === 'BUY';
      g.open.push({ id: sym + now, sym, dir: v.dir, t: now, entry: px, sl: buy ? px - sl : px + sl, tp: buy ? px + 2 * sl : px - 2 * sl, trig, score: Math.round(Math.abs(v.score)), sess: sessOf(now), ver: g.ver });
      g.last[sym] = now; ch = true;
    }
    if (g.open.length > 200) g.open = g.open.slice(-200);
    if (ch) saveState();
  }
  function grp(rows) {
    const n = rows.length; if (!n) return { n: 0, wins: 0, win: null, avgR: null, pf: null, lo: null, hi: null, verdict: 'no results yet', tone: 'wait' };
    const Rs = rows.map(x => x.R), m = Rs.reduce((a, b) => a + b, 0) / n, sd = n > 1 ? Math.sqrt(Rs.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)) : 0, se = sd / Math.sqrt(n);
    const gw = Rs.filter(x => x > 0).reduce((a, b) => a + b, 0), gl = -Rs.filter(x => x < 0).reduce((a, b) => a + b, 0), wins = rows.filter(x => x.R > 0).length;
    const lo = m - 1.96 * se, hi = m + 1.96 * se; let verdict, tone;
    if (n < 30) { verdict = 'too early (under 30)'; tone = 'wait'; }
    else if (lo > 0) { verdict = 'edge looks real'; tone = 'buy'; }
    else if (hi < 0) { verdict = 'losing'; tone = 'sell'; }
    else if (m > 0) { verdict = 'positive, not proven yet'; tone = 'wait'; }
    else { verdict = 'negative, not proven yet'; tone = 'wait'; }
    return { n, wins, win: Math.round(wins / n * 100), avgR: +m.toFixed(3), pf: gl > 0 ? +(gw / gl).toFixed(2) : null, lo: +lo.toFixed(3), hi: +hi.toFixed(3), verdict, tone };
  }
  function proofView() {
    const g = SG(), cur = g.done.filter(x => x.ver === g.ver), bucket = x => x.score >= 80 ? '80 and up' : x.score >= 60 ? '60 to 79' : 'under 60';
    const by = (keys, f) => keys.map(k => Object.assign({ key: k }, grp(cur.filter(x => f(x) === k))));
    let cum = 0; const curve = cur.slice(-300).map(x => (cum = +(cum + x.R).toFixed(2)));
    const h = Math.floor(cur.length / 2), first = grp(cur.slice(0, h)), second = grp(cur.slice(h));
    const cy = B().cycles.filter(x => (x.ver || 'v1') === g.ver), cw = cy.filter(x => x.net > 0), cl = cy.filter(x => x.net <= 0);
    const real = { n: cy.length, wins: cw.length, net: r2(cy.reduce((a, x) => a + x.net, 0)), avgWin: cw.length ? r2(cw.reduce((a, x) => a + x.net, 0) / cw.length) : 0, avgLoss: cl.length ? r2(cl.reduce((a, x) => a + x.net, 0) / cl.length) : 0 };
    const withAlt = cur.filter(x => x.alt), mk = (key, f) => Object.assign({ key }, grp(withAlt.map(x => ({ R: f(x) })).filter(x => x.R != null)));
    const exits = [mk('1R target', x => x.alt.r1), mk('1.5R target', x => x.alt.r15), mk('2R target', x => x.R), mk('3R target', x => x.alt.r3), mk("Bot exit (est.)", x => x.alt.bot)];
    const vers = [...new Set(g.done.map(x => x.ver))].filter(v => v !== g.ver).map(v => Object.assign({ key: v }, grp(g.done.filter(x => x.ver === v))));
    return { ver: g.ver, since: g.verAt, changed: g.cfgSig !== tuneSig(), open: g.open.length, all: grp(cur), pairs: by(PAIRS, x => x.sym), sessions: by(['Asia', 'London', 'New York', 'Late'], x => x.sess), scores: by(['under 60', '60 to 79', '80 and up'], bucket), halves: cur.length >= 60 ? { first, second } : null, curve, recent: cur.slice(-8).reverse(), real, exits, vers, target: 300, names: NAME };
  }
  async function proofAction(x) {
    const g = SG();
    if (x.action === 'newver') { g.nVer++; g.ver = 'v' + g.nVer; g.verAt = Date.now(); g.cfgSig = tuneSig(); g.open = []; await saveState(); return { ok: true }; }
    return { ok: false, error: 'Unknown action' };
  }

  /* ---------------- page ---------------- */
  function status() {
    const b = B(), c = b.cfg, now = Date.now(), tel = b.tel, eq = tel && tel.eq || 0, lot = tel && tel.lot || c.startLot;
    const cy = b.cycles, wins = cy.filter(x => x.net > 0).length, net = r2(cy.reduce((s, x) => s + x.net, 0));
    return {
      focus: focus(), cfg: c, fields: FIELDS, pairs: PAIRS, names: NAME, connected: !!(tel && now - tel.at < 120000), lastSeenSec: tel ? Math.round((now - tel.at) / 1000) : null,
      configured: { ea_key: !!eaKey() }, tel, lot, posTarget: posTarget(eq || c.baseEq, c),
      views: Object.fromEntries(PAIRS.map(s => [s, b.views[s] || null])), preview: Object.fromEntries(PAIRS.map(s => [s, preview(s, eq || c.baseEq, lot)])),
      proof: proofView(), feed: D.feedInfo ? D.feedInfo() : null, chal: chalView(), learn: learnSummary(), cycles: cy.slice(-15).reverse(), stats: { n: cy.length, wins, losses: cy.length - wins, net, hit: cy.length ? Math.round(wins / cy.length * 100) : 0 },
    };
  }
  async function setConfig(b0) {
    const b = B(), c = b.cfg, err = m => ({ ok: false, error: m }), x = b0 || {};
    KEYS.forEach(k => { if (x[k] != null) c[k] = num(x[k], FIELDS[k].lo, FIELDS[k].hi, c[k]); });
    Object.keys(FLAGS).forEach(k => { if (x[k] != null) c[k] = !!x[k]; });
    if (c.maxLot < c.minLot) c.maxLot = c.minLot; if (c.startLot < c.minLot) c.startLot = c.minLot; if (c.startLot > c.maxLot) c.startLot = c.maxLot;
    if (Array.isArray(x.pairs)) c.pairs = x.pairs.filter(s => PAIRS.includes(s));
    if (x.resetLot) c.resetN++;
    if (x.closeAll) c.closeN++;
    if (x.enabled != null) {
      if (x.enabled && !c.pairs.length) return err('Pick at least one pair first.');
      if (x.enabled && !eaKey()) return err('EA_KEY is not set on the server.');
      c.enabled = !!x.enabled;
      if (!c.enabled) { /* switching off only stops NEW stacks; open positions keep their stops and trailing */ }
    }
    for (const s of PAIRS) delete b.views[s]; // new settings: re-score
    await saveState(); return { ok: true };
  }

  return { init, ingest, lines, status, setConfig, chalAction, proofAction, tick: refreshViews, scoreView, posTarget, FIELDS, PAIRS, NAME, _t: { scorerStep, SG, applyLearner, learnClose, learnSummary, L } };
};
