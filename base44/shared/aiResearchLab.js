// AIデータ研究室の決定論的な研究ロジック。
// ここには純粋関数だけを置く(LLM・外部API・DBアクセスなし)。数値は保存済みの実測値だけを使い、
// 欠損は null のまま扱って 0 や推定値で埋めない。
import {VENUE_NAME} from './venueLab.js';

export const AI_LAB_DEFINITION_VERSION = 'AI_LAB_1';
// 双方 n<10 は発見に出さない。n<30 は参考値。比較の定義はここだけで持つ。
export const MIN_FINDING_N = 10;
export const REFERENCE_N = 30;
export const MAX_PER_CATEGORY = 8;
export const Z_95 = 1.96;
export const CATEGORY_ORDER = ['VENUE', 'RACER', 'MOTOR', 'MEET', 'ENVIRONMENT', 'ACCUMULATION'];
export const CATEGORY_LABELS = {
  VENUE: '場', RACER: '選手', MOTOR: 'モーター', MEET: '節間', ENVIRONMENT: '環境', ACCUMULATION: 'データ蓄積',
};

const num = (value) => (value === null || value === undefined || value === '' ? null : (Number.isFinite(Number(value)) ? Number(value) : null));
export const round1 = (value) => (Number.isFinite(Number(value)) ? Math.round(Number(value) * 10) / 10 : null);
export const signed = (value) => (value == null || !Number.isFinite(Number(value)) ? '—' : `${Number(value) > 0 ? '+' : ''}${round1(value)}`);
export const venueName = (code) => VENUE_NAME[String(code ?? '').padStart(2, '0')] || String(code ?? '');

/** 決定的な短いID。同じ入力からは常に同じ値になる(日付は入れない)。 */
export function stableHash(value) {
  const text = String(value ?? '');
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 16777619) >>> 0;
    h2 = (h2 + Math.imul(code, i + 7)) >>> 0;
  }
  return (h1.toString(36) + h2.toString(36)).replace(/[^a-z0-9]/g, '').slice(0, 8).padEnd(8, '0');
}

/** 比較条件を含む安定ID。条件・比較群・対象・観点が変われば別の発見になる。 */
export function findingKey(parts) {
  const raw = [parts.category, parts.scope_key, parts.dimension, parts.condition_key, parts.comparison_key].join('|');
  return `${parts.category}:${stableHash(raw)}`;
}

/**
 * 条件群と独立した比較群の差(ポイント)と95%区間。
 * 正規近似の2標本比較。件数が分かる場合は hits を渡し、割合しか無い場合は rate(%) を渡す。
 */
export function comparisonMetric(condition, baseline) {
  const conditionN = num(condition?.n);
  const baselineN = num(baseline?.n);
  if (!conditionN || !baselineN || conditionN <= 0 || baselineN <= 0) return null;
  const conditionHits = num(condition?.hits);
  const baselineHits = num(baseline?.hits);
  const conditionRate = num(condition?.rate) ?? (conditionHits != null ? (conditionHits / conditionN) * 100 : null);
  const baselineRate = num(baseline?.rate) ?? (baselineHits != null ? (baselineHits / baselineN) * 100 : null);
  if (conditionRate == null || baselineRate == null) return null;
  if (conditionRate < 0 || conditionRate > 100 || baselineRate < 0 || baselineRate > 100) return null;
  const p1 = conditionRate / 100;
  const p2 = baselineRate / 100;
  const diff = conditionRate - baselineRate;
  const se = Math.sqrt((p1 * (1 - p1)) / conditionN + (p2 * (1 - p2)) / baselineN) * 100;
  const half = Z_95 * se;
  return {
    condition_n: conditionN,
    condition_hits: conditionHits != null ? Math.round(conditionHits) : null,
    condition_rate: round1(conditionRate),
    baseline_n: baselineN,
    baseline_hits: baselineHits != null ? Math.round(baselineHits) : null,
    baseline_rate: round1(baselineRate),
    diff_pt: round1(diff),
    ci_low_pt: round1(diff - half),
    ci_high_pt: round1(diff + half),
    significant: (diff - half) * (diff + half) > 0,
    method: '2標本の正規近似(95%区間)',
  };
}

/** 双方の母数で水準を決める。10件未満は発見にしない。 */
export function findingLevel(conditionN, baselineN) {
  const min = Math.min(num(conditionN) || 0, num(baselineN) || 0);
  if (min < MIN_FINDING_N) return null;
  return min >= REFERENCE_N ? 'OK' : 'REFERENCE';
}

