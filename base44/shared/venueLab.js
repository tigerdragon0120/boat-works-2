// 24場研究室: 確定結果から数えた場別の実測集計(純粋関数)。
// 守る規則:
//  - 1レースは race_key で1回だけ数える(重複行は採用しない)
//  - 枠番と実進入コースは別項目。片方が無いレースを他方へ読み替えない
//  - 分母0は 0% ではなく null(未算出)。母数は必ず一緒に返す
//  - 気象は実測値のみ。未取得は欠損として数え、推定で埋めない
//  - 予想・BUY判定・既存履歴には一切使わない
export const VENUE_LAB_REVISION = 'VENUE_LAB_1';
export const MIN_SAMPLE = 30;
export const MIN_REFERENCE = 10;
export const VENUE_LIST = [
  ['01', '桐生'], ['02', '戸田'], ['03', '江戸川'], ['04', '平和島'], ['05', '多摩川'], ['06', '浜名湖'],
  ['07', '蒲郡'], ['08', '常滑'], ['09', '津'], ['10', '三国'], ['11', 'びわこ'], ['12', '住之江'],
  ['13', '尼崎'], ['14', '鳴門'], ['15', '丸亀'], ['16', '児島'], ['17', '宮島'], ['18', '徳山'],
  ['19', '下関'], ['20', '若松'], ['21', '芦屋'], ['22', '福岡'], ['23', '唐津'], ['24', '大村'],
].map(([code, name]) => ({code, name}));
export const VENUE_NAME = Object.fromEntries(VENUE_LIST.map(row => [row.code, row.name]));
export const METHOD_LABELS = {
  ESCAPE: '逃げ', SASHI: '差し', MAKURI: 'まくり', MAKURISASHI: 'まくり差し', NUKI: '抜き', MEGUMARE: '恵まれ',
};
export const BAND_LABELS = {
  LT1000: '1,000円未満', '1000_2999': '1,000〜2,999円', '3000_4999': '3,000〜4,999円',
  '5000_9999': '5,000〜9,999円', '10000_29999': '1万〜29,999円',
  '30000_99999': '3万〜99,999円', GE100000: '10万円以上',
};
export const TEMP_BANDS = {
  water: [[0, 14.999, '15℃未満'], [15, 19.999, '15〜19℃'], [20, 24.999, '20〜24℃'], [25, 99, '25℃以上']],
  air: [[-50, 9.999, '10℃未満'], [10, 19.999, '10〜19℃'], [20, 29.999, '20〜29℃'], [30, 99, '30℃以上']],
};

export const share = (count, total) => (total > 0 ? Math.round((count / total) * 1000) / 10 : null);
const int = value => (Number.isFinite(Number(value)) ? Number(value) : null);
const stamp = value => {
  const time = Date.parse(String(value ?? ''));
  return Number.isFinite(time) ? time : 0;
};
export const sampleLevel = n => (n >= MIN_SAMPLE ? 'OK' : n >= MIN_REFERENCE ? 'REFERENCE' : 'INSUFFICIENT');
const bandOf = (value, bands) => {
  const found = bands.find(([low, high]) => value >= low && value <= high);
  return found ? found[2] : null;
};

/** One row per race_key. A duplicated key keeps only the newest build. */
export function dedupeSamples(rows = []) {
  const out = new Map();
  for (const row of rows) {
    if (!row?.race_key || !row?.venue_code) continue;
    const key = String(row.race_key);
    const current = out.get(key);
    if (!current || stamp(row.built_at) > stamp(current.built_at)) out.set(key, row);
  }
  return [...out.values()];
}

export function newCounters() {
  return {
    races: 0, first_date: null, last_date: null, refunds: 0,
    payout_sum: 0, payout_n: 0, band_counts: {}, manzou: 0,
    method_counts: {}, method_n: 0,
    course: {}, frame: {},
    temp: {water: {}, air: {}, water_n: 0, air_n: 0, missing: 0},
  };
}

