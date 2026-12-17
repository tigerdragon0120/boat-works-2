// 一時デバッグ: ダッシュボードハンドラの503理由を1ケースで出力する。
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import * as repository from '../base44/shared/v8Repository.js';
import {utcMs} from '../base44/shared/v7FeatureObservation.js';
import {SETTLEMENT_REVISION} from '../base44/shared/v8Settlement.js';
import {selectDisplayOddsSnapshot} from '../base44/shared/v8DisplayOdds.js';
import {buildV9HistoricalRows} from '../base44/shared/v9HistoricalResearch.js';
import {readForecastReferences, readForecastBody} from '../base44/shared/v8ForecastReadStore.js';
import {buildActualCourseMethodStats} from '../base44/shared/v8ActualCourseMethod.js';

const handlerSource = readFileSync(new URL('../base44/functions/v8ReadDashboard/entry.ts', import.meta.url), 'utf8').replace(/^import .*;\r?\n/gm, '');
const executable = stripTypeScriptTypes(handlerSource).replace('export default async function', 'return async function');
const names = ['jstDate', 'dateValid', 'readV8Rows', 'canonicalForecasts', 'canonicalReplayForecasts', 'latestForecasts', 'firstBuyForecasts', 'currentDecision', 'groupBy', 'publicRow', 'buildRaceProgress', 'isCompleteFinalForecast'];
const factory = new Function('createClientFromRequest', ...names, 'utcMs', 'SETTLEMENT_REVISION', 'selectDisplayOddsSnapshot', 'buildV9HistoricalRows', 'readForecastReferences', 'readForecastBody', 'buildActualCourseMethodStats', executable);

const race = {id: 'race-001', race_key: '2026-11-23_01_08', race_date: '2026-11-23', venue_code: '01', venue_name: '桐生', race_number: 8, deadline: '2026-11-23T06:00:00Z', status: 'scheduled'};
const rowsByEntity = {Race: [race], V8RaceForecast: [], V8ForecastReadModel: [], V8ExternalPrediction: [], V8ForecastVerification: [], V8TheoryTrial: [], RaceResult: [], OddsSnapshot: []};
const sr = {};
for (const [name, rows] of Object.entries(rowsByEntity)) {
  sr[name] = {
    get: async id => rows.find(row => row.id === id) || null,
    count: async () => rows.length,
    async filter(query, options) {
      const offset = options.cursor ? Number(options.cursor.slice('cursor-'.length)) : 0;
      const page = rows.slice(offset, offset + options.limit), more = offset + options.limit < rows.length;
      return {items: structuredClone(page), has_more: more, next_cursor: more ? 'cursor-' + (offset + options.limit) : null};
    },
  };
}
const client = {auth: {me: async () => null}, entities: sr, asServiceRole: {entities: sr}};
const handler = factory(() => client, ...names.map(name => repository[name]), utcMs, SETTLEMENT_REVISION, selectDisplayOddsSnapshot, buildV9HistoricalRows, readForecastReferences, readForecastBody, buildActualCourseMethodStats);
const response = await handler(new Request('https://test.invalid/dashboard', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({mode: 'race', race_id: race.id})}));
console.log(response.status, JSON.stringify(await response.json(), null, 1));