const levelRank = (level) => (level === 'OK' ? 0 : 1);
// 区間が0を含む差は「発見」として優先しない(母数のある差を先に採る)。
const significanceRank = (item) => (item.metric?.significant === false ? 1 : 0);
const byStrength = (a, b) => levelRank(a.level) - levelRank(b.level)
  || significanceRank(a) - significanceRank(b)
  || Math.abs(num(b.metric?.diff_pt) || 0) - Math.abs(num(a.metric?.diff_pt) || 0)
  || (num(b.metric?.condition_n) || 0) - (num(a.metric?.condition_n) || 0);

/** 発見1件を組み立てる。文はテンプレートのみ。 */
export function makeFinding(input) {
  const caveats = [...(input.caveats || [])];
  if (input.metric && input.metric.significant === false) {
    caveats.push('95%区間が0を含むため、この差は「差がある」とはまだ言えません（観察の途中経過）。');
  }
  return {
    finding_key: findingKey(input),
    category: input.category,
    kind: input.kind || 'COMPARISON',
    level: input.level || 'OK',
    title: input.title,
    statement: input.statement,
    scope: input.scope || {},
    dimension: input.dimension,
    condition: input.condition || {},
    comparison: input.comparison || {},
    metric: input.metric || null,
    period: input.period || {},
    caveats,
    note: input.note || null,
    definition: {
      category: input.category,
      scope_key: input.scope_key,
      dimension: input.dimension,
      condition_key: input.condition_key,
      comparison_key: input.comparison_key,
      definition_version: AI_LAB_DEFINITION_VERSION,
    },
  };
}

/**
 * 同じ根拠かどうかの識別子。数値と期間が同じなら「同じスナップショットの再掲」とみなす。
 * 日付ではなく数値そのものを見るため、根拠が変わらない限り確認回数を増やさない。
 */
export function evidenceKeyOf(finding) {
  const metric = finding?.metric || {};
  const digest = [
    metric.condition_n, metric.condition_hits, metric.baseline_n, metric.baseline_hits,
    metric.diff_pt, metric.ci_low_pt, metric.ci_high_pt, metric.condition_rate, metric.baseline_rate,
    metric.average_finish, metric.diff_finish,
  ].map((value) => (value == null ? '' : String(value))).join(',');
  const date = finding?.period?.to || finding?.period?.from || '';
  return stableHash([finding?.finding_key, digest, date].join('|'));
}

const REFERENCE_NOTE = '双方の母数が30件未満のため参考値です。';
const BASE_CAVEATS = [
  '条件群と比較群は独立に集計していますが、同じ日に同じ条件で揃えられない場合は集計期間の差が残ります。',
  '複数の条件を同時に調べているため、偶然目立つ差が混ざります。因果を示すものではありません。',
];

/** 場×実進入コース: 条件群=その場のコース、比較群=同じコースの他場(同じ集計期間)。 */
export function venueCourseFindings(rows = [], period = {}) {
  const usable = (rows || []).filter((row) => row?.data_status === 'READY' && Array.isArray(row.course) && row.course.length);
  if (!usable.length) return [];
  const totals = new Map();
  for (const row of usable) {
    for (const item of row.course) {
      const course = num(item?.course);
      const runs = num(item?.runs) || 0;
      const first = num(item?.first) || 0;
      if (!course || !runs) continue;
      const total = totals.get(course) || {runs: 0, first: 0};
      total.runs += runs;
      total.first += first;
      totals.set(course, total);
    }
  }
  const findings = [];
  for (const row of usable) {
    const venue = String(row.venue_code || '').padStart(2, '0');
    const candidates = [];
    for (const item of row.course) {
      const course = num(item?.course);
      const runs = num(item?.runs) || 0;
      const first = num(item?.first) || 0;
      const total = totals.get(course);
      if (!course || !total) continue;
      const baselineN = total.runs - runs;
      const baselineHits = total.first - first;
      const level = findingLevel(runs, baselineN);
      if (!level || baselineHits < 0) continue;
      const metric = comparisonMetric({hits: first, n: runs}, {hits: baselineHits, n: baselineN});
      if (!metric) continue;
      candidates.push({course, runs, first, level, metric});
    }
    if (!candidates.length) continue;
    candidates.sort(byStrength);
    const pick = candidates[0];
    const metric = pick.metric;
    findings.push(makeFinding({
      category: 'VENUE',
      scope: {venue_code: venue, venue_name: venueName(venue)},
      scope_key: `VENUE:${venue}`,
      dimension: 'COURSE',
      condition_key: `COURSE:${pick.course}`,
      comparison_key: `OTHER_VENUES:COURSE:${pick.course}`,
      level: pick.level,
      title: `${venueName(venue)}の${pick.course}コース`,
      statement: `${venueName(venue)}の${pick.course}コースは1着率${metric.condition_rate}%（${pick.first}/${pick.runs}）で、`
        + `同じ${pick.course}コースの他場${metric.baseline_rate}%（${metric.baseline_hits}/${metric.baseline_n}）との差は`
        + `${signed(metric.diff_pt)}pt（95%区間 ${signed(metric.ci_low_pt)}〜${signed(metric.ci_high_pt)}）。`,
      condition: {label: `${pick.course}コース`, course: pick.course},
      comparison: {label: `他場の${pick.course}コース`, course: pick.course, exclude: [venue]},
      metric,
      period,
      caveats: [...BASE_CAVEATS, '場ごとに開催日程・相手層・期間が異なるため、この差が場の性質だけを示すものではありません。'],
      note: pick.level === 'REFERENCE' ? REFERENCE_NOTE : null,
    }));
  }
  return findings.sort(byStrength).slice(0, MAX_PER_CATEGORY);
}

