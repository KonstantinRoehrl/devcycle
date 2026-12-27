// A timeline as a Chrome trace event file (ui.perfetto.dev opens it): one process for the run, one thread
// per lane, the links as flow arrows. Only layers, labels, models and durations go in, never content.
const PID = 1;

// Slices of one thread may not overlap, so what does goes on a further thread.
function threadsFor(items) {
  const threads = [];
  for (const item of [...items].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const free = threads.find((t) => t.at(-1).end <= item.start);
    if (free) free.push(item);
    else threads.push([item]);
  }
  return threads;
}

const overlapping = (calls) => calls.filter((c) => calls.some((o) => o !== c && o.start < c.end && c.start < o.end));

/**
 * @param {object} timeline a buildTimeline result
 * @returns {{ traceEvents: object[], displayTimeUnit: string }}
 */
export function traceEvents(timeline) {
  const events = [{ ph: "M", name: "process_name", pid: PID, tid: 0, args: { name: `run ${timeline.runId ?? "unknown"}` } }];
  const micro = (ms) => (ms - timeline.start) * 1000;
  const slicesOf = new Map();
  let tid = 0;
  const thread = (name, items, slice) => {
    tid += 1;
    events.push({ ph: "M", name: "thread_name", pid: PID, tid, args: { name } });
    return items.map((item) => {
      const event = { ph: "X", pid: PID, tid, ts: micro(item.start), dur: micro(item.end) - micro(item.start), ...slice(item) };
      events.push(event);
      return event;
    });
  };
  for (const lane of timeline.lanes) {
    const name = [lane.kind, lane.role].filter(Boolean).join(" ");
    slicesOf.set(lane.id, threadsFor(lane.segments.filter((g) => g.end > g.start)).flatMap((items) =>
      thread(name, items, (g) => ({ name: g.label, cat: g.layer, args: { layer: g.layer, ...(g.meta.model && { model: g.meta.model }) } }))));
    for (const items of threadsFor(overlapping(lane.calls.filter((c) => c.end > c.start)))) {
      thread(`${name} parallel calls`, items, (c) => ({ name: c.label, cat: "call", args: {} }));
    }
  }

  // An arrow binds to the slice around its end, so the end is moved inside one: the slice that finishes
  // at the moment for the source, the one that starts there for the target.
  const bind = (laneId, at, leaving) => {
    const slices = slicesOf.get(laneId) ?? [];
    const t = micro(at);
    const distance = (s) => Math.max(s.ts - t, t - (s.ts + s.dur), 0);
    const holds = (s) => (leaving ? s.ts < t && t <= s.ts + s.dur : s.ts <= t && t < s.ts + s.dur);
    const slice = slices.find(holds) ?? [...slices].sort((a, b) => distance(a) - distance(b))[0];
    return slice && { pid: PID, tid: slice.tid, ts: Math.min(Math.max(t, slice.ts), slice.ts + slice.dur - 1) };
  };
  for (const [id, { from, to, kind }] of timeline.links.entries()) {
    const [source, target] = [bind(from.lane, from.at, true), bind(to.lane, to.at, false)];
    if (!source || !target) continue;
    const arrow = { id, name: kind, cat: "link", bp: "e" };
    events.push({ ph: "s", ...arrow, ...source }, { ph: "f", ...arrow, ...target });
  }
  return { traceEvents: events, displayTimeUnit: "ms" };
}
