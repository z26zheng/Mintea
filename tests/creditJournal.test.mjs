import assert from 'node:assert/strict';
import test from 'node:test';
import {
  creditBureaus, creditHistories, creditJournalExport, creditReportSite, creditResources, creditReviewDateIssue, creditScoreAgeDays, scoreIssue,
  scorePlot, validCreditJournal,
} from '../packages/core/src/domain/creditJournal.ts';

const entry = (day, score, change = {}) => ({ id: 'private-'+day, revision: 1, bureau: 'Experian',
  model: 'FICO_SCORE_8', score, asOf: day, ...change });
const journal = {
  userId: 'reader', today: '2026-12-22', reviewed: { Experian: '2026-12-01' }, reviewRevisions: { Experian: 1, Equifax: 3 },
  entries: [entry('2025-12-01',700), entry('2026-03-01',720), entry('2026-07-01',730)],
};

test('Comparisons use the previous dated entry with the same bureau and model', () => {
  const rows = [entry('2026-06-01',800,{bureau:'TransUnion'}), journal.entries[1], journal.entries[0],
    entry('2026-12-16',660,{model:'VANTAGE_SCORE_3_0'}), journal.entries[2]];
  const frozen = structuredClone(rows);
  const [mostRecent, comparable, independent] = creditHistories(rows);
  assert.equal(mostRecent.latest.score,660);
  assert.equal(mostRecent.delta,null);
  assert.equal(comparable.delta,10);
  assert.equal(comparable.prior.score,720);
  assert.deepEqual(comparable.rows.map(row=>row.score),[730,720,700]);
  assert.equal(independent.delta,null);
  assert.deepEqual(creditHistories([]),[]);
  assert.deepEqual(rows,frozen);
});
test('Scores and dates stay in range, including leap years, local midnight and one-point changes',()=>{
  for(const date of ['2024-02-29','2000-01-01',journal.today]){
    assert.equal(creditReviewDateIssue(date, journal.today), null);
    for (const score of [300,701,850]) assert.equal(scoreIssue(entry(date,score),journal.today),null);
  }
  for(const date of ['2026-02-29','2026-12-23','1999-12-31','2026-12-22T00:00Z','2026-1-1']){
    assert.ok(scoreIssue(entry(date,650),journal.today));
    assert.ok(creditReviewDateIssue(date, journal.today));
  }
  for (const score of [null,299,850.1,851,NaN,'750']) assert.ok(scoreIssue(entry(journal.today,score),journal.today));
  assert.ok(scoreIssue(entry(journal.today,750,{model:'Unknown'}),journal.today));
  assert.ok(scoreIssue(entry(journal.today,750,{bureau:'Unknown'}),journal.today));
  const [group] = creditHistories([entry('2026-12-01',700),entry('2026-12-22',699)]);
  assert.equal(group.delta,-1);
});
test('Chart points use actual elapsed time and the full 300 to 850 domain',()=>{
  const rows=[entry('2026-02-01',300),entry('2026-02-03',575),entry('2026-02-11',850)];
  assert.deepEqual(scorePlot(rows),[{x:0,y:1},{x:0.2,y:0.5},{x:1,y:0}]);
  assert.deepEqual(scorePlot([...rows,entry('2026-02-12',775,{bureau:'Equifax'})]),[]);
  assert.deepEqual(scorePlot([...rows,entry('2026-02-12',775,{model:'FICO_SCORE_9'})]),[]);
  assert.deepEqual(scorePlot([]),[]);
});
test('Age counts calendar days and omits dates beyond the journal’s current reporting day', () => {
  assert.equal(creditScoreAgeDays('2024-02-28', '2024-03-01'), 2);
  assert.equal(creditScoreAgeDays('2026-12-24', '2026-12-24'), 0);
  assert.equal(creditScoreAgeDays('2026-12-24', '2026-12-23'), null);
  assert.equal(creditScoreAgeDays('2026-02-29', '2026-12-24'), null);
  assert.equal(creditScoreAgeDays('2026-12-24', '2026-12-25T00:00Z'), null);
});
test('Mismatched readers, malformed sources and duplicate entries never render',()=>{
  assert.equal(validCreditJournal(journal,'reader'),true);
  assert.equal(validCreditJournal(journal,'other'),false);
  for (const patch of [{today:null},{reviewed:{Other:journal.today}},{reviewed:{Experian:'2026-02-29'}},
    {reviewRevisions: undefined}, {reviewRevisions: { Experian: 0 }}, {reviewRevisions: { Other: 1 }},
    {reviewRevisions: { Equifax: 3 }}, {entries:[...journal.entries,journal.entries[0]]},{entries:[...journal.entries,{...journal.entries[0],id:'other'}]},
    {entries:[{...journal.entries[0],revision:0}]},{entries:[{...journal.entries[0],model:'constructor'}]}]){
    assert.equal(validCreditJournal({...journal,...patch},'reader'),false);
  }
});
test('A personal export includes only manual entries and review dates',()=>{
  const result=JSON.parse(creditJournalExport({...journal,raw:'should never leave',provider:'test'}));
  assert.deepEqual(Object.keys(result),['format','reviewed','manualScores']);
  assert.deepEqual(result.reviewed,journal.reviewed);
  assert.deepEqual(result.manualScores[0],{bureau:'Experian',model:'FICO Score 8',score:700,asOf:'2025-12-01'});
  assert.doesNotMatch(JSON.stringify(result),/reader|private-|revision|provider|should never/);
});
test('Official links are static HTTPS educational pages with no user identifiers',()=>{
  assert.equal(creditReportSite,'https://www.annualcreditreport.com/');
  assert.deepEqual(Object.keys(creditResources),[...creditBureaus]);
  for(const [bureau,resources] of Object.entries(creditResources)){
    assert.deepEqual(Object.keys(resources),['freeze','dispute','fraud']);
    for(const href of Object.values(resources)){
      const url=new URL(href);
      assert.equal(url.origin,'https://www.'+bureau.toLowerCase()+'.com');
      assert.equal(url.search+url.hash+url.username+url.password,'');
    }
  }
});
