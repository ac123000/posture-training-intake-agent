// ============================================================================
// STUB: plan builder (RAG step in the PRD).
// Today: a scoring rule over the local library. Later: retrieve with these same
// filters, then let the model pick, order and dose moves. Keep the output shape.
// ============================================================================
import { LIBRARY, LIBRARY_BY_ID, SAFE_DEFAULTS, isBlocked } from "../library";
import { AREA_LABELS, PATTERNS, PHASES } from "../labels";

// Distinct moves per phase by session length. Longer sessions add more moves first, then repeat the
// activate + integrate block as extra sets (up to 3) instead of stretching one move for minutes.
const QUOTAS = {
  15: { release: 2, stretch: 2, activate: 2, integrate: 2 },
  20: { release: 2, stretch: 3, activate: 3, integrate: 2 },
  30: { release: 2, stretch: 3, activate: 3, integrate: 3 },
  45: { release: 3, stretch: 4, activate: 4, integrate: 3 },
};
const MAX_SETS = 3;

// Any minutes from 15 to 45: use the nearest preset's move count (ties go shorter).
function quotaFor(minutes) {
  const n = Number(minutes) || 30;
  const keys = Object.keys(QUOTAS).map(Number);
  const best = keys.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
  return QUOTAS[best];
}

// Time per move, one set, from the NASM CES programme parameters (see the NASM notes doc):
// - release (foam rolling): 60-120 s per muscle (course: 90-120 s per muscle group)
// - stretch: one 30 s hold, up to 2 holds
// - activate: 10-15 reps at a 4-2-1 tempo, about 60-105 s
// - integrate: 10-15 controlled reps, about 45-90 s
// Moves done one side at a time get twice the time (both sides).
const RANGE = {
  release: [60, 120],
  stretch: [30, 60],
  activate: [60, 105],
  integrate: [45, 90],
};
function rangeFor(item) {
  const [lo, hi] = RANGE[item.phase] || [30, 90];
  return item.sides === 2 ? [lo * 2, hi * 2] : [lo, hi];
}
const sum = (items, f) => items.reduce((s, i) => s + f(i), 0);

// Set each move's time inside its range so the routine fills the minutes the user has.
function fitToMinutes(items, minutes) {
  const target = (minutes || 30) * 60;
  const lo = sum(items, (i) => rangeFor(i)[0]);
  const hi = sum(items, (i) => rangeFor(i)[1]);
  const t = hi > lo ? Math.min(1, Math.max(0, (target - lo) / (hi - lo))) : 0;
  for (const item of items) {
    const [a, b] = rangeFor(item);
    item.seconds = Math.min(b, Math.max(a, Math.round((a + t * (b - a)) / 15) * 15));
  }
  let total = sum(items, (i) => i.seconds);
  for (let guard = 0; total > target + 30 && guard < 200; guard += 1) {
    const it = items.filter((i) => i.seconds - 15 >= rangeFor(i)[0]).sort((x, y) => y.seconds - x.seconds)[0];
    if (!it) break;
    it.seconds -= 15;
    total -= 15;
  }
  for (let guard = 0; total < target - 30 && guard < 200; guard += 1) {
    const it = items.filter((i) => i.seconds + 15 <= rangeFor(i)[1]).sort((x, y) => x.seconds - y.seconds)[0];
    if (!it) break;
    it.seconds += 15;
    total += 15;
  }
}

// Add sets of the activate + integrate block until the plan can fill the time (or the set limit).
function addSets(items, minutes) {
  const target = (minutes || 30) * 60;
  const block = items.filter((i) => i.phase === "activate" || i.phase === "integrate");
  for (let set = 2; set <= MAX_SETS && sum(items, (i) => rangeFor(i)[1]) < target - 30 && block.length; set += 1) {
    for (const it of block) items.push({ ...it, key: `${it.moveId}-s${set}-${items.length}`, set });
  }
}

function whyFor(move, tags, patterns) {
  const hit = move.patterns.find((p) => patterns.includes(p));
  if (hit) return PATTERNS[hit];
  const area = move.areas.find((a) => tags.areas.includes(a));
  if (area && area !== "full_body") {
    const feel = (tags.feel || []).includes("sore") ? "sore" : "tight";
    return `${AREA_LABELS[area]} feels ${feel}`;
  }
  return "Whole-body balance";
}

