// The schema probe does not read sender, consent, delivery or address data.
const relations = [
  ['optional_sender_review', 'PRIMARY KEY (singleton)', [
    ['singleton', 'boolean'], ['review_id', 'uuid'], ['sender_identity', 'uuid'], ['sender', 'text'],
    ['reply_to', 'text'], ['legal_name', 'text'], ['postal_address', 'text'], ['app_origin', 'text'],
    ['project_origin', 'text'], ['evidence_reference', 'text'], ['reviewed_at', 'timestamptz'], ['approved_until', 'timestamptz'],
  ]],
  ['optional_consent', 'PRIMARY KEY (consent_id)', [
    ['recipient_id', 'uuid'], ['topic', 'text'], ['consent_id', 'uuid'], ['sender_identity', 'uuid'],
    ['disclosure', 'text'], ['granted_at', 'timestamptz'], ['address_binding', 'bytea'], ['ended_at', 'timestamptz', false],
  ]],
];

// PostgreSQL 17 can flatten a BETWEEN into the surrounding AND when it
// re-parses a dumped CHECK. Compare both complete definitions, without
// normalizing parentheses, operators or expressions from the live catalog.
function senderLengthCheck(column, value, min, max, rule) {
  const range = `(length(${value}) >= ${min}) AND (length(${value}) <= ${max})`;
  const definitions = [`(${range})`, range].map(bounds => `CHECK ((${bounds} AND (${column} ${rule})))`);
  return ['optional_sender_review', `${column}_check`, ...definitions];
}

const checks = [
  ['optional_sender_review', 'singleton_check', 'CHECK (singleton)'],
  senderLengthCheck('sender', 'sender', 5, 254, "!~ '[[:cntrl:]]'::text"),
  senderLengthCheck('reply_to', 'reply_to', 5, 254, "~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'::text"),
  senderLengthCheck('legal_name', 'btrim(legal_name)', 2, 180, "!~ '[[:cntrl:]]'::text"),
  senderLengthCheck('postal_address', 'btrim(postal_address)', 8, 400, "!~ '[[:cntrl:]]'::text"),
  ['optional_sender_review', 'app_origin_check', "CHECK ((app_origin ~ '^https://[a-z0-9.-]+$'::text))"],
  ['optional_sender_review', 'project_origin_check', "CHECK ((project_origin ~ '^https://[a-z0-9.-]+$'::text))"],
  senderLengthCheck('evidence_reference', 'btrim(evidence_reference)', 8, 180, "!~ '[[:cntrl:]]'::text"),
  ['optional_sender_review', 'reviewed_at_check', 'CHECK (isfinite(reviewed_at))'],
  ['optional_sender_review', 'check',
    "CHECK ((isfinite(approved_until) AND (approved_until > reviewed_at) AND (approved_until <= (reviewed_at + '744:00:00'::interval))))"],
  ['optional_consent', 'topic_check',
    "CHECK ((topic = ANY (ARRAY['budget'::text, 'connection-health'::text, 'family-membership'::text, 'weekly-review'::text])))"],
  ['optional_consent', 'disclosure_check', "CHECK ((disclosure = 'optional-alerts-v1'::text))"],
  ['optional_consent', 'granted_at_check', 'CHECK (isfinite(granted_at))'],
  ['optional_consent', 'address_binding_check', 'CHECK ((octet_length(address_binding) = 32))'],
  ['optional_consent', 'check', 'CHECK ((isfinite(ended_at) AND (ended_at >= granted_at)))'],
];

const catalogTables = relations.map(([table, primaryKey, columns]) =>
  `('mintea_mail.${table}','${primaryKey}',${columns.length})`).join(',\n        ');
const catalogColumns = relations.flatMap(([table, , columns]) => columns.map(([name, type, required = true]) =>
  `('mintea_mail.${table}','${name}','${type}',${required})`)).join(',\n        ');