const slot = (map, key) => map[key] || (map[key] = {runs: 0, first: 0, second: 0, third: 0});

/** Merge one settled race into a venue's counters. `temps` = Race row (real measurements). */
export function applySample(counters, sample, temps = null) {
  counters.races += 1;
  const date = String(sample.race_date || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    if (!counters.first_date || date < counters.first_date) counters.first_date = date;
    if (!counters.last_date || date > counters.last_date) counters.last_date = date;
  }
  const boats = Array.isArray(sample.boats) ? sample.boats : [];
  let headCourse = null;
  for (const boat of boats) {
    const finish = int(boat.finish);
    const course = int(boat.result_course);
    const boatNo = int(boat.boat_number);
    if (course >= 1 && course <= 6) {
      const row = slot(counters.course, course);
      row.runs += 1;
      if (finish === 1) row.first += 1;
      else if (finish === 2) row.second += 1;
      else if (finish === 3) row.third += 1;
    }
    if (boatNo >= 1 && boatNo <= 6) {
      const row = slot(counters.frame, boatNo);
      row.runs += 1;
      if (finish === 1) row.first += 1;
      else if (finish === 2) row.second += 1;
      else if (finish === 3) row.third += 1;
    }
    if (finish === 1 && course >= 1 && course <= 6) headCourse = course;
  }
  if (headCourse == null) headCourse = int(sample.head_course);

  const payout = int(sample.payout);
  if (payout != null && payout > 0) {
    counters.payout_n += 1;
    counters.payout_sum += payout;
    const band = sample.payout_band || null;
    if (band) counters.band_counts[band] = (counters.band_counts[band] || 0) + 1;
    if (payout >= 10000) counters.manzou += 1;
  }
  if (sample.refund === true) counters.refunds += 1;
  const method = sample.winning_method || null;
  if (method && METHOD_LABELS[method]) {
    counters.method_n += 1;
    counters.method_counts[method] = (counters.method_counts[method] || 0) + 1;
  }

  const water = int(temps?.water_temp);
  const air = int(temps?.air_temp);
  if (water == null && air == null) {
    counters.temp.missing += 1;
    return counters;
  }
  const add = (kind, value) => {
    if (value == null) return;
    const label = bandOf(value, TEMP_BANDS[kind]);
    if (!label) return;
    const row = counters.temp[kind][label] || (counters.temp[kind][label] = {races: 0, head1: 0});
    row.races += 1;
    if (headCourse === 1) row.head1 += 1;
    counters.temp[kind === 'water' ? 'water_n' : 'air_n'] += 1;
  };
  add('water', water);
  add('air', air);
  return counters;
}

const courseRows = map => [1, 2, 3, 4, 5, 6].map(course => {
  const row = map[course] || {runs: 0, first: 0, second: 0, third: 0};
  return {
    course, runs: row.runs, first: row.first, second: row.second, third: row.third,
    first_rate: share(row.first, row.runs), second_rate: share(row.second, row.runs), third_rate: share(row.third, row.runs),
  };
});
const frameRows = map => [1, 2, 3, 4, 5, 6].map(boat => {
  const row = map[boat] || {runs: 0, first: 0, second: 0, third: 0};
  return {
    boat, runs: row.runs, first: row.first, second: row.second, third: row.third,
    first_rate: share(row.first, row.runs), second_rate: share(row.second, row.runs), third_rate: share(row.third, row.runs),
  };
});

