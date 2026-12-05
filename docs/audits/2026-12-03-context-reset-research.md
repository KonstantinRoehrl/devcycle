# When to reset an agent's context: research for a cost-based reset rule (#531)

- Date: 2026-12-03
- Asked by: #531 ("Research first (required)"), before any design or code
- Starts from: `docs/audits/2026-12-02-context-depth-bands.md` (#487's measurement audit, "the depth audit" below)
- Method: two independent literature passes (papers with their repositories; open-source agent frameworks and
  vendor docs), then a second fetch of the four load-bearing sources to quote them directly. Every source
  below was opened unless its row says otherwise. Arguments marked **[derivation]** are this report's own,
  built on the cited results; no source states them.

## The question

devcycle decides at a stopping point ("boundary") whether a session continues with its context or resets:
`/clear` plus `/devcycle:continue`, which reloads position from `.devcycle/` files. Today the depth part of
that decision is two fixed fractions of the window (`OVER_BUDGET` 0.15, `HARD_STOP` 0.20 in
`scripts/depth-bands.mjs`), and most boundaries clear by default whatever the depth
(`references/handoff.md`). #531 proposes instead:

1. past the depth a fresh session would restart at (R), add up each request's extra cost, (depth − R) ×
   cache-read price;
2. recommend `Continue` while that sum is below the cost of a reset (K), and a clear once it reaches K;
3. keep a fixed hard ceiling; keep clears that exist for another reason (bias control);
4. an unknown price or window falls back to the fixed bands.

The research asked: is that rule sound, what threshold should it use, where should the ceiling sit, how do
sessions and subagents differ, and how does anyone price the interruption a reset causes.

## Answer

**The proposed rule is the classic greedy rule for online TCP acknowledgment, and it is sound.** It needs
no forecast, it is 2-competitive against any request sequence (the best a deterministic rule can do), and
under steady context growth it lands on the cost-optimal reset point. Threshold c = 1 (reset when the sum
equals K) is optimal under both readings. The depth audit's statement (H11) that the rule "has no
rent-or-buy guarantee" and that c = 1 "is justified only under renewal assumptions" is **wrong as stated**;
what the guarantee does not cover is quality, and costs that change when the reset happens.

Four caveats carry into the design:

- **K is not fixed.** A resumed agent repeats work, and that re-work grows with how late the reset comes
  (Session State Recovery). K must be measured, including re-work, and the bound weakens by however much K
  moves.
- **A reset can add future work** (Context Has a Price), which breaks the theory's assumption that the
  request sequence does not depend on when resets happen. The same measurement covers it.
- **Quality is not in the cost.** For current 1M-window models, no task-level quality loss shows across
  160k–380k compaction thresholds (Salle et al.). Aggregation and state tracking still degrade gradually,
  older or smaller-window models degrade from about 32k, and summaries lose process and scope rules six
  times as often as requirements. A hard ceiling stays, set per model below auto-compaction, and what a
  reset must not lose is written to disk first.
- **Nobody prices the human interruption.** The theory accepts any K, so a person-facing clear can carry a
  higher K than a driver restart. The figure for it is a judgment, not a measurement.

No production agent framework triggers on accumulated cost; all trigger on tokens, a fraction of the window,
or turns. One research repository states exactly this rule for compaction timing and shows it tracks the
optimum (ContextPilot).

## 1. Theory: the rule is greedy TCP acknowledgment

### The mapping

| TCP acknowledgment | Context reset |
|---|---|
| a packet arrives | a token is added to context after the restart depth |
| an ack, cost K, clears every pending packet | a reset, cost K, returns depth to R |
| each pending packet costs delay per time unit | each extra token costs its cache-read price on every request |
| total cost = K × acks + Σ delay | total cost = K × resets + Σ (depth − R) × cache-read price |

Ski rental is the special case where all growth arrives at once and the rent is constant. The growing rent
and the repeated resets #531 describes are what TCP acknowledgment models.

### Sources

| Source | What it establishes | Verdict |
|---|---|---|
| Dooly, Goldman, Scott, "TCP Dynamic Acknowledgment Delay: Theory and Practice", STOC 1998 / JACM 2001; tech report WUCS-98-29, https://repository.library.washu.edu/cse_research/477 | The greedy rule that acks once accumulated delay equals the ack cost is 2-competitive. A rule that compares the ack cost with the *current* latency rate is Ω(√n)-competitive | **ADOPT** the rule, and the lesson that it must sum the past rather than compare a rate or a projection |
| Bhore, Pawłowski, Umboh, "Online TCP Acknowledgment under General Delays", arXiv 2604.13428 (APPROX 2026), https://arxiv.org/html/2604.13428 | Restates the result with proof: Greedy "achieves a competitive ratio of 2", "also the optimal deterministic competitive ratio as TCP with additive delay generalizes the well-known Ski Rental problem". Greedy stays 2-competitive for max-over-batches and submodular delays (quoted on re-fetch) | **ADOPT** as the citation for the guarantee |
| Karlin, Kenyon, Randall, "Dynamic TCP acknowledgment and other stories about e/(e−1)", STOC 2001 / Algorithmica 36 (2003); Seiden, STOC 2000 (lower bound) | Randomized e/(e−1) ≈ 1.58. Full text not opened (login wall); figures taken from Bhore et al.'s citations | **REJECT** randomization: about 21% better in the worst case only, and a reset a person cannot predict is worse than one they can |
| Harris (1913), Economic Order Quantity, https://en.wikipedia.org/wiki/Economic_order_quantity | At the optimum, ordering cost equals holding cost | **ADOPT** as the steady-state reading of c = 1 (below) |
| Kumar, Purohit, Svitkina, "Improving Online Algorithms via ML Predictions", NeurIPS 2018, arXiv 2407.17712 | With a horizon prediction, deterministic (1+λ)-consistent and (1+1/λ)-robust ski rental | **REJECT for now**: the depth audit could not score a remaining-work forecast on its deciding data (M6, H6). Revisit only once one exists |
| Im, Moseley, Xu, Zhang, "Online Dynamic Acknowledgement with Learned Predictions", INFOCOM 2023, arXiv 2305.18227; Bamas, Maggiori, Svensson, NeurIPS 2020, arXiv 2010.11632 | TCP ack with predictions | CONTEXT ONLY, same reason |
| Harada, Kawase, Sumita, "Simultaneous Competitive and Regret Guarantees for TCP Acknowledgment", arXiv 2610.13571 | (2+ε)-competitive while learning among k expert policies | **Future option**: learning c online without giving up the bound. Not now |
| Lotker, Patt-Shamir, Rawitz, "Rent, Lease or Buy: multislope ski rental", STACS 2008, arXiv 0802.2832 | The model if a cheaper partial reset (compaction) joins the full reset | CONTEXT ONLY: compaction is not a devcycle action (2026-07-31 decision) |

### The guarantee and its assumptions **[derivation, adapting the cited charging argument]**

Assumptions: (A1) the per-request growth does not depend on when resets happen; (A2) K and R are the same
constants for the rule and for the offline optimum; (A3) context only grows within a session; (A4) resets
happen only at boundaries, for the optimum too, and δ is the most extra cost that can build up between two
boundaries.

Split the run into the rule's phases (between its resets). In each complete phase the optimum pays at least
K: either it resets (K), or its pending context contains the rule's for the whole phase and so costs at
least the rule's sum, which reached K. The rule pays at most K for the reset plus K + δ of carried cost. So
**cost ≤ (2 + δ/K) × optimum**, for any request sequence, with no renewal assumption. With δ well below K
(one boundary's extra cost is cents against a reset of $0.60–$2) the ratio is effectively 2.

- **Threshold c.** Resetting at c × K gives 1 + max(c, 1/c), minimised at **c = 1**.
- **Hard ceiling.** Against an optimum held to the same ceiling, a phase the ceiling ends forces the optimum
  to reset within it too; the bound holds.
- **Resets for other reasons** (the bias-control clear before branch review) happen to both sides at once
  and split the run into independent pieces; the bound holds per piece.
- **What breaks it:** K that grows with depth at reset, and resets that change the future workload (A1).
  Both are measurement questions, and both are documented (§ 3).

### The steady-state reading **[derivation]**

If depth grows by g tokens per request at cache-read price p, the carried cost after n requests is about
p·g·n²/2. Minimising long-run cost per request, (K + C(n))/n, gives C(n*) = K: **the rule fires at the
optimum**. ContextPilot's Proposition 5 states the same for compaction and bounds the overshoot at about two
requests (§ 2). Two consequences:

- **Timing errors are cheap.** Resetting at x times the optimal interval costs (x + 1/x)/2 of the optimum's
  controllable cost (ContextPilot Proposition 2): a 2× miss costs 25%.
- **No fixed fraction fits every case.** The optimal reset depth is R + √(2gK/p): it moves with growth, reset
  cost and price, and not at all with the window (ContextPilot Proposition 4). This is the formal reason the
  15%/20% fractions cannot be right everywhere; the depth audit could only show they were not beaten.

Illustration with devcycle's measured K (depth audit M1, CONF post-fix) on Opus 5.5 (cache read $0.20 per
million tokens, `scripts/pricing.mjs`), R ≈ 95k, and an **assumed** growth of 1.5k–3k tokens per request:

| Stage | K | √(2gK/p) | Reset near |
|---|---|---|---|
| execution | $0.61 | 96k–135k | 190k–230k |
| planning | $1.98 | 172k–244k | 270k–340k |

On Sonnet 5.5 ($0.10) each figure moves out by √2. Planning on Sonnet would cross the platform's
auto-compaction point (about 367k on a 1M window), so the ceiling binds there.

## 2. Prior art in agent frameworks

| Framework | Trigger | Default | At the trigger | Subagents | Cache economics |
|---|---|---|---|---|---|
| Claude Code (code.claude.com `/en/model-config`, `/en/env-vars`, `/en/sub-agents`, `/en/settings-reference`) | tokens, the auto-compact window | native-1M models: `auto` = 400K window, compacts near 367K; `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` sets a percentage of it | summarise | own window; per-agent `autoCompactWindow` (≥100k); 5-minute cache by default | idle compaction: at ≥200k context and about an hour idle, compact before the 1h cache expires |
| Claude API (platform.claude.com compaction, context editing) | input tokens | server compaction 150k (minimum 50k); `clear_tool_uses` 100k, keep 3 | summarise / clear tool results | — | `clear_at_least` exists to judge "whether context clearing is worth breaking your prompt cache" |
| Managed Agents budgets | dollars | user-set | stop, not reset | — | the only vendor dollar trigger found |
| OpenHands SDK (`llm_summarizing_condenser.py` @8c182e7) | events (soft) and tokens (hard) | 80–240 events; token cap = model input limit | summarise to half | same as parent | none |
| SWE-agent (@3ea751c) | last N observations; dollar cap | N = 5 in the paper; `$3` per instance | elide; abort at the cap | — | warns elision "will break prompt caching" |
| Codex CLI (@864c502) | tokens after the initial prefix (`body_after_prefix`) | 90% of window; hard cap 95% | compact | children fall back to model defaults | none, but counting only growth past the prefix is the same idea as depth − R |
| Gemini CLI (@d2d10b9) | fraction | 0.5 | compress, keep last 30% | same threshold on own model | none |
| Goose (@52b3d71) | fraction, capped | 0.8, capped at 225k | compact | — | the cap sits below a provider's long-context price tier |
| Cline, Roo Code, Aider, Letta, LangChain, Google ADK | fraction, tokens or turns | 0.5–0.9 of the window, or none set | summarise / truncate | — | ADK notes each summary costs a cache miss |

Sources read by the framework pass at the commits named; Cursor, LangGraph `trim_messages` and the Claude
memory tool page were not read.

**ContextPilot** (`anuhtole/contextpilot` @411cc96, `THEORY.md`, read directly for this report; a small,
recent repository with no paper, so it is a cross-check, not an authority): models compaction timing as an
Economic Order Quantity under prompt-cache pricing. Its break-even rule "compacts once the accumulated rent
on the compactable excess … reaches K(H)", fires within about two requests of the optimum without knowing the
growth rate or horizon, and the authors "do not claim worst-case competitive ratios for the multi-cycle
problem" (the TCP-ack argument above supplies one). A horizon gate with an oracle forecast gains only
1–2%. In their real Claude Code sessions the placement gains were small and not significant (−2.8% for the
online rule), because growth was back-loaded and cache rewrites won back most of the saving.

**Verdict:** **ADOPT** the rule shape and the soft-plus-hard pairing (OpenHands, Codex, Goose, Roo all keep a
hard cap beside a softer trigger). **ADOPT** "count only growth past the restart depth" (Codex's
`body_after_prefix`). **REJECT** fixed fractions as the soft trigger: the optimum does not scale with the
window. **NOTE** ContextPilot's small measured gains: the rule's value is consistency and removing needless
clears, not a large saving, which matches the depth audit's about 12% coordinator figure being mostly
removed planning resets.

## 3. What a reset loses, and what it costs beyond K

| Source | Finding | Verdict |
|---|---|---|
| Suneja et al., "Measuring Session State Recovery for Crashed LLM Agents", arXiv 2612.00477 (abstract quoted) | Resuming without a snapshot "passes 78% of TauBench and 95% of AppWorld runs and costs 22--25% more tokens when it succeeds, with the cost growing the later in the task the crash occurs"; "most of that cost is re-work" | **ADOPT**: K grows with depth unless state is on disk; measure K per stage including re-work |
| Yang et al., "Context Has a Price", arXiv 2611.22238 | Removing B tokens pays when R·c·B > (1−c)·S; "the controller … must estimate R"; "agents may respond by taking more steps". (A 92 → 116 steps figure came only from a summary and was not confirmed) | **REJECT** the forecast-dependent rule. **ADOPT** the warning that a reset can add future work |
| Sun et al., Compact-Bench, arXiv 2610.31710, github.com/cai-jianfeng/compact-bench | Summary-only continuation breaks 5–64% of tasks the full agent solved; LLM summaries keep 5–16% of recurring details, mechanical extraction 79% | **ADOPT**: resume from mechanically written state on disk, which devcycle already does; the depth audit's M8 anchored-handoff proposal is the matching follow-up |
| Salle et al., "Benchmarks Are Surprisingly Compaction-Friendly", arXiv 2610.31778, github.com/aisa-group/compaction | "For the two 1M context models, the compaction threshold does not measurably affect the task performance" (160K–380K sweep, Opus 4.6 and GPT-5.4); a 400K-window model did worse compacting at 160K; instructions "about how the agent should work and what it should not do are dropped around 6 times more than specifications of what to build" | **ADOPT**: no quality reason for a ceiling as low as 200k on 1M models; persist process and scope constraints before a reset |
| Chen et al., CompAct-Bench, arXiv 2611.25673 | Compaction "highly lossy even for frontier models": open issues become conclusions | CONTEXT ONLY |
| Nguyen et al., CliffCompaction, arXiv 2609.26779, github.com/nguyenvuthientrang/cliffcompaction | Cache reads are about 78% of the uncompacted bill; each compaction re-prefills at 5–6× a cached read; SWE-bench quality flat down to 32k thresholds, lower at 8k. No quality cliff: the name is the sawtooth's shape | CONTEXT ONLY: supports the cost structure; picks no threshold |
| Satish et al., "Beyond Token Savings", arXiv 2609.32961 | Fewer tokens did not reliably mean lower cost or latency; tune per model and workload | CONTEXT ONLY: supports measuring K rather than assuming it |
| Liu et al. (Microsoft Research), CompactionBench, Preprints.org 202611.0780 | Sessions that compact are 44.2% of tokens; compaction sharply cuts prefix-cache reuse | CONTEXT ONLY |
| Wisznia et al., "Think or Remember", arXiv 2611.10982 | Whether keeping or dropping context is cheaper flips with cache reuse | CONTEXT ONLY |
| Lindenbauer et al., "The Complexity Trap", arXiv 2508.21433, github.com/JetBrains-Research/the-complexity-trap | Observation masking halves cost and matches summarisation | CONTEXT ONLY: what to drop, not when |
| ACON (arXiv 2510.00615, github.com/microsoft/acon), MemGPT/Letta (arXiv 2310.08560), ReSum (2509.13313), AgentFold (2510.24699), MEM1 (2506.15841), InftyThink (2503.06692), Recursive summarising (2308.15022) | Compression content and fixed-fraction memory pressure | CONTEXT ONLY; MemGPT's fixed fractions **REJECTED** as a template |
| Anthropic, "Effective harnesses for long-running agents" (2025-11-26) and "Effective context engineering for AI agents" (2025-09-29), anthropic.com/engineering | Fresh windows that re-orient from a progress file and git log; "compaction isn't sufficient" | **ADOPT**: the reset-and-reload pattern devcycle already follows |

## 4. Quality against depth

| Source | Finding |
|---|---|
| Salle et al. (above) | No measurable task-level difference across 160K–380K on 1M-window frontier models |
| Context Rot (Chroma, 2025-07-14, github.com/chroma-core/context-rot) | All 18 models degrade with length; focused input beats full input for every model |
| NoLiMa (ICML 2025, github.com/adobe-research/NoLiMa); RULER (COLM 2024, github.com/NVIDIA/RULER); Lost in the Middle (TACL 2023); LongMemEval (ICLR 2025) | 2024–25 models fall off from about 32k; position effects; about 30% drop across sustained interactions |
| OpenRouter context-rot test (blog, 2026-12-01) | On 2026 1M-window models single facts held to 600–870k; counting and aggregation fell from 10/15 at 20k to 4/15 at 600k. Small samples |

**Reading:** for current 1M-window models no evidence puts a task-level quality cliff below about 380k. The
depth audit's own quality measurements were INSUFFICIENT at every depth (M5). The ceiling therefore rests on
the platform's auto-compaction point and on the gradual decline in aggregation and tracking, not on a measured
cliff. It should be a per-model figure, and a smaller-window model needs a lower one.

## 5. Pricing the interruption

No paper prices a context reset with a human term. Adjacent work: Mark, Gudith, Klocke, "The Cost of
Interrupted Work", CHI 2008 (people compensate by working faster, at higher stress); Iqbal and Horvitz,
"Disruption and Recovery of Computing Tasks", CHI 2007 (10–15 minutes to return to a suspended task); Zhang et
al., "Ask Less, Ask Better: Interruption Budgets", arXiv 2610.24411 (attention as a budgeted resource).

**[derivation]** The bound holds for any K, so a person-facing clear can use K_attended = K_machine + K_human
and a driver restart K_machine alone. Under steady growth the reset interval scales with √K, so doubling K
lengthens the interval by about 41%. K_human has no measured value; the depth audit measured wall-clock kept
per interruption (M4) but not its price.

## 6. Adopted and rejected, for the design

| Approach | Verdict | Why |
|---|---|---|
| Accumulate (depth − R) × cache-read price per request; reset when the sum reaches K | **Adopt** | 2-competitive with no forecast; optimal under steady growth; no fixed fraction can match it across models and stages |
| Threshold c = 1 | **Adopt** | Minimax-optimal and the steady-state optimum |
| Compare K with the current per-request rate, or with projected remaining cost | **Reject** | The rate comparison is Ω(√n)-competitive (Dooly et al.); a projection needs a forecast the depth audit could not score |
| Randomized threshold (e/(e−1)) | **Reject** | Worst-case-only gain; resets become unpredictable to the person |
| Learned or predicted c (Kumar et al.; Harada et al.) | **Defer** | Needs a scored forecast or a policy pool; revisit with data |
| Fixed fraction of the window as the soft trigger | **Reject** | The optimum is window-independent (ContextPilot Prop. 4); kept only as the fallback when price or window is unknown |
| A fixed hard ceiling, per model, below auto-compaction | **Adopt** | Keeps the bound; covers quality the cost cannot see; every framework that has a soft trigger also has a hard cap |
| Today's 20% (200k on 1M) as that ceiling | **Reject as quality evidence** | No source shows a quality cliff there for 1M models; the depth audit's H = .10 is a growth-to-a-clean-stop figure, not a quality figure, and is a separate input |
| Bias-control and other non-cost clears | **Keep** | Exogenous resets split the run; the bound holds per piece |
| K as a measured, per-stage figure including re-work | **Adopt** | K varies 3× between planning and execution (depth audit M1) and grows with depth (Suneja et al.) |
| A human term in K for person-facing clears | **Adopt the shape, not a number** | The bound holds for any K; the figure is a judgment the design must name |
| Compaction instead of reset | **Reject** | Retired by the 2026-07-31 decision; summaries are lossy (Compact-Bench, Salle) |
| Persist constraints and obligations to disk before a reset | **Adopt as direction** | Salle, Compact-Bench, Suneja; matches the depth audit's M8 (anchored handoffs), which is a separate follow-up |

## 7. Questions the research leaves to the design

- **Where K comes from at run time:** a constant per stage taken from the depth audit's M1, or a per-repo figure
  computed from run records. The theory needs only that K be fixed within a phase.
- **What growth means for a subagent:** the rule is the same; its R is its own start depth and its K is the
  cost of a fresh dispatch or of handing back early. Short subagents rarely accumulate K, so the rule does
  nothing for them, which is the right outcome.
- **The ceiling value** per model, given auto-compaction near 367k on 1M windows and the depth audit's growth
  figure H.
- **The human term**, if any, for a person-facing clear.

## Sources not confirmed

- "Martin and Roger", cited by the depth audit: not found after three searches.
- Fleischer's Bahncard problem (TCS 2001), Meyerson's parking permit problem (FOCS 2005), Seiden (STOC 2000),
  Albers and Bals, Buchbinder–Jain–Naor: seen only in citations.
- The software-rejuvenation literature (Trivedi et al.) uses stochastic renewal models, the likely source of the
  depth audit's "renewal" framing; no competitive treatment was found.
- Folio (arXiv 2611.16627), "Context Is Inventory" (Cheng 2026), CADOC (arXiv 2609.37012), TokenPilot: seen in a
  search result only.
- Maâmra, "Switching LLMs mid-conversation is a ski-rental problem", Edgee blog, 2026-11-10: a practitioner
  write-up with the same 1 + max(λ, 1/λ) formula; context only.
- No paper was found that applies ski rental or TCP acknowledgment to LLM context reset.

## Coverage

Two research passes read 40+ sources; the four that the answer rests on (Bhore et al., Salle et al., Yang et
al., Suneja et al.) were fetched a second time and quoted directly. The theory section's charging argument is
this report's own adaptation and has not been reviewed by a second reader. No devcycle data was re-measured
for this report: every devcycle figure is the depth audit's.