const windBasisNote = (key) => {
  const text = String(key || '');
  if (text.includes('|CALM|')) return '風速0m(公式:無風)として集計された条件です。';
  if (text.includes('|OFFICIAL_ICON:') || text.includes('|COMPASS_TEXT:') || text.includes('|RELATIVE_TEXT:')) {
    return '公式の風向表記をそのまま使い、向かい風・追い風・横風への変換は行いません(向きは未判定)。';
  }
  return '保存済みの風向識別子をそのまま使っています。';
};

/** 場×気象条件: 条件群=その条件、比較群=同じ場のその他の条件(同じ集計期間)。 */
export function environmentFindings(rows = [], period = {}) {
  const findings = [];
  for (const row of rows || []) {
    const weather = row?.weather;
    if (weather?.status !== 'READY') continue;
    const baselineN = num(weather?.baseline?.sample_size);
    const baselineRate = num(weather?.baseline?.head1_rate);
    if (!baselineN || baselineRate == null) continue;
    const venue = String(row.venue_code || '').padStart(2, '0');
    const candidates = [];
    for (const group of weather.groups || []) {
      const n = num(group?.sample_size) || 0;
      const rate = num(group?.head1_rate);
      if (n < MIN_FINDING_N || rate == null) continue;
      const restN = baselineN - n;
      if (restN < MIN_FINDING_N) continue;
      const restHits = (baselineRate * baselineN) / 100 - (rate * n) / 100;
      if (restHits < 0 || restHits > restN) continue;
      const level = findingLevel(n, restN);
      if (!level) continue;
      const metric = comparisonMetric({rate, n}, {rate: (restHits / restN) * 100, n: restN});
      if (!metric) continue;
      const label = group?.label || `${group?.direction ?? '風向未確認'}・風速${group?.wind ?? '—'}・波高${group?.wave ?? '—'}`;
      candidates.push({group, label, n, level, metric});
    }
    if (!candidates.length) continue;
    candidates.sort(byStrength);
    const pick = candidates[0];
    const metric = pick.metric;
    findings.push(makeFinding({
      category: 'ENVIRONMENT',
      scope: {venue_code: venue, venue_name: venueName(venue)},
      scope_key: `VENUE:${venue}`,
      dimension: 'WEATHER',
      condition_key: `WEATHER:${String(pick.group?.key || pick.label)}`,
      comparison_key: `SAME_VENUE_OTHER_CONDITIONS`,
      level: pick.level,
      title: `${venueName(venue)}の${pick.label}`,
      statement: `${venueName(venue)}では${pick.label}のとき1コース1着率${metric.condition_rate}%（n=${metric.condition_n}）、`
        + `同じ場のその他の条件${metric.baseline_rate}%（n=${metric.baseline_n}）との差は`
        + `${signed(metric.diff_pt)}pt（95%区間 ${signed(metric.ci_low_pt)}〜${signed(metric.ci_high_pt)}）。`,
      condition: {label: pick.label, key: pick.group?.key || null, direction: pick.group?.direction ?? null, wind: pick.group?.wind ?? null, wave: pick.group?.wave ?? null},
      comparison: {label: '同じ場のその他の気象条件'},
      metric,
      period,
      caveats: [...BASE_CAVEATS, windBasisNote(pick.group?.key), '気象条件は場・季節・時間帯に強く結びつくため、条件そのものの効果とは切り分けられません。気象補正は行っていません。'],
      note: pick.level === 'REFERENCE' ? REFERENCE_NOTE : null,
    }));
  }
  return findings.sort(byStrength).slice(0, MAX_PER_CATEGORY);
}