export function summarize(counters) {
  const course = courseRows(counters.course);
  const frame = frameRows(counters.frame);
  const methods = Object.entries(counters.method_counts)
    .map(([key, races]) => ({key, label: METHOD_LABELS[key] || key, races, share: share(races, counters.method_n)}))
    .sort((a, b) => b.races - a.races);
  const bands = Object.keys(BAND_LABELS).map(key => ({
    key, label: BAND_LABELS[key], races: counters.band_counts[key] || 0,
    share: share(counters.band_counts[key] || 0, counters.payout_n),
  }));
  const outside = course.filter(row => row.course >= 3).reduce((sum, row) => sum + row.first, 0);
  const outsideRuns = course.filter(row => row.course >= 3).reduce((sum, row) => sum + row.runs, 0);
  return {
    course, frame, methods, bands,
    payouts: {
      races: counters.payout_n,
      avg: counters.payout_n ? Math.round(counters.payout_sum / counters.payout_n) : null,
      manzou_races: counters.manzou,
      manzou_rate: share(counters.manzou, counters.payout_n),
    },
    outside: {races: outsideRuns, first: outside, rate: share(outside, outsideRuns)},
    head1_rate: course[0].first_rate,
  };
}

function temperatureRows(counters, kind) {
  return TEMP_BANDS[kind].map(([, , label]) => {
    const row = counters.temp[kind][label] || {races: 0, head1: 0};
    return {label, races: row.races, head1_rate: share(row.head1, row.races)};
  });
}

const weatherGroups = profile => {
  const groups = Array.isArray(profile?.groups) ? profile.groups : [];
  return groups
    .filter(row => row?.condition?.ok && Number(row.sample_size) >= 5)
    .sort((a, b) => Number(b.sample_size) - Number(a.sample_size))
    .slice(0, 8)
    .map(row => ({
      key: row.key,
      direction: row.condition.direction_label || row.condition.direction_key || '—',
      wind: row.condition.wind_speed_label || '—',
      wave: row.condition.wave_height_label || '—',
      sample_size: Number(row.sample_size) || 0,
      head1_rate: share(row.course_counts?.['1'] || 0, Number(row.sample_size) || 0),
      outside_rate: share([3, 4, 5, 6].reduce((sum, c) => sum + (row.course_counts?.[String(c)] || 0), 0), Number(row.sample_size) || 0),
    }));
};

/** Findings always carry their own denominator; small samples are labelled, not hidden. */
function findingsFor(row, overall) {
  const out = [];
  const push = (key, text, sample) => out.push({key, text, sample, level: sampleLevel(sample)});
  const c1 = row.course.find(item => item.course === 1);
  if (c1?.runs > 0 && c1.first_rate != null) {
    const diff = overall.head1_rate != null ? Math.round((c1.first_rate - overall.head1_rate) * 10) / 10 : null;
    push('COURSE1', `1コースの1着率は${c1.first_rate}%（n=${c1.runs}${diff != null ? `、全体${overall.head1_rate}%との差${diff > 0 ? '+' : ''}${diff}pt` : ''}）`, c1.runs);
  }
  if (row.outside.races > 0 && row.outside.rate != null) {
    push('OUTSIDE', `3コース以降の1着は${row.outside.rate}%（n=${row.outside.races}）`, row.outside.races);
  }
  const makuri = row.methods.filter(item => ['MAKURI', 'MAKURISASHI'].includes(item.key)).reduce((sum, item) => sum + item.races, 0);
  if (row.methods.length) {
    push('METHOD', `まくり・まくり差しの決着は${share(makuri, row.methods.reduce((sum, item) => sum + item.races, 0))}%（n=${row.methods.reduce((sum, item) => sum + item.races, 0)}）`, row.methods.reduce((sum, item) => sum + item.races, 0));
  }
  if (row.payouts.races > 0 && row.payouts.manzou_rate != null) {
    push('PAYOUT', `1万円以上の配当（万舟）は${row.payouts.manzou_rate}%（n=${row.payouts.races}${overall.manzou_rate != null ? `、全体${overall.manzou_rate}%` : ''}）`, row.payouts.races);
  }
  const weather = (row.weather.groups || []).filter(group => group.sample_size >= MIN_REFERENCE && group.head1_rate != null)
    .sort((a, b) => b.sample_size - a.sample_size)[0];
  if (weather) {
    push('WEATHER', `${weather.direction}・風速${weather.wind}のとき1コース1着率${weather.head1_rate}%（n=${weather.sample_size}）`, weather.sample_size);
  }
  const temp = (row.temperature.water || []).filter(group => group.races >= MIN_REFERENCE && group.head1_rate != null)
    .sort((a, b) => b.races - a.races)[0];
  if (temp) push('WATER_TEMP', `水温${temp.label}のとき1コース1着率${temp.head1_rate}%（n=${temp.races}）`, temp.races);
  return out;
}

