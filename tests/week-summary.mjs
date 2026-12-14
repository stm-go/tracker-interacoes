import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeWeek, closedWeekTitle } from '../src/week-summary.js';

const empty = () => ['SEG','TER','QUA','QUI','SEX'].map(day=>({day,done:false,confirmed:false}));
test('M03 current week counts confirmed interactions and responses independently',()=>{
    const logs=empty(); logs[0].done=logs[0].confirmed=true; logs[1].done=true;
    const actual=summarizeWeek(logs);
    assert.equal(actual.interactions,2); assert.equal(actual.responses,1);
    assert.deepEqual(actual.days.map(d=>d.label),['Resposta recebida','Interação realizada','Sem interação','Sem interação','Sem interação']);
    assert.deepEqual(actual.days.map(d=>d.index),[0,1,2,3,4]);
});
test('M03 a complete zero week has five known unmarked days',()=>{
    const actual=summarizeWeek(empty()); assert.equal(actual.interactions,0); assert.equal(actual.responses,0);
    assert.equal(actual.days.length,5); assert.ok(actual.days.every(d=>d.label==='Sem interação'));
});
for (const [name,change] of [
    ['response without interaction', logs=>{logs[0].confirmed=true;}],
    ['missing day',logs=>{logs.pop();}],
    ['duplicate day',logs=>{logs[1].day='SEG';}],
    ['extra day',logs=>{logs.push({day:'SAB',done:false,confirmed:false});}],
    ['nonboolean flag',logs=>{logs[1].done='false';}],
    ['null entry',logs=>{logs[2]=null;}],
]) test(`M03 ${name} never produces confirmed zero totals`,()=>{
    const logs=empty(); change(logs); const actual=summarizeWeek(logs);
    assert.equal(actual.interactions,null); assert.equal(actual.responses,null); assert.equal(actual.days.length,5);
});
test('M03 missing or ambiguous days are not clickable',()=>{
    const logs=empty(); logs[1].day='SEG'; const actual=summarizeWeek(logs);
    assert.equal(actual.days[0].index,null); assert.equal(actual.days[1].index,null);
    assert.equal(actual.days[0].label,'Não informado'); assert.equal(actual.days[1].label,'Não informado');
});
test('M03 out-of-order known days keep their real index',()=>{
    const logs=empty().reverse(); logs[4].done=true; const actual=summarizeWeek(logs);
    assert.equal(actual.interactions,1); assert.equal(actual.days[0].index,4); assert.equal(actual.days[0].label,'Interação realizada');
});
for(const [start,now,want] of [
    ['2026-12-07','2026-12-14T12:00:00Z','Semana anterior'],
    ['2026-11-30','2026-12-14T12:00:00Z','Última semana encerrada'],
    ['2026-12-14','2026-12-14T12:00:00Z','Última semana encerrada'],
    ['2026-11-30','2026-12-14T01:30:00Z','Semana anterior'],
    ['2026-12-07','2026-12-14T01:30:00Z','Última semana encerrada'],
    ['2026-12-28','2027-01-04T12:00:00Z','Semana anterior'],
]) test(`M03 ${start} relative to ${now}`,()=>assert.equal(closedWeekTitle(start,new Date(now)),want));