const RACER_DIMENSIONS = [
  {key: 'venue', label: '場', bucket: (counters) => counters?.venue, labelOf: (value) => venueName(value)},
  {key: 'course', label: '実進入コース', bucket: (counters) => counters?.course, labelOf: (value) => `${value}コース`},
  {key: 'wind_speed', label: '風速帯', bucket: (counters) => counters?.wind_speed, labelOf: (value) => `風速${value}`},
  {key: 'wave', label: '波高帯', bucket: (counters) => counters?.wave, labelOf: (value) => `波高${value}`},
  {key: 'water', label: '水温帯', bucket: (counters) => counters?.water, labelOf: (value) => `水温${value}`},
];

/** 選手: 条件群=その選手の条件内、比較群=同じ選手の条件外(独立)。24場・進入コース・風/波/水温を対象。 */
export function racerFindings(rows = [], period = {}) {
  const findings = [];
  for (const row of rows || []) {
    const counters = row?.counters;
    const totalRuns = num(counters?.runs) || 0;
    const totalWins = num(counters?.wins) || 0;
    if (totalRuns < MIN_FINDING_N) continue;
    const registration = String(row.registration_number || '');
    const name = row.racer_name || registration;
    const candidates = [];
    for (const dimension of RACER_DIMENSIONS) {
      const bucket = dimension.bucket(counters);
      if (!bucket || typeof bucket !== 'object') continue;
      for (const [key, value] of Object.entries(bucket)) {
        const runs = num(value?.runs) || 0;
        const wins = num(value?.wins) || 0;
        const baselineN = totalRuns - runs;
        const baselineHits = totalWins - wins;
        if (runs < MIN_FINDING_N || baselineN < MIN_FINDING_N || baselineHits < 0) continue;
        const level = findingLevel(runs, baselineN);
        if (!level) continue;
        const metric = comparisonMetric({hits: wins, n: runs}, {hits: baselineHits, n: baselineN});
        if (!metric) continue;
        candidates.push({dimension, key, label: dimension.labelOf(key), runs, wins, level, metric});
      }
    }
    if (!candidates.length) continue;
    candidates.sort(byStrength);
    const pick = candidates[0];
    const metric = pick.metric;
    findings.push(makeFinding({
      category: 'RACER',
      scope: {registration_number: registration, racer_name: name},
      scope_key: `RACER:${registration}`,
      dimension: pick.dimension.key.toUpperCase(),
      condition_key: `${pick.dimension.key}:${pick.key}`,
      comparison_key: `SAME_RACER_OTHER_${pick.dimension.key.toUpperCase()}`,
      level: pick.level,
      title: `${name}（${registration}）の${pick.label}`,
      statement: `${name}（登録番号${registration}）は${pick.label}で1着率${metric.condition_rate}%（${pick.wins}/${pick.runs}）、`
        + `それ以外の${metric.baseline_n}走では${metric.baseline_rate}%（${metric.baseline_hits}/${metric.baseline_n}）で`
        + `差は${signed(metric.diff_pt)}pt（95%区間 ${signed(metric.ci_low_pt)}〜${signed(metric.ci_high_pt)}）。`,
      condition: {label: pick.label, dimension: pick.dimension.key, key: pick.key},
      comparison: {label: `同じ選手の${pick.dimension.label}以外`, dimension: pick.dimension.key},
      metric,
      period: {from: row.period_from || period.from || null, to: row.period_to || period.to || null},
      caveats: [...BASE_CAVEATS, '進入コースは番組編成と枠順で決まり、気象は場と季節に強く結びつくため、条件そのものの効果とは切り分けられません。'],
      note: pick.level === 'REFERENCE' ? REFERENCE_NOTE : null,
    }));
  }
  return findings.sort(byStrength).slice(0, 6);
}

