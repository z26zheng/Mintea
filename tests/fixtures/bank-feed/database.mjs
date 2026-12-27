export const fixtureFeedSql = {
  open: 'select public.read_bank_feed_pilot($1,$2,$3,$4,$5) as value',
  stage: 'select public.stage_bank_feed_pilot($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as value',
  stageFinBank: 'select public.stage_finbank_review_pilot($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as value',
  confirm: 'select public.confirm_bank_feed_pilot($1,$2,$3,$4,$5,$6) as value',
  check: 'select public.check_bank_feed_pilot_receipt($1,$2,$3,$4,$5,$6) as value',
  revoke: 'select public.revoke_bank_feed_pilot($1,$2,$3,$4,$5) as value',
};

export async function asFixtureService(db, run) {
  await db.exec('set role service_role');
  try { return await run(); } finally { await db.exec('reset role'); }
}

export async function fixtureFeedValue(db, sql, parameters) {
  return (await db.query(sql, parameters)).rows[0].value;
}

export function fixtureFeedStore(db, scope) {
  const run = (sql, values = []) => asFixtureService(db, () => fixtureFeedValue(db, sql, [...scope, ...values]));
  return {
    open: () => run(fixtureFeedSql.open),
    stage: ({ source, nextCheckpoint, complete, startDate, throughDate, postings }) =>
      run(fixtureFeedSql.stage, [JSON.stringify(source), nextCheckpoint, complete, startDate, throughDate, JSON.stringify(postings)]),
    stageFinBank: (source, { source: finbankSource, transactionStart, transactionThrough, postings }, selected) =>
      run(fixtureFeedSql.stageFinBank, [JSON.stringify(source), JSON.stringify(finbankSource), transactionStart, transactionThrough,
        JSON.stringify(postings), selected]),
    confirm: (reviewId) => run(fixtureFeedSql.confirm, [reviewId]),
    check: (reviewId) => run(fixtureFeedSql.check, [reviewId]),
    revoke: () => run(fixtureFeedSql.revoke),
  };
}
