import { fictionalEnrollment } from '../../scripts/local-ledger-enrollment.mjs';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const dir = new URL('../../supabase/migrations/', import.meta.url);
const id = (n) => '03db0000-0000-4000-8000-' + String(n).padStart(12, '0');
const [owner, member, outsider, home, otherHome, cash, card, linked, property] =
  Array.from({ length: 9 }, (_, index) => id(index + 1));
const rows = async (db, sql, params) => (await db.query(sql, params)).rows;

async function scenario(run, { deferFrom, launchHold = false, storage = false } = {}) {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create role service_role bypassrls; create schema auth; grant usage on schema auth to anon, authenticated; "
      + "create table auth.mfa_factors (user_id uuid not null, status text not null); "
      + "create table auth.sessions (id uuid primary key, user_id uuid not null, aal text); "
      + "create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}', "
      + "email_confirmed_at timestamptz default now(), deleted_at timestamptz, banned_until timestamptz); "
      + "create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;");
    if (storage) await db.exec(`
      create schema storage;
      create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects (bucket_id text, name text, primary key(bucket_id, name));
      alter table storage.buckets enable row level security;
      alter table storage.objects enable row level security;
    `);
    const paths = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort();
    async function install(path) {
      let sql = await readFile(new URL(path, dir), 'utf8');
      if (path === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
    }
    // Seed pre-existing families before the launch migration. A launch-hold
    // test receives the complete, unchanged contract after this history.
    const initial = paths.filter((path) => !deferFrom || path < deferFrom);
    const familyHold = '20261228085600';
    for (const path of initial.filter(path => path < familyHold)) await install(path);
    await db.exec('alter table auth.users disable trigger on_auth_user_created');
    await db.query("insert into auth.users (id, email) values ($1, 'owner@example.test'), ($2, 'member@example.test'), ($3, 'outside@example.test')", [owner, member, outsider]);
    await db.query("insert into households (id,name,timezone) values ($1, 'Family', 'Etc/GMT+12'), ($2, 'Outside', 'UTC')", [home, otherHome]);
    await db.query("insert into profiles (id,household_id) values ($1,$4),($2,$4),($3,$5)", [owner, member, outsider, home, otherHome]);
    await db.query("insert into household_members (user_id,household_id,role) values ($1,$4,'owner'),($2,$4,'member'),($3,$5,'owner')", [owner, member, outsider, home, otherHome]);
    await db.query(
      "insert into accounts (id,household_id,owner_user_id,name,type,is_manual,visibility,is_asset,current_balance_cents,currency) values "
      + "($1,$5,$6,'Cash','depository',true,'family',true,90000,'CAD'),"
      + "($2,$5,$6,'Card','credit',true,'private',false,-28345,'CAD'),"
      + "($3,$5,$6,'Linked','depository',false,'family',true,0,'CAD'),"
      + "($4,$5,$6,'Home','real_estate',true,'family',true,0,'CAD')",
      [cash, card, linked, property, home, owner],
    );
    await db.query(
      "insert into account_balances (household_id,account_id,date,balance_cents) values "
      + "($1,$2,'2020-02-29',500),($1,$3,'2020-02-29',-26000)", [home, cash, card],
    );
    for (const path of initial.filter(path => path >= familyHold)) await install(path);
    if (!launchHold && !deferFrom) await db.exec(fictionalEnrollment);
    await run(db, async (afterInstall) => {
      if (deferFrom) for (const path of paths.filter((path) => path >= deferFrom)) {
        await install(path);
        await afterInstall?.(path);
      }
      if (!launchHold && deferFrom) await db.exec(fictionalEnrollment);
    });
  } finally {
    await db.close();
  }
}

async function asUser(db, user, operation) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
  await db.exec('set role authenticated');
  try { return await operation(); } finally { await db.exec('reset role'); }
}

export { scenario, asUser, rows, owner, member, outsider, home, otherHome, cash, card, linked, property };