function toItem(move, tags, patterns, index) {
  return {
    key: `${move.id}-${index}`,
    moveId: move.id,
    name: move.name,
    phase: move.phase,
    position: move.position,
    seconds: move.seconds,
    sides: move.sides || 1,
    set: 1,
    cue: move.cue,
    why: whyFor(move, tags, patterns),
  };
}

/**
 * @param {{ tags: object, patterns: string[], attempt?: number }} input
 * @returns {Promise<{ title: string, note: string, items: object[], totalSeconds: number }>}
 */
export async function buildPlan({ tags, patterns, attempt = 0 }) {
  await new Promise((r) => setTimeout(r, 700));

  const quota = quotaFor(tags.minutes);
  const avoid = new Set(tags.avoid);
  const low = tags.energy === "low";

  // Moves for one specific direction (e.g. knees caving in vs bowing out) only once a check found it.
  const unlocked = new Set(tags.directions || []);
  const usable = LIBRARY.filter((m) => !isBlocked(m, avoid) && (!m.directions || m.directions.some((d) => unlocked.has(d))));
  const score = (m) =>
    m.patterns.filter((p) => patterns.includes(p)).length * 3 +
    m.areas.filter((a) => tags.areas.includes(a)).length * 2 +
    (m.areas.includes("full_body") ? 0.5 : 0) -
    (low && m.intensity === 2 ? 4 : 0) +
    // a little variety on retries
    (attempt ? ((m.id.length * (attempt + 3)) % 5) / 10 : 0);

  const items = [];
  // Whole body: spread the picks across the body. Each body area already used in this plan makes
  // the next move for that area score lower, so it doesn't fill up with neck and shoulder moves.
  const wholeBody = tags.areas.includes("full_body") || !tags.areas.length;
  const areaUse = {};
  const spread = (m) => (wholeBody ? -1.5 * m.areas.filter((a) => a !== "full_body").reduce((n, a) => n + (areaUse[a] || 0), 0) : 0);
  for (const phase of PHASES) {
    const pool = usable.filter((m) => m.phase === phase.id);
    const picks = [];
    while (picks.length < quota[phase.id]) {
      const left = pool.filter((m) => !picks.includes(m));
      if (!left.length) break;
      const best = left.reduce((a, b) => (score(b) + spread(b) > score(a) + spread(a) ? b : a));
      picks.push(best);
      for (const a of best.areas) areaUse[a] = (areaUse[a] || 0) + 1;
    }
    for (const move of picks) items.push(toItem(move, tags, patterns, items.length));
  }

  addSets(items, tags.minutes);
  fitToMinutes(items, tags.minutes);

  const focus = tags.areas.filter((a) => a !== "full_body").map((a) => AREA_LABELS[a].toLowerCase());
  const title = focus.length ? `A reset for your ${focus.join(" and ")}` : "A whole-body reset";
  const energyNote = low ? " You're low on energy today, so we keep it gentle." : "";
  const note = (patterns.length
    ? `Your check showed: ${patterns.map((p) => PATTERNS[p].toLowerCase()).join(", ")}. So we release and stretch what's tight first, then wake up what's gone quiet.`
    : "Nothing stood out in your movement check, so this keeps things balanced: release, stretch, activate, then put it together.") + energyNote;

  return {
    title,
    note,
    items,
    totalSeconds: items.reduce((s, i) => s + i.seconds, 0),
  };
}

export function safeDefaultPlan(tags) {
  const area = tags.areas.find((a) => SAFE_DEFAULTS[a]) || "full_body";
  const avoid = new Set(tags.avoid);
  const items = SAFE_DEFAULTS[area].map((id) => LIBRARY_BY_ID[id]).filter((m) => !isBlocked(m, avoid)).map((m, i) => toItem(m, tags, [], i));
  fitToMinutes(items, Math.min(tags.minutes || 15, 20));
  return {
    title: "A gentle reset",
    note: "A short, gentle routine to keep things easy today.",
    items,
    totalSeconds: items.reduce((s, i) => s + i.seconds, 0),
    fallback: true,
  };
}
