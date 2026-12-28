\set ON_ERROR_STOP on

-- Pass scope and cutoff as quoted psql variables. A review digest is required
-- for a write. With no digest this script always opens a read-only transaction.
\if :{?review_digest}
begin;
set local statement_timeout = '10s';
select * from mintea_family_invite_retention.prune(:'household_id', :'cutoff', :'batch_limit', :'review_digest');
commit;
\else
begin read only;
set local statement_timeout = '10s';
select * from mintea_family_invite_retention.prune(:'household_id', :'cutoff', :'batch_limit');
rollback;
\endif