/** Build the 24 public rows. `temps` maps race_key -> Race row with real measurements. */
export function buildVenueLabRows({samples = [], temps = new Map(), profiles = new Map(), builtAt = new Date().toISOString()} = {}) {
  const unique = dedupeSamples(samples);
  const counters = new Map(VENUE_LIST.map(venue => [venue.code, newCounters()]));
  const globalCounters = newCounters();
  for (const sample of unique) {
    const code = String(sample.venue_code).padStart(2, '0');
    const row = counters.get(code);
    if (!row) continue;
    const temp = temps.get(sample.race_key) || null;
    applySample(row, sample, temp);
    applySample(globalCounters, sample, temp);
  }
  const globalSummary = summarize(globalCounters);
  const overall = {
    races: globalCounters.races,
    head1_rate: globalSummary.head1_rate,
    outside_rate: globalSummary.outside.rate,
    manzou_rate: globalSummary.payouts.manzou_rate,
    avg_payout: globalSummary.payouts.avg,
  };
  return VENUE_LIST.map(venue => {
    const row = counters.get(venue.code);
    const summary = summarize(row);
    // The stored snapshot keeps its aggregate under `profile`; period/as_of stay
    // on the snapshot row itself. Never mix the two levels.
    const snapshot = profiles.get(venue.code) || null;
    const profile = snapshot?.profile || snapshot;
    const days = row.first_date && row.last_date
      ? Math.round((Date.parse(row.last_date) - Date.parse(row.first_date)) / 86400000) + 1 : 0;
    const base = {
      venue_code: venue.code,
      venue_name: venue.name,
      revision: VENUE_LAB_REVISION,
      built_at: builtAt,
      data_status: row.races > 0 ? 'READY' : 'NO_SAMPLE',
      samples: {races: row.races, first_date: row.first_date, last_date: row.last_date, days},
      course: summary.course,
      frame: summary.frame,
      methods: summary.methods,
      payouts: summary.payouts,
      outside: summary.outside,
      weather: {
        status: snapshot ? 'READY' : 'NO_SOURCE',
        sample_size: Number(snapshot?.sample_size) || 0,
        weather_sample_size: Number(snapshot?.weather_sample_size) || 0,
        period_from: snapshot?.period_start || null,
        period_to: snapshot?.period_end || null,
        as_of: snapshot?.as_of || null,
        baseline: profile?.baseline
          ? {sample_size: Number(profile.baseline.sample_size) || 0, head1_rate: share(profile.baseline.course_counts?.['1'] || 0, Number(profile.baseline.sample_size) || 0)}
          : null,
        missing: profile?.diagnostics ? {
          missing_weather: Number(profile.diagnostics.missing_weather_count) || 0,
          missing_course: Number(profile.diagnostics.missing_course_count) || 0,
          excluded: Object.values(profile.exclusions || {}).reduce((sum, value) => sum + (Number(value) || 0), 0),
        } : null,
        groups: weatherGroups(profile),
      },
      temperature: {
        water: temperatureRows(row, 'water'),
        air: temperatureRows(row, 'air'),
        water_samples: row.temp.water_n,
        air_samples: row.temp.air_n,
        missing: row.temp.missing,
        source: 'V7WeatherObservation（同一レースの実測値）',
      },
      overall,
      racers: {available: false, note: '当地成績の蓄積は0件（RacerVenueDatabase未蓄積）'},
    };
    return {...base, findings: findingsFor(base, overall)};
  });
}