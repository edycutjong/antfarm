// Live steps for a running race. Two paths, both real:
//  1. Netlify Server WebSocket (/ws?race=id): the instance running the race pushes each step as it is persisted.
//  2. Netlify Database polling (/api/race/:id/steps?after=): always correct, even when the socket lands on another
//     Server instance or drops. It starts if the socket is not open within a few seconds or goes quiet.
// Close code 1012 (Server restarting, sent from onShutdown) → reconnect with backoff. Steps are de-duplicated by (ant, n).

export function watchRace(raceId, { onStep, onAnt, onDone, onStatus }) {
  const seen = new Set();
  const stats = { ws_steps: 0, poll_steps: 0, ws_state: 'connecting', reconnects: 0, first_ws_ms: null };
  window.__antfarm = Object.assign(window.__antfarm || {}, { live: stats });
  const t0 = performance.now();
  let ws, pollTimer, lastAt = null, lastMsg = performance.now(), done = false, backoff = 500;

  const step = (s, via) => {
    const k = `${s.ant}:${s.n}`;
    if (seen.has(k)) return;
    seen.add(k);
    stats[via === 'ws' ? 'ws_steps' : 'poll_steps']++;
    onStep(s, via);
  };
  const finish = (summary) => { if (done) return; done = true; clearInterval(pollTimer); try { ws?.close(1000); } catch { /* */ } onDone(summary); };

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    try { ws = new WebSocket(`${proto}://${location.host}/ws?race=${encodeURIComponent(raceId)}`); } catch { stats.ws_state = 'unavailable'; startPolling(); return; }
    ws.onopen = () => { stats.ws_state = 'open'; stats.first_ws_ms ??= Math.round(performance.now() - t0); backoff = 500; onStatus?.(stats); };
    ws.onmessage = (m) => {
      lastMsg = performance.now();
      let msg; try { msg = JSON.parse(m.data); } catch { return; }
      if (msg.type === 'step') step(msg, 'ws');
      else if (msg.type === 'ant') onAnt?.(msg);
      else if (msg.type === 'done') finish(msg);
      onStatus?.(stats);
    };
    ws.onclose = (e) => {
      stats.ws_state = e.code === 1012 ? 'server restarting' : 'closed';
      onStatus?.(stats);
      if (done) return;
      startPolling();
      if (e.code === 1012 || e.code === 1006) { stats.reconnects++; setTimeout(connect, backoff); backoff = Math.min(8000, backoff * 2); }
    };
  }

  async function poll() {
    if (done) return;
    // The socket is the fast path; the database is the source of truth. Poll when the socket is not open or quiet.
    if (ws?.readyState === 1 && performance.now() - lastMsg < 4000 && stats.ws_steps > 0) return;
    try {
      const r = await fetch(`/api/race/${encodeURIComponent(raceId)}/steps${lastAt ? `?after=${encodeURIComponent(lastAt)}` : ''}`, { cache: 'no-store' });
      if (!r.ok) return;
      const d = await r.json();
      for (const s of d.steps) { step(s, 'poll'); lastAt = s.at; }
      for (const a of d.ants) if (a.outcome) onAnt?.(a);
      if (d.race.status !== 'running') finish({ race: raceId, status: d.race.status });
    } catch { /* network blip: next tick */ }
    onStatus?.(stats);
  }
  function startPolling() { if (!pollTimer && !done) { pollTimer = setInterval(poll, 1500); poll(); } }

  connect();
  setTimeout(() => { if (stats.ws_state !== 'open') startPolling(); }, 3000);
  // even with the socket open, a slow DB check keeps the view honest (instance mismatch shows up as "via database")
  setTimeout(startPolling, 6000);
  return { stats, stop: () => finish({ race: raceId, status: 'stopped' }) };
}