/** モーター: 同一開催内の実測だけを観測事実として示す(順位づけはしない)。 */
export function motorObservations(meets = [], motors = [], period = {}) {
  const byMeet = new Map();
  for (const motor of motors || []) {
    const key = String(motor?.meet_key || '');
    if (!key) continue;
    const list = byMeet.get(key) || [];
    list.push(motor);
    byMeet.set(key, list);
  }
  const findings = [];
  for (const meet of meets || []) {
    const meetKey = String(meet?.meet_key || '');
    const list = byMeet.get(meetKey) || [];
    if (!list.length) continue;
    const meetAverage = num(meet?.meet_avg_finish);
    const provisional = meet?.identity_level !== 'EXCHANGE_VERIFIED';
    const candidates = [];
    for (const motor of list) {
      const runs = num(motor?.stats?.runs) || 0;
      const average = num(motor?.stats?.avg_finish);
      const averageOfMeet = num(motor?.relative?.meet_avg_finish) ?? meetAverage;
      const diff = num(motor?.relative?.diff) ?? (average != null && averageOfMeet != null ? round1(average - averageOfMeet) : null);
      const number = num(motor?.motor_number);
      if (runs < 3 || diff == null || number == null) continue;
      candidates.push({motor, runs, average, averageOfMeet, diff, number});
    }
    if (!candidates.length) continue;
    candidates.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
    for (const pick of candidates.slice(0, 2)) {
      const venue = String(meet.venue_code || '').padStart(2, '0');
      findings.push(makeFinding({
        category: 'MOTOR',
        kind: 'OBSERVATION',
        scope: {
          venue_code: venue, venue_name: venueName(venue), meet_key: meetKey,
          meet_start: meet.meet_start || null, motor_number: pick.number,
          period_key: meet.period_key || 'UNCONFIRMED',
        },
        scope_key: `MOTOR:${venue}:${meetKey}:${pick.number}`,
        dimension: 'MEET_RUNS',
        condition_key: `MOTOR_RUNS:${pick.runs}`,
        comparison_key: `SAME_MEET_AVERAGE`,
        level: 'OBSERVATION',
        title: `${venueName(venue)} ${pick.number}号機（同一開催${pick.runs}走）`,
        statement: `${venueName(venue)}の${pick.number}号機は同一開催の${pick.runs}走で平均着順${round1(pick.average)}、`
          + `開催平均${round1(pick.averageOfMeet)}との差は${signed(pick.diff)}着（負が好走）。`,
        condition: {label: `同一開催の${pick.runs}走`, runs: pick.runs},
        comparison: {label: '同じ開催の全モーター平均着順', value: round1(pick.averageOfMeet)},
        metric: {
          condition_n: pick.runs, condition_rate: null, baseline_n: null,
          diff_pt: null, ci_low_pt: null, ci_high_pt: null, significant: null,
          method: '母数が少ないため区間推定は行いません(観測事実のみ)',
          average_finish: round1(pick.average), meet_average_finish: round1(pick.averageOfMeet),
          diff_finish: signed(pick.diff),
        },
        period,
        caveats: [
          '選手とモーターの性能は分離できません。同じモーターでも乗る選手が変われば着順は変わります。',
          provisional ? '公式の交換期が未確認のため、同一開催内の比較に限ります(開催をまたいだ統合はしません)。' : '交換期は公式確認済みですが、部品交換の有無は未取得です。',
          '母数が少ないため順位づけや確度の断定はしません。',
        ],
        note: pick.runs < REFERENCE_N ? '同一開催の走数が30未満の観測事実です。' : null,
      }));
    }
  }
  return findings.slice(0, MAX_PER_CATEGORY);
}

