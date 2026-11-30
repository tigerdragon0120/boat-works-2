# V8 empirical entry and scenario ranking

Revision: `V8_FORECAST_10_EMPIRICAL_ENTRY` / `V8_RULE_BUY_5_EMPIRICAL`.

## Purpose

Build PRE from each racer's observed frame-to-course movement, actual-course
finishes and known winning methods. Remove the unconditional inside bonus,
outside-course subtraction, hand-written follower bonuses and reserved suji
tickets from the new forecast path. Historical forecasts retain their original
records, revisions, tickets, odds and verification.

## Source boundaries

- Official term profiles supply course starts, finishes and average ST.
- BOATCAST WAKU10 supplies recent same-frame observations. Only explicitly
  observed courses (`course_inferred:false`) inform entry prediction.
- The existing cached 30-day V8PatternEvidence read supplies complete, verified
  six-boat result records, observed courses and official methods. No new network
  request is made per racer or race.
- Records must have a coherent race identity and source chronology. The target
  race, future observations, conflicting duplicates and inferred actual courses
  are excluded. A known zero count is distinct from an unavailable method.
- App-collected history is a partial sample, not the whole official race history.
  The official term sample and recent sample are not added together.
- Official six-method records are retained, including 抜き and 恵まれ. A first-turn
  diagram does not invent the route of a later overtake or an incident. Their
  results still contribute to the racer's observed first-place frequency.
- 直まくり is not a separate official result field. Records without an observed
  subtype remain まくり.

## Entry model

`v8EntryModel.js` selects up to three valid six-boat permutations from observed
transitions. The selected permutation is evaluated; the remaining permutations
are explicitly reference candidates, not an ensemble probability distribution.

Same-frame history needs at least five observed courses. WAKU10 is preferred;
app same-frame history is an alternative, never pooled with overlapping WAKU10.
Other-frame history is a weaker fallback: at least twelve observations, four
actual inward transitions and a 0.5 comparison weight. Source counts and the
assigned course are saved separately. Conflicting front moves cannot assign two
racers to the same course. No racer-name rule or guessed deep-start distance is
used. Insufficient evidence falls back to the explicitly labeled frame order.

A program marked 進入固定 fixes the PRE order. Complete exhibition replaces the
selected order for FINAL scoring while preserving the PRE expected order and
source evidence. Contradiction with a fixed-entry program holds BUY for review.
Incomplete or duplicated exhibition courses do not become a complete FINAL.

## Ranking

The model remains an **uncalibrated comparison score**, not an estimated win
probability. Recorded frequencies have their own named denominators.

1. Evaluate the racer against the selected actual/expected course.
2. Combine the existing field-quality score (0.6) with the official adjusted
   course first-place frequency (0.4), when the latter is available. A recent
   verified sample can modify that frequency using `n / (n + 20)` shrinkage.
   If WAKU10 finish data already contributed to field quality, the overlapping
   app recent-finish adjustment is disabled. The history still supplies methods.
3. Compare the racer's recorded methods with the venue's same-course method
   composition, using ten prior wins. Missing methods are not fake zeroes. The
   difference from the best supported method is a bounded comparison adjustment.
   An observed method can add a candidate outside the usual course template.
4. Apply the venue course first-place frequency once. The method composition is
   already used in step 3 and is not multiplied into the head a second time.
5. Preserve the validated FINAL weather adjustment from the previous revision.
6. Rank each head's 20 legal ordered follower pairs from racer role-specific
   course finishes and venue frequencies. A supported venue/course/method pair
   history may adjust this score. No fixed inward/outward or suji bonus remains.
7. Deduplicate all 120 trifectas, retaining the best supported explanation.
   Select the continuous top 6–12 by saved score (`global_rank` 1 through N).
   Heads or `1=3` / `1=4` families do not reserve lower-ranked slots.

BUY still requires prospective PRE, complete exhibition, venue evidence,
concentration, valid whole-set odds and the deadline margin. A wide or ambiguous
field is held; the ranking is not rearranged to manufacture a passing BUY.

## Persistence and display

`entry_evidence` saves expected order, source counts and reference hypotheses.
`empirical_evidence` freezes the verified racer history and denominator-specific
counts. Each scenario carries its course/method explanation. The capture index
contains a compact history source key so newly available history can append a
new PRE without overwriting the earlier observation. Optional source loss keeps
the richer saved record. Policy 4 and prior scenario ticket formats remain read
compatible.

The race screen shows entry evidence, selected-scenario evidence, the top six
scenario cards and a control for the other saved scenarios. Venue/weather
analysis exposes all six courses and all six official result methods. Observed
rates, small sample counts, model scores and missing values remain distinct.

## Validation

Tests cover source chronology, target/future exclusion, unique course assignment,
multiple front movers, fixed entry, PRE preservation, exhibition course changes,
2差し / 2まくり / 5まくり差し, non-inside leaders, unknown method denominators,
overlapping recent-history prevention, all 120 tickets, continuous rank selection,
BUY holds, saved policy compatibility and UI evidence rendering.

This release establishes the data-dependent behavior. Out-of-sample accuracy,
profitability and probability calibration require subsequent prospective records;
they are not established by the implementation tests.