const catalogChecks = checks.map(([table, name, ...definitions]) => {
  const allowed = definitions.map(definition => `$optional_check$${definition}$optional_check$`).join(',');
  return `('mintea_mail.${table}','${table}_${name}',array[${allowed}])`;
}).join(',\n        ');

export const optionalEmailSchemaSql = `
    not exists (select 1 from (values
        ${catalogTables}
      ) expected(relation,primary_key,columns) where not exists (
      select 1 from pg_catalog.pg_class t join pg_catalog.pg_namespace n on n.oid = t.relnamespace
      where t.oid = to_regclass(expected.relation) and t.relkind = 'r' and t.relpersistence = 'p'
        and t.relrowsecurity and not t.relforcerowsecurity and t.relowner = n.nspowner
        and (select count(*) from pg_catalog.pg_attribute a
          where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped) = expected.columns
        and not exists (select 1 from pg_catalog.pg_policy where polrelid = t.oid)
        and not exists (select 1 from pg_catalog.aclexplode(coalesce(t.relacl,pg_catalog.acldefault('r',t.relowner))) acl
          where acl.grantee <> t.relowner)
        and not exists (select 1 from pg_catalog.pg_attribute a, lateral pg_catalog.aclexplode(a.attacl) acl
          where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped and acl.grantee <> t.relowner)
        and not exists (select 1 from pg_catalog.pg_trigger tr where tr.tgrelid = t.oid and not tr.tgisinternal
          and (t.oid <> to_regclass('mintea_mail.optional_sender_review') or tr.tgname <> 'optional_sender_review_identity'))
        and exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = t.oid and c.contype = 'p'
          and c.convalidated and not c.condeferrable and pg_get_constraintdef(c.oid) = expected.primary_key)
    ))
    and not exists (select 1 from (values
        ${catalogColumns}
      ) expected(relation,name,type,required) where not exists (
      select 1 from pg_catalog.pg_attribute a join pg_catalog.pg_type ty on ty.oid = a.atttypid
      where a.attrelid = to_regclass(expected.relation) and a.attname = expected.name
        and a.atttypid = to_regtype(expected.type) and a.atttypmod = -1 and a.attcollation = ty.typcollation
        and a.attnum > 0 and not a.attisdropped and a.attnotnull = expected.required
        and not a.atthasdef and a.attgenerated = '' and a.attidentity = ''
    ))
    and not exists (select 1 from (values
        ${catalogChecks}
      ) expected(relation,name,definitions) where not exists (
      select 1 from pg_catalog.pg_constraint c where c.conrelid = to_regclass(expected.relation)
        and c.conname = expected.name and c.contype = 'c' and c.convalidated and not c.condeferrable
        and pg_get_constraintdef(c.oid) = any (expected.definitions)
    ))
    and not exists (select 1 from (values
        ('mintea_mail.optional_consent'), ('mintea_mail.handoffs')
      ) expected(relation) where not exists (
      select 1 from pg_catalog.pg_class t join pg_catalog.pg_constraint c on c.conrelid = t.oid
      join pg_catalog.pg_attribute source on source.attrelid = t.oid and source.attname = 'recipient_id'
      join pg_catalog.pg_attribute target on target.attrelid = c.confrelid and target.attname = 'id'
      where t.oid = to_regclass(expected.relation) and t.relpersistence = 'p' and not t.relforcerowsecurity
        and c.confrelid = to_regclass('auth.users') and c.contype = 'f' and c.convalidated and not c.condeferrable
        and c.confdeltype = 'c' and c.confupdtype = 'a' and c.confmatchtype = 's'
        and c.conkey = array[source.attnum] and c.confkey = array[target.attnum]
        and exists (select from pg_catalog.pg_trigger g where g.tgconstraint = c.oid
          and g.tgrelid = c.confrelid and g.tgisinternal and g.tgtype = 9 and g.tgenabled in ('O','A'))
        and not exists (select from pg_catalog.pg_trigger g where g.tgconstraint = c.oid and g.tgenabled not in ('O','A'))
    ))
    and not exists (select 1 from (values
        ('optional_consent_recipient',2,'recipient_id','topic','(ended_at IS NULL)'),
        ('optional_consent_expiry',1,'ended_at','','(ended_at IS NOT NULL)')
      ) expected(name,keys,first_key,second_key,predicate) where not exists (
      select 1 from pg_catalog.pg_index i
      join pg_catalog.pg_class idx on idx.oid = i.indexrelid
      join pg_catalog.pg_am am on am.oid = idx.relam
      where i.indrelid = to_regclass('mintea_mail.optional_consent')
        and idx.relname = expected.name and am.amname = 'btree'
        and i.indisvalid and i.indisready and i.indislive and not i.indisunique and not i.indisexclusion
        and i.indnkeyatts = expected.keys and i.indnatts = expected.keys and i.indexprs is null
        and pg_get_indexdef(i.indexrelid,1,false) = expected.first_key
        and pg_get_indexdef(i.indexrelid,2,false) = expected.second_key
        and pg_get_expr(i.indpred,i.indrelid) = expected.predicate
    ))
    and not exists (select 1 from (values
        ('mintea_mail.optional_sender_review','optional_sender_review_identity',19,'mintea_mail.optional_sender_review_identity()',null),
        ('public.notification_preferences','optional_consent_end',17,'mintea_mail.end_optional_consent()','email_enabled'),
        ('auth.users','optional_consent_address_change',17,'mintea_mail.end_optional_consent()','email')
      ) expected(relation,name,event,fn,column_name) where not exists (
      select 1 from pg_catalog.pg_trigger tr where tr.tgrelid = to_regclass(expected.relation)
        and tr.tgname = expected.name and tr.tgfoid = to_regprocedure(expected.fn)
        and tr.tgtype = expected.event and tr.tgenabled in ('O','A') and not tr.tgisinternal
        and tr.tgconstraint = 0 and tr.tgnargs = 0 and tr.tgqual is null
        and tr.tgoldtable is null and tr.tgnewtable is null
        and (case when expected.column_name is null then tr.tgattr::text = '' else tr.tgattr::text = (
          select col.attnum::text from pg_catalog.pg_attribute col where col.attrelid = tr.tgrelid
            and col.attname = expected.column_name and col.attnum > 0 and not col.attisdropped
        ) end)
    ))`;

