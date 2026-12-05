<div align="center">
  <h1>Ant Farm 🐜</h1>
  <p><em>AI agents increasingly read your docs. Watch three of them try a real task, and see exactly where they die.</em></p>

  <br/>

  [![Live Demo](https://img.shields.io/badge/🚀_Live-Demo-06b6d4?style=for-the-badge)](https://antfarm-ax.netlify.app)
  [![Built for Netlify Unwrapped](https://img.shields.io/badge/Netlify-Unwrapped_2026-8b5cf6?style=for-the-badge)](https://www.netlify.com/unwrapped/)

  <br/>

  ![Netlify AI Gateway](https://img.shields.io/badge/Netlify-AI_Gateway-00C7B7?style=flat&logo=netlify&logoColor=white)
  ![Netlify Database](https://img.shields.io/badge/Netlify-Database_(Postgres)-00C7B7?style=flat&logo=netlify&logoColor=white)
  ![Netlify Server](https://img.shields.io/badge/Netlify-Server-00C7B7?style=flat&logo=netlify&logoColor=white)
  ![Node](https://img.shields.io/badge/Node.js-24-339933?style=flat&logo=nodedotjs&logoColor=white)
  [![License](https://img.shields.io/badge/License-MIT-yellow)](LICENSE)
  [![CI](https://github.com/edycutjong/antfarm/actions/workflows/ci.yml/badge.svg)](https://github.com/edycutjong/antfarm/actions/workflows/ci.yml)

</div>

---

> I run a pipeline that crawls sponsors' docs so that agents can build with them, and it keeps running into the same dead ends: pages that are empty without JavaScript, answers that sit three clicks too deep, links that loop. Ant Farm makes those dead ends visible.

## 📸 See it in Action

Open the [live site](https://antfarm-ax.netlify.app). The first paint is a **recorded race already replaying** on a fixture docs site ("Acme Cloud"): no form, no wait.

1. Three agents ("ants") at three price tiers walk the docs graph. Dead ends glow red, with the reason in plain words.
2. The replay ends on a verdict: **0 of 3 AI agents solved the docs task.**
3. One click re-races the *same task* on a copy of the docs with a generated `llms.txt` and a Markdown twin per page: **3 of 3 solved it.**

Both races are real recordings read from Netlify Database (an exported snapshot is the cold-start fallback), never edited. Each shows its date, models, step count and token totals.

## 💡 The Problem & Solution

### The Problem
Docs are now read by agents, not only people. An agent cannot see a page that renders empty without JavaScript, gives up on a 404, and loops on circular links. Docs teams have no way to see this, so they cannot fix it.

### The Solution
Ant Farm crawls a docs site into Postgres, races three AI agents at different price tiers through it on a real task, and turns the deaths into an **Agent Experience (AX) report**: where each agent died and why, the estimated cost per success, the cheapest model that solved it, and the top fixes ranked by deaths. **Simulate fix** then re-races on a copy of the docs with the fix applied, so the before/after is measured, not claimed.

## 🏗️ Architecture & Tech Stack

```mermaid
flowchart LR
  A[docs site] -->|crawl, robots.txt respected| B[(Netlify Database<br/>pages · edges · FTS)]
  B -->|search / open / follow| C[3 ants]
  C -->|tool calls| D{{Netlify AI Gateway}}
  D --> E[OpenAI] & F[Google] & G[Anthropic]
  C -->|every step + tokens| B
  B -->|replay · report| H[canvas force graph]
  I[Netlify Server WebSocket] -.live steps, DB polling fallback.-> H
```

| Layer | What |
|---|---|
| Front end | Static shell, canvas force graph (no framework) |
| API | Netlify Functions + Netlify Server (plain handler, not a framework adapter) |
| Data | Netlify Database (Postgres), migrations in `netlify/database/migrations` |
| Models | `gpt-5-nano` (OpenAI), `gemini-3.1-flash-lite` (Google), `claude-sonnet-5-5` (Anthropic) through AI Gateway |
| Tests | `node --test` with mocked providers and real Postgres paths |

## 🏆 How it uses AI Gateway

AI Gateway **is the race**. The three ants are on three providers; a single-model app cannot produce this product.

- **No keys in our code.** `src/providers.mjs` builds the official OpenAI, Anthropic and Google SDK clients with no key or base-URL arguments; Netlify injects the keys and base URLs, so one Gateway serves all three providers.
- **One tool-calling interface** over the three SDKs. Every ant must call a tool each step (`search`, `open`, `follow`, `answer`).
- **Token usage drives the cost column.** Each step stores the input and output tokens the Gateway reports; the report multiplies them by the list prices in `data/prices.json`. Cost is therefore always an **estimate** and is labelled so.
- **Per-ant spend caps** stop a runaway agent; a capped ant is reported as `capped`, never as a model failure.

## 🗄️ How it uses Netlify Database

Netlify Database is load-bearing, not storage on the side. The tables (`netlify/database/migrations/0001_init.sql` and `0002_live.sql`):

- `pages` and `edges`: the crawl graph, with rendered word counts with and without JavaScript, Markdown-twin and `llms.txt` flags, and a `tsvector` column.
- **The ants' search engine.** The `search(q)` tool is Postgres full-text search over `pages`.
- `races`, `ants`, `steps`: every step and its tokens, which is what makes the replays possible. The first paint reads a recorded race from here.
- `sites`, `tasks` and `fixes`: the fix copies the re-race runs on; `budget` and `live_log` hold the live-race caps and DB kill switch.

## 📊 Engineering Rigor

| Metric | Value | Source |
|---|---|---|
| Tests | **40 passing, 0 failing** | `npm test` |
| Recorded races | 2 on the Acme Cloud fixture, 42 steps | `evidence/race-2026-12-05.json`, `evidence/race-2026-12-05-fix.json` |
| Before (plain docs) | 0 of 3 solved · 27 steps · 32,216 in / 3,123 out tokens · est. $0.0704 | `evidence/race-2026-12-05.json` |
| After (`llms.txt` + Markdown twins) | 3 of 3 solved · 15 steps · 14,514 in / 1,888 out tokens · est. $0.0251 | `evidence/race-2026-12-05-fix.json` |
| Cheapest that solved it | `gpt-5-nano`, est. $0.00049, 4 steps | `evidence/race-2026-12-05-fix.json` |

### Honest limits (9)
1. **Cost is estimated** (Gateway token usage × published list price), never billed.
2. **Replay-first.** The judged path is replays of real races. Live racing ships **closed** behind a DB kill switch, a per-connection daily cap, a global daily cap and a visible demo-budget meter, because credits are shared and finite.
3. **Two recorded races on one fixture.** "Cheapest model that solved it" is computed from those logs with every denominator shown; one solve per model does not prove a model is "good enough".
4. **The fixture is ours** (25 pages, 4 planted traps). The `gold_facts` and `stale_facts` strings in `data/tasks.json` are identical to those in commit `47a7d87` (later commits only added gold page URLs, a note and a second task), and the 25-page fixture was committed (`82c6866`) before the recorded race, with its pages untouched afterwards. An earlier Day-0 smoke test ran on a 10-page first version that was then extended to 25 pages. In the recorded race all three failed.
5. **Grading is a string check against the gold page's facts**, not a human or model judge. "The model says it is right" never counts.
6. **The `/llms.txt` hint is in the ants' system prompt for every race**, before and after, so the comparison is fair but the absolute solve rate is not a benchmark of unprompted agents.
7. **Each ant reads only a page's first 350 words and first 25 links** when it opens a page (search results also show a snippet of up to 25 words from anywhere in the page). Answers are graded by string match on the final answer.
8. **Markdown twins are generated from the page text, using the JavaScript-rendered text where a page has none without JavaScript**; the page discloses this.
9. **Crawled pages are stored; races (steps, answers) are shown publicly.** The app serves visitors no stored page text except the generated llms.txt of the Acme Cloud fix copy (`/api/fix/acme/llms.txt`, shown under the AX report with a Copy button); the admin endpoints that can read it are token-gated. A data-use note is on the page; the crawler respects `robots.txt`, sends an identifying `AntFarmBot/0.1` user agent and fetches one page per second.

## 🚀 Getting Started

### Prerequisites
Node.js ≥ 24, the [Netlify CLI](https://docs.netlify.com/cli/get-started/) logged in to a team that has AI Gateway and Netlify Database enabled.

### Installation
```bash
git clone https://github.com/edycutjong/antfarm && cd antfarm
npm ci
netlify dev          # local site + functions + server; AI Gateway env vars are injected
```
Netlify applies `netlify/database/migrations` on production deploys and deploy previews. For local `netlify dev`, run `netlify database migrations apply` once.

## 🧪 Testing & CI

```bash
npm test                                   # 40 tests, no external network, no keys (13 DB tests need initdb/pg_ctl on PATH, else they skip)
gitleaks detect --source . --log-opts="--all"
```
CI (`.github/workflows/ci.yml`) runs the tests on Node 24; gitleaks runs in `.github/workflows/gitleaks.yml` with `.gitleaks.toml`. Both skip on private repositories unless the repository variable `CI_ENABLED` is `true`.

## 📁 Project Structure

```
src/        ant loop, providers (Gateway), crawl, grading, report, live caps, Postgres store
netlify/    functions, server (WebSocket), database migrations
public/     static shell, canvas graph, Acme Cloud fixture docs
scripts/    crawl, ingest, race, snapshot, seed
data/       tiers, prices, tasks
evidence/   the two recorded races (JSON export)
test/       node:test suites
```

## 📄 License

[MIT](LICENSE)