/** 節間: 条件群=節間評価が高い群、比較群=低い群(同じ日・独立)。加えて実走の観測事実。 */
export function meetFindings(rows = [], period = {}) {
  const usable = (rows || []).filter((row) => {
    const races = num(row?.races_observed) || 0;
    return races >= 1 && num(row?.raw?.wins) != null && num(row?.condition_score) != null;
  });
  const findings = [];
  if (usable.length) {
    const high = usable.filter((row) => (num(row.condition_score) || 0) >= 60);
    const low = usable.filter((row) => (num(row.condition_score) || 0) < 60);
    const sum = (list) => list.reduce((acc, row) => ({
      runs: acc.runs + (num(row.races_observed) || 0),
      wins: acc.wins + (num(row.raw?.wins) || 0),
    }), {runs: 0, wins: 0});
    const highSum = sum(high);
    const lowSum = sum(low);
    const level = findingLevel(highSum.runs, lowSum.runs);
    const metric = level ? comparisonMetric({hits: highSum.wins, n: highSum.runs}, {hits: lowSum.wins, n: lowSum.runs}) : null;
    if (level && metric) {
      findings.push(makeFinding({
        category: 'MEET',
        scope: {date: period.to || null},
        scope_key: 'MEET:CONDITION_SCORE',
        dimension: 'CONDITION_SCORE',
        condition_key: 'SCORE:GE60',
        comparison_key: 'SCORE:LT60',
        level,
        title: '節間評価60以上と60未満の実走',
        statement: `節間評価60以上の選手は実走${metric.condition_n}走で1着率${metric.condition_rate}%（${metric.condition_hits}/${metric.condition_n}）、`
          + `60未満は${metric.baseline_n}走で${metric.baseline_rate}%（${metric.baseline_hits}/${metric.baseline_n}）、`
          + `差は${signed(metric.diff_pt)}pt（95%区間 ${signed(metric.ci_low_pt)}〜${signed(metric.ci_high_pt)}）。`,
        condition: {label: '節間評価60以上', threshold: 60},
        comparison: {label: '節間評価60未満'},
        metric,
        period,
        caveats: [...BASE_CAVEATS,
          '節間評価は同じ実走から算出しているため、同じ時点の実績との比較は循環的で、記述統計にとどまります。予測能力の証拠ではありません。',
          '節間評価は実走からの参考値で、気象補正は行っていません。会場・相手層・艇番の違いが残ります。'],
        note: level === 'REFERENCE' ? REFERENCE_NOTE : null,
      }));
    }
    const observations = usable
      .filter((row) => (num(row.races_observed) || 0) >= 3 && num(row?.raw?.finish_delta) != null)
      .sort((a, b) => Math.abs(num(b.raw.finish_delta)) - Math.abs(num(a.raw.finish_delta)))
      .slice(0, 2);
    for (const row of observations) {
      const registration = String(row.registration_number || '');
      const name = row.racer_name || registration;
      const races = num(row.races_observed) || 0;
      const delta = num(row.raw.finish_delta);
      const venue = String(row.venue_code || '').padStart(2, '0');
      findings.push(makeFinding({
        category: 'MEET',
        kind: 'OBSERVATION',
        scope: {registration_number: registration, racer_name: name, venue_code: venue, venue_name: venueName(venue), date: row.race_date || period.to || null},
        scope_key: `MEET:${venue}:${registration}`,
        dimension: 'FINISH_DELTA',
        condition_key: `RACES:${races}`,
        comparison_key: 'COURSE_EXPECTATION',
        level: 'OBSERVATION',
        title: `${name}（${registration}）の節間実走`,
        statement: `${venueName(venue)}の${name}（登録番号${registration}）は実走${races}走で、`
          + `コース別の期待着順より${Math.abs(delta).toFixed(2)}着${delta < 0 ? '良い' : '悪い'}（平均着順${round1(row.raw.avg_finish) ?? '—'}）。`,
        condition: {label: `節間${races}走`, races},
        comparison: {label: 'コース別の期待着順'},
        metric: {
          condition_n: races, condition_rate: null, baseline_n: null, diff_pt: null,
          ci_low_pt: null, ci_high_pt: null, significant: null,
          method: '母数が少ないため区間推定は行いません(観測事実のみ)',
          finish_delta: delta, avg_finish: round1(row.raw.avg_finish), st_mean: round1(row.raw.st_mean),
        },
        period,
        caveats: [
          '節間の実走は相手・進入・展示で変わるため、評価そのものの効果を示すものではありません。',
          '気象補正は未実施で、周回短縮・安定板の使用も未確認です。',
        ],
        note: '同一開催内の観測事実です。',
      }));
    }
  }
  return findings.slice(0, MAX_PER_CATEGORY);
}

