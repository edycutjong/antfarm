// "Race it live" panel + the demo-budget meter. Everything shown here comes from GET /api/budget (the budget row and the
// live log in Netlify Database): the kill switch and the caps are changed there, with no deploy. A closed gate says why.
const $ = (id) => document.getElementById(id);
const usd = (x) => '$' + (Number(x) < 0.1 ? Number(x).toFixed(4) : Number(x).toFixed(2));

export function initLive({ el }) {
  const form = $('live-form'), go = $('live-go'), state = $('live-state');
  let B = null;

  async function load() {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch('/api/budget', { cache: 'no-store', signal: ctl.signal });
      if (!r.ok) throw new Error(String(r.status));
      B = await r.json();
    } catch {
      B = null;
    } finally { clearTimeout(t); }
    render();
  }

  function render() {
    const pill = $('pill'), fieldset = $('live-options');
    const det = $('live-details'), sum = $('live-summary');
    if (!B) {
      det.className = 'live-details closed'; sum.textContent = 'Live racing unavailable right now (the server did not answer). Details';
      go.disabled = true; go.textContent = 'Live racing unavailable';
      state.textContent = 'Could not reach the server to read the demo budget. The races above are recordings of real races and do not need it.';
      fieldset.disabled = true;
      $('meter-facts').replaceChildren(); $('meter-fill').style.width = '0%'; $('meter-note').textContent = '';
      pill.hidden = true;
      return;
    }
    const pct = B.est_usd_cap > 0 ? Math.min(100, (B.est_usd_spent / B.est_usd_cap) * 100) : 100;
    $('meter-fill').style.width = pct.toFixed(1) + '%';
    $('meter-bar').setAttribute('aria-label', `Demo budget: ${usd(B.est_usd_spent)} of ${usd(B.est_usd_cap)} estimated spend used`);
    const fact = (k, v) => el('div', {}, el('dt', {}, k), el('dd', {}, v));
    $('meter-facts').replaceChildren(
      fact('Live races have spent (estimated, with races in flight at their reserve)', `${usd(B.est_usd_spent)} of ${usd(B.est_usd_cap)} · ≈${B.est_credits_spent} of ${B.est_credits_cap} credits`),
      fact('Budget room left (ignores the switch and daily caps)', `${B.races_left} more live ${B.races_left === 1 ? 'race' : 'races'} at the reserved amount`),
      fact('Live races today (resets 00:00 UTC)', `${B.used_today} of ${B.global_daily} (all visitors)`),
      fact('From your connection today', `${B.ip_used_today} of ${B.per_ip_daily}`),
      fact('Reserved per race', `up to ${usd(B.worst_case_usd)}: the three per-ant caps (${Object.values(B.ant_caps_usd).map(usd).join(' + ')}) plus ${Math.round((B.reserve_margin - 1) * 100)} % for the step an ant may finish past its cap`),
    );
    $('meter-note').textContent = 'The reservation is held while a race runs and replaced by the recorded estimate afterwards. Cost is estimated from provider-reported tokens × list price.';
    fieldset.querySelectorAll('.opt').forEach((n) => n.remove());
    B.options.forEach((o, i) => {
      const id = 'opt-' + o.id;
      fieldset.append(el('label', { class: 'opt', for: id }, el('input', { type: 'radio', name: 'option', id, value: o.id, ...(i === 0 ? { checked: '' } : {}) }), el('span', {}, o.label)));
    });
    fieldset.disabled = !B.open;
    go.disabled = !B.open || !B.options.length;
    go.textContent = B.open ? 'Start a live race' : 'Live racing is closed';
    state.textContent = B.open && !B.options.length ? 'No stored docs sites to race on yet.' : B.message;
    state.className = 'live-state ' + (B.open ? 'open' : 'closed');
    // Closed: one line, the budget and caps folded away (they are still one click open). Open: the form shows.
    det.className = 'live-details ' + (B.open ? 'open' : 'closed');
    sum.textContent = B.open ? `Open now · ${B.races_left} more live ${B.races_left === 1 ? 'race' : 'races'} fit the demo budget` : 'Closed right now · the demo budget, caps and why';
    if (B.open) det.open = true;
    // The header only advertises live racing when it is open; the closed state is explained in the Race it live section.
    pill.hidden = !B.open;
    pill.className = 'pill open';
    $('pill-text').textContent = `Live races open · run one now`;
    pill.setAttribute('href', '#live');
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const option = new FormData(form).get('option');
    if (!option || go.disabled) return;
    go.disabled = true; go.textContent = 'Starting…'; state.className = 'live-state'; state.textContent = 'Starting the race: the first call can take a few seconds while the server wakes.';
    try {
      const r = await fetch('/api/live/race', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ option }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.id) { location.href = `/?live=${encodeURIComponent(j.id)}`; return; }
      state.className = 'live-state closed';
      state.textContent = j.message || j.detail || j.error || `The race did not start (${r.status}).`;
    } catch (err) {
      state.className = 'live-state closed'; state.textContent = 'The race did not start: could not reach the server.';
    }
    await load();
  });

  load();
}