// Run only after the 090000 schema probe and only where the release must
// remain closed. Project a boolean, never sender or proof material.
export const optionalEmailHeldSql = `not exists (
  select 1 from mintea_mail.optional_sender_review review
  -- A future-dated approval could open after deployment without another review.
  where review.approved_until > statement_timestamp()
)`;

export const recipientRelease = '20261229000500';
export const recipientMigration = recipientRelease + '_recheck_optional_email_recipient.sql';
export const recipientApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${recipientRelease}')`;
export const recipientSchemaSql = `not exists (select from (values
    ('provider_sent_at','mail_sent_time'), ('withdrawal_extended_at','mail_withdrawal_extension')
  ) expected(name,rule) where not exists (
    select from pg_catalog.pg_attribute a join pg_catalog.pg_constraint c on c.conrelid = a.attrelid
      where a.attrelid = to_regclass('mintea_mail.handoffs') and a.attname = expected.name
        and a.attnum > 0 and not a.attisdropped and a.atttypid = 'timestamptz'::regtype and a.atttypmod = -1
        and not a.attnotnull and not a.atthasdef and a.attgenerated = '' and a.attidentity = ''
        and c.contype = 'c' and c.convalidated and c.conname = expected.rule
        and pg_get_constraintdef(c.oid) = format(
          'CHECK (((%I IS NULL) OR ((token_digest IS NOT NULL) AND (provider_id IS NOT NULL) AND isfinite(%I))))',
          expected.name, expected.name)
  ))`;
