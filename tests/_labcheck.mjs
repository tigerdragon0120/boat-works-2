// 一時確認用: 実データ(2026-12-16 08場03R)の研究室実測で、何艇・何項目が表示できるかを数える。
import {buildLabCourseMethodStats} from '../base44/shared/v8ActualCourseMethod.js';
import {methodRow} from '../src/lib/raceMethodStats.js';

const boats = [{n: 1, reg: '4301', c: 1}, {n: 2, reg: '4505', c: 2}, {n: 3, reg: '3888', c: 3},
  {n: 4, reg: '5026', c: 4}, {n: 5, reg: '4615', c: 5}, {n: 6, reg: '4016', c: 6}];
const raw = [
  {reg: '4615', from: '2026-03-09', course: {'1': {runs: 3, wins: 1}, '2': {runs: 2}, '3': {runs: 2}, '4': {runs: 2}, '5': {runs: 1}, '6': {runs: 1}}},
  {reg: '3888', from: '2026-03-06', course: {'1': {runs: 5, wins: 5}, '2': {runs: 3}, '3': {runs: 3}, '4': {runs: 3}, '5': {runs: 4}, '6': {runs: 5}}},
  {reg: '5026', from: '2026-03-08', course: {'1': {runs: 3, wins: 3}, '2': {runs: 2}, '3': {runs: 2, wins: 1}, '4': {runs: 3}, '5': {runs: 2}, '6': {runs: 1}}},
  {reg: '4301', from: '2026-03-07', course: {'1': {runs: 2, wins: 2}, '2': {runs: 4, wins: 1}, '3': {runs: 4}, '4': {runs: 3}, '5': {runs: 1}}},
  {reg: '4505', from: '2026-09-05', course: {'1': {runs: 3, wins: 2}, '3': {runs: 3}, '5': {runs: 2}, '6': {runs: 1}}},
  {reg: '4016', from: '2026-03-08', course: {'1': {runs: 3}, '2': {runs: 3}, '3': {runs: 5, wins: 1}, '4': {runs: 4, wins: 1}, '5': {runs: 2}, '6': {runs: 4}}},
];
const stats = raw.map(row => ({registration_number: row.reg, period_from: row.from, period_to: '2026-12-14',
  built_at: '2026-12-15T03:44:08.776Z', counters: {course: row.course}}));
const forecast = {id: 'f1', race_key: '2026-12-16_08_03', race_date: '2026-12-16', stage: 'FINAL',
  generated_at: '2026-12-16T02:05:21.604Z',
  racer_evidence: {boats: boats.map(b => ({boat_number: b.n, registration_number: b.reg, selected_course: b.c, selected_course_basis: 'EXHIBITION_CONFIRMED'}))}};

const lab = buildLabCourseMethodStats({forecast, stats});
const rows = lab.boats.map(b => {
  const m = methodRow(b);
  return {boat: b.boat_number, reg: b.registration_number, status: b.status, first: m.first, runs: b.sample,
    escape: m.escape ? m.escape.reason : '対象外', methods: m.columns.map(c => c.reason).join('/')};
});
console.log(JSON.stringify({shown: rows.filter(r => r.first != null).length, rows}, null, 1));