/** 前日の蓄積件数。未取得(null)と0を区別し、対象範囲を明示する。 */
export function accumulationLines(accumulation) {
  const a = accumulation || {};
  const lines = [];
  const push = (label, value, unit, scope) => {
    lines.push({
      label, unit,
      value: value == null ? null : value,
      text: value == null ? `${label}: 未取得` : `${label}: ${value}${unit}${scope ? `（${scope}）` : ''}`,
    });
  };
  push('確定レース', a.races_unique_keys, 'R', a.races_scope);
  push('レースキー重複', a.races_duplicate_keys, '件', a.races_scope);
  push('結果確定', a.races_finished, 'R', a.races_scope);
  push('期待出走艇数', a.expected_slots, '艇', a.races_scope);
  push('選手履歴(ユニーク)', a.racer_history_unique_rows, '行', a.racer_history_scope);
  push('選手履歴(未取得艇)', a.racer_history_missing_slots, '艇', a.racer_history_scope);
  push('選手履歴カバー率', a.racer_history_coverage_pct, '%', a.racer_history_scope);
  push('選手履歴(生)', a.racer_history_rows, '行', a.racer_history_scope);
  push('RESULT_ACTUAL気象(ユニーク)', a.weather_unique_races, 'R', a.weather_scope);
  push('節間評価の保存', a.meet_condition_rows, '行', a.meet_condition_scope);
  push('モーター実測の保存', a.motor_rows, '行', a.motor_scope);
  return lines;
}

// 前回の更新が終わっていない状態。前提として「完了」とは扱わない。
const BLOCKING_STATUS = ['running', 'error', 'partial'];

/** 前提の充足状況からレポートの状態を決める。前提が未完了なら部分版にする。 */
export function reportStatus(prerequisites = {}) {
  const reasons = [];
  const racer = prerequisites.racer_lab || {};
  const motor = prerequisites.motor_lab || {};
  const venue = prerequisites.venue_lab || {};
  if (!racer.ready) reasons.push(`選手研究室が対象日まで更新されていません（最終${racer.last_date || '未取得'}）`);
  else if (racer.day_confirmed !== true && BLOCKING_STATUS.includes(String(racer.status || ''))) reasons.push(`選手研究室の前回更新が未完了です（状態: ${racer.status}）`);
  if (!motor.ready) reasons.push(`モーター研究室が対象日まで更新されていません（最終${motor.last_date || '未取得'}）`);
  else if (motor.day_confirmed !== true && BLOCKING_STATUS.includes(String(motor.status || ''))) reasons.push(`モーター研究室の前回更新が未完了です（状態: ${motor.status}）`);
  if (!venue.ready) reasons.push('24場研究室の参照表に実測がありません');
  return {status: reasons.length ? 'PARTIAL' : 'COMPLETE', reasons};
}

/**
 * 対象日時点のスナップショットかどうか。参照元が対象日より後の実測を含む場合は使わない
 * (過去日のレポートに後日のデータを混ぜない)。
 */
export function asOfGate({maxMeasuredDate = null, reportDate = null} = {}) {
  if (!reportDate) return {ok: false, reason: '対象日が不正です'};
  if (!maxMeasuredDate) return {ok: false, reason: '参照元の最大実測日が未取得です'};
  if (String(maxMeasuredDate) > String(reportDate)) {
    return {ok: false, reason: `参照元が対象日より後の実測（${maxMeasuredDate}）を含みます`};
  }
  return {ok: true, reason: null};
}

/** 保存の段取り。部分版は同じ行を更新し、確定版の訂正は別revisionにして旧版を誤りとして残す。 */
export function revisionPlan(latest, options = {}) {
  const reportDate = String(options?.reportDate || latest?.report_date || '');
  const baseKey = `${reportDate}|${AI_LAB_DEFINITION_VERSION}`;
  const force = options?.force === true;
  const reason = String(options?.reason || '').trim() || null;
  if (!latest) return {action: 'CREATE', revision: 1, report_key: baseKey, corrects: null};
  const current = Number(latest.revision) || 1;
  if (latest.status === 'PARTIAL') {
    return {action: 'UPDATE_PARTIAL', revision: current, report_key: latest.report_key || baseKey, corrects: null};
  }
  if (!force) return {action: 'SKIP', revision: current, report_key: latest.report_key || baseKey, corrects: null};
  if (!reason) return {action: 'REASON_REQUIRED', revision: current, report_key: latest.report_key || baseKey, corrects: null};
  return {
    action: 'CORRECT',
    revision: current + 1,
    report_key: `${baseKey}|r${current + 1}`,
    corrects: latest.report_key || baseKey,
  };
}

/** 発見の状態遷移。過去レポートは書き換えず、台帳の状態だけを進める。 */
export function nextFindingStatus(previous, metric) {
  if (!previous) return 'NEW';
  if (!metric) return 'UNCONFIRMED';
  const previousDiff = num(previous?.metric?.diff_pt);
  const diff = num(metric?.diff_pt);
  if (previousDiff == null || diff == null) return 'SUPPORTED';
  if (Math.sign(previousDiff) !== Math.sign(diff)) return 'WEAKENED';
  if (metric.significant === false) return 'WEAKENED';
  return 'SUPPORTED';
}

/**
 * 台帳の1行を、今回の観測で進める。
 * 数値も期間も同じなら「同じスナップショットの再掲」として扱い、新規支持・確認回数を増やさない。
 */
export function advanceFinding(previous, finding, date, reportKey, options = {}) {
  const evidenceKey = finding?.evidence_key || evidenceKeyOf(finding);
  const sameEvidence = !!(previous && previous.last_evidence_key && evidenceKey
    && previous.last_evidence_key === evidenceKey);
  const correction = options?.correction || null;
  const status = sameEvidence ? (previous?.status || 'NEW') : nextFindingStatus(previous, finding.metric);
  const transition = {
    date,
    status,
    same_evidence: sameEvidence,
    diff_pt: num(finding.metric?.diff_pt),
    ci_low_pt: num(finding.metric?.ci_low_pt),
    ci_high_pt: num(finding.metric?.ci_high_pt),
    condition_n: num(finding.metric?.condition_n),
    baseline_n: num(finding.metric?.baseline_n),
    report_key: reportKey,
  };
  const transitions = [...(Array.isArray(previous?.transitions) ? previous.transitions : []), transition].slice(-30);
  const corrections = [...(Array.isArray(previous?.corrections) ? previous.corrections : [])];
  if (correction?.reason) {
    corrections.push({
      date,
      reason: correction.reason,
      corrected_by_report_key: correction.byReportKey || reportKey,
      source_report_key: correction.sourceReportKey || null,
    });
  }
  return {
    finding_key: finding.finding_key,
    category: finding.category,
    kind: finding.kind,
    level: finding.level,
    title: finding.title,
    statement: finding.statement,
    scope: finding.scope,
    dimension: finding.dimension,
    condition: finding.condition,
    comparison: finding.comparison,
    metric: finding.metric,
    period: finding.period,
    caveats: finding.caveats,
    note: finding.note,
    definition_version: AI_LAB_DEFINITION_VERSION,
    first_seen_date: previous?.first_seen_date || date,
    last_confirmed_date: sameEvidence ? (previous?.last_confirmed_date || date) : date,
    status,
    occurrences: sameEvidence ? (num(previous?.occurrences) || 1) : (num(previous?.occurrences) || 0) + 1,
    evidence_repeats: sameEvidence ? (num(previous?.evidence_repeats) || 0) + 1 : (num(previous?.evidence_repeats) || 0),
    last_evidence_key: evidenceKey || previous?.last_evidence_key || null,
    evidence: finding.evidence || previous?.evidence || null,
    correction_reason: corrections.length ? corrections[corrections.length - 1].reason : (previous?.correction_reason || null),
    corrections: corrections.slice(-10),
    transitions,
    last_report_key: reportKey,
  };
}

/** カテゴリ別の状態と説明。母数不足でも「データ蓄積」の事実は必ず出す。 */
export function categoryBlocks({findings = [], accumulation = null, missing = [], unavailable = null} = {}) {
  return CATEGORY_ORDER.map((key) => {
    const items = findings.filter((finding) => finding.category === key);
    const observations = items.filter((finding) => finding.kind === 'OBSERVATION').length;
    const comparisons = items.length - observations;
    let status = 'OK';
    let note = null;
    if (unavailable && unavailable[key]) {
      // 対象日時点のスナップショットが無いカテゴリは、別時点の値で代用しない。
      status = 'UNAVAILABLE';
      note = unavailable[key];
    } else if (key === 'ACCUMULATION') {
      const measured = accumulation?.races_unique_keys;
      status = measured == null ? 'NO_DATA' : measured > 0 ? 'OK' : 'NO_DATA';
      note = measured == null ? '対象日の蓄積件数を取得できませんでした（0件ではありません）。' : null;
    } else if (!items.length) {
      status = 'INSUFFICIENT';
      note = '比較できる母数（双方10件以上）が揃っていません。データ蓄積の件数だけを示します。';
    } else if (items.every((finding) => finding.level === 'REFERENCE' || finding.level === 'OBSERVATION')) {
      status = 'REFERENCE';
      note = '母数30件未満または少数走のため、参考値・観測事実として表示します。';
    }
    const related = missing.filter((text) => text.startsWith(key));
    return {
      key,
      label: CATEGORY_LABELS[key],
      status,
      note,
      findings: items.length,
      comparisons,
      observations,
      missing: related,
    };
  });
}