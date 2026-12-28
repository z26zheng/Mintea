#!/usr/bin/env python3
"""
Disposable end-to-end test household.

Browser testing needs to create, edit and delete records. Doing that against
the real household is not acceptable, and a hand-built fixture household never
resembles production closely enough to catch the bugs that matter — an empty
filter menu, a query that only breaks past a few hundred rows, a split whose
parent is on another page.

So: copy the real household into a throwaway user, test against the copy, and
delete it afterwards.

    python3 scripts/e2e_household.py clone      # create + copy
    python3 scripts/e2e_household.py login      # write to E2E_LOGIN_LINK_FILE
    python3 scripts/e2e_household.py status     # what exists right now
    python3 scripts/e2e_household.py teardown   # remove it

The CLI supplies administrative access. The passwordless fixture can use a
private one-time admin link in a compatible harness. The current Mintea web
client requires a browser-initiated PKCE attempt. Use e2e_sandbox.py for it.

Deliberately NOT copied: plaid_item_secrets. It holds Plaid access tokens under
RLS with no policies, so copying it would let the test household drive real
syncs against live Items. The copied plaid_items therefore have no secret, and
any sync attempt fails cleanly instead of reaching Plaid.
"""
from __future__ import annotations

from contextlib import suppress
import http.client
import json
import os
import pathlib
import stat
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid

TEST_EMAIL = 'mintea-e2e@example.com'

# Prefixed rather than copied: these two are unique across the whole table
# rather than per household, so a verbatim copy collides.
PREFIX = 'e2e_'

# Parents before children.
CLONE_ORDER = [
    'category_groups', 'categories', 'merchants', 'plaid_items',
    'accounts', 'account_balances', 'transactions', 'property_details',
]

# Tables whose ids other rows point at, so they need a stable old -> new map.
MAPPED = ['category_groups', 'categories', 'merchants', 'plaid_items',
          'accounts', 'transactions']

FOREIGN_KEYS: dict[str, dict[str, str]] = {
    'categories': {'group_id': 'category_groups'},
    'merchants': {'default_category_id': 'categories'},
    'accounts': {'plaid_item_id': 'plaid_items',
                 'merged_into_account_id': 'accounts'},
    'account_balances': {'account_id': 'accounts'},
    'transactions': {'account_id': 'accounts', 'category_id': 'categories',
                     'merchant_id': 'merchants', 'parent_id': 'transactions',
                     'transfer_pair_id': 'transactions'},
    'property_details': {'account_id': 'accounts'},
}

# Child-first, for teardown.
TEARDOWN_ORDER = [
    'transaction_tags', 'tags', 'transaction_rules', 'property_details',
    'transactions', 'account_balances', 'accounts', 'plaid_items',
    'merchants', 'categories', 'category_groups',
]


def project_ref() -> str:
    linked = pathlib.Path(__file__).resolve().parents[1] / 'supabase/.temp/project-ref'
    try:
        ref = linked.read_text().strip()
    except FileNotFoundError:
        raise SystemExit('no linked project — run `supabase link` first') from None
    except (OSError, UnicodeError):
        raise SystemExit('invalid linked Supabase project reference') from None
    if len(ref) != 20 or not ref.isascii() or not ref.isalnum() or ref != ref.lower():
        sys.exit('invalid linked Supabase project reference')
    return ref


REF = project_ref()
HOST = f'https://{REF}.supabase.co'


def service_key() -> str:
    result = subprocess.run(
        ['npx', '--yes', 'supabase', 'projects', 'api-keys',
         '--project-ref', REF, '--output', 'json'],
        capture_output=True, text=True,
    )
    if result.returncode != 0:
        sys.exit('Could not read API keys. Check the Supabase CLI login.')
    try:
        return next(k['api_key'] for k in json.loads(result.stdout)
                    if k.get('name') == 'service_role')
    except (KeyError, TypeError, AttributeError, StopIteration, json.JSONDecodeError):
        sys.exit('Supabase CLI did not return a service-role key.')


class DirectOnly(urllib.request.HTTPRedirectHandler):
    """Never forward an administrative request to a redirect destination."""

    def http_error_302(self, req, fp, code, _msg, headers):
        raise urllib.error.HTTPError(req.full_url, code, 'Redirect rejected', headers, fp)

    http_error_301 = http_error_303 = http_error_307 = http_error_308 = http_error_302


def call(key, path, method='GET', body=None, extra_headers=None):
    headers = {'apikey': key, 'Authorization': f'Bearer {key}',
               'Accept': 'application/json', 'Content-Type': 'application/json'}
    headers.update(extra_headers or {})
    data = json.dumps(body).encode() if body is not None else None
    try:
        req = urllib.request.Request(HOST + path, data=data, headers=headers, method=method)
        with urllib.request.build_opener(DirectOnly()).open(req, timeout=30) as response:
            raw = response.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        with suppress(OSError):
            error.close()
        raise SystemExit(f'Fixture request failed with HTTP {error.code}.') from None
    except (http.client.HTTPException, OSError, ValueError):
        raise SystemExit('Fixture request failed. Check the project and connection.') from None


def select_all(key, table, params=''):
    """Pages past PostgREST's row cap."""
    rows, offset, page = [], 0, 1000
    while True:
        sep = '&' if params else ''
        chunk = call(key, f'/rest/v1/{table}?{params}{sep}limit={page}&offset={offset}')
        rows.extend(chunk)
        if len(chunk) < page:
            return rows
        offset += page


def find_test_user(key):
    listing = call(key, f'/auth/v1/admin/users?filter={TEST_EMAIL}')
    for user in listing.get('users', []):
        if user.get('email') == TEST_EMAIL:
            return user
    return None


def real_household(key) -> tuple[str, dict]:
    """The one household that is not the test clone."""
    test_user = find_test_user(key)
    test_hh = None
    if test_user:
        rows = call(key, f'/rest/v1/profiles?select=household_id&id=eq.{test_user["id"]}')
        test_hh = rows[0]['household_id'] if rows else None

    households = call(key, '/rest/v1/households?select=id,name,timezone')
    real = [h for h in households if h['id'] != test_hh]
    if len(real) != 1:
        sys.exit(f'expected exactly one real household, found {len(real)}')
    return real[0]['id'], real[0]


def cmd_status(key) -> None:
    user = find_test_user(key)
    src, _ = real_household(key)
    print(f'project        {REF}')
    print(f'real household {src}')
    if not user:
        print(f'test user      none ({TEST_EMAIL} does not exist)')
        return
    rows = call(key, f'/rest/v1/profiles?select=household_id&id=eq.{user["id"]}')
    dst = rows[0]['household_id'] if rows else None
    print(f'test user      {TEST_EMAIL} ({user["id"]})')
    print(f'test household {dst}')
    if dst:
        print()
        # Not every table is keyed on `id`: property_details hangs off the
        # account, and transaction_tags has a composite primary key.
        key_column = {'property_details': 'account_id',
                      'transaction_tags': 'tag_id'}
        for table in CLONE_ORDER + ['tags', 'transaction_tags']:
            column = key_column.get(table, 'id')
            n = len(select_all(key, table, f'select={column}&household_id=eq.{dst}'))
            print(f'  {table:20} {n:6}')


def cmd_clone(key) -> None:
    if find_test_user(key):
        sys.exit(f'{TEST_EMAIL} already exists — run teardown first')

    src, source = real_household(key)
    print(f'copying household {src}')

    data = {table: select_all(key, table, f'select=*&household_id=eq.{src}')
            for table in CLONE_ORDER}
    profile = call(key, f'/rest/v1/profiles?select=*&household_id=eq.{src}')[0]

    user = call(key, '/auth/v1/admin/users', 'POST', {
        'email': TEST_EMAIL,
        'email_confirm': True,
        # Keep the shared fixture passwordless. An admin link is a credential.
        'user_metadata': {'display_name': 'E2E (test)',
                          'timezone': source.get('timezone') or 'UTC'},
    })
    uid = user['id']

    profiles = call(key, f'/rest/v1/profiles?select=*&id=eq.{uid}')
    if not profiles:
        sys.exit('signup trigger did not create a profile')
    dst = profiles[0]['household_id']
    if dst == src:
        sys.exit('refusing to write into the source household')

    # The signup trigger seeds default categories; drop them so the copy is exact.
    call(key, f'/rest/v1/categories?household_id=eq.{dst}', 'DELETE')
    call(key, f'/rest/v1/category_groups?household_id=eq.{dst}', 'DELETE')

    # Pre-generate every new id so self-references (a split's parent, a merged
    # account) resolve without a second pass.
    idmap = {table: {row['id']: str(uuid.uuid4()) for row in data[table]}
             for table in MAPPED}

    for table in CLONE_ORDER:
        rows = []
        for row in data[table]:
            new = dict(row)
            if 'id' in new:
                new['id'] = (idmap[table][row['id']] if table in MAPPED
                             else str(uuid.uuid4()))
            new['household_id'] = dst
            for column, target in FOREIGN_KEYS.get(table, {}).items():
                old = row.get(column)
                new[column] = idmap[target].get(old) if old else None

            if table == 'plaid_items':
                new['plaid_item_id'] = PREFIX + new['plaid_item_id']
                new['transactions_cursor'] = None  # a real cursor means nothing here
            if table == 'transactions' and new.get('plaid_transaction_id'):
                new['plaid_transaction_id'] = PREFIX + new['plaid_transaction_id']

            assert new['household_id'] == dst, 'row escaped the test household'
            rows.append(new)

        for i in range(0, len(rows), 500):
            call(key, f'/rest/v1/{table}', 'POST', rows[i:i + 500],
                 {'Prefer': 'return=minimal'})
        print(f'  {table:20} {len(rows):6}')

    call(key, f'/rest/v1/profiles?id=eq.{uid}', 'PATCH',
         {'currency': profile.get('currency'), 'timezone': profile.get('timezone')},
         {'Prefer': 'return=minimal'})

    print(f'\ntest user {TEST_EMAIL} ({uid})')
    print(f'household {dst}')
    print('\nSee the shared fixture instructions before requesting access.')


def private_destination() -> pathlib.Path:
    path = pathlib.Path(os.environ.get('E2E_LOGIN_LINK_FILE', ''))
    message = ('Set E2E_LOGIN_LINK_FILE to an approved new file in a private '
               'directory outside Git. Use e2e_sandbox.py for browser tests.')
    if not path.is_absolute() or not path.name:
        sys.exit(message)
    try:
        parent = path.parent.resolve(strict=True)
        info = parent.stat()
        if (parent != path.parent or not stat.S_ISDIR(info.st_mode) or
                info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700 or
                any(os.path.lexists(folder / '.git') for folder in path.parents)):
            sys.exit(message)
    except (OSError, RuntimeError):
        sys.exit(message)
    return path


def cmd_login(key) -> None:
    # Reserve a private file before minting a credential. Do not send either
    # the link or its redeemable hash through stdout, even on an interactive run.
    path = private_destination()
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    except OSError:
        sys.exit('Could not reserve the private destination. Choose a new file.')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as output:
            user = find_test_user(key)
            if not user or not user.get('id'):
                sys.exit('The shared fixture is unavailable. Check with the maintainer.')
            result = call(key, '/auth/v1/admin/generate_link', 'POST',
                          {'type': 'magiclink', 'email': TEST_EMAIL})
            link = result.get('action_link') if isinstance(result, dict) else None
            if (not isinstance(link, str) or result.get('id') != user['id'] or
                    result.get('email') != TEST_EMAIL or not link.isascii() or
                    any(ord(c) <= 32 or ord(c) == 127 for c in link) or
                    not link.startswith(HOST + '/auth/v1/verify?') or '#' in link):
                sys.exit('Supabase did not return a valid fixture link.')
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(link).query, keep_blank_values=True)
            if (query.get('type') != ['magiclink'] or len(query.get('token', [])) != 1
                    or not query['token'][0]):
                sys.exit('Supabase did not return a valid fixture link.')
            output.write(link + '\n')
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    print('One-time link saved privately. Remove the file after use.')


def cmd_teardown(key) -> None:
    user = find_test_user(key)
    if not user:
        print(f'{TEST_EMAIL} not found — nothing to remove')
        return

    uid = user['id']
    profiles = call(key, f'/rest/v1/profiles?select=household_id&id=eq.{uid}')
    dst = profiles[0]['household_id'] if profiles else None

    if dst:
        others = call(key, f'/rest/v1/profiles?select=household_id&id=neq.{uid}')
        if dst in {p['household_id'] for p in others}:
            sys.exit(f'refusing: household {dst} is shared with another user')
        for table in TEARDOWN_ORDER:
            call(key, f'/rest/v1/{table}?household_id=eq.{dst}', 'DELETE', None,
                 {'Prefer': 'return=minimal'})
        print(f'cleared household {dst}')

    call(key, f'/auth/v1/admin/users/{uid}', 'DELETE')
    print(f'deleted user {uid}')

    if dst:
        call(key, f'/rest/v1/households?id=eq.{dst}', 'DELETE', None,
             {'Prefer': 'return=minimal'})
        print(f'deleted household {dst}')


COMMANDS = {'clone': cmd_clone, 'login': cmd_login,
            'status': cmd_status, 'teardown': cmd_teardown}


def main() -> None:
    if len(sys.argv) != 2 or sys.argv[1] not in COMMANDS:
        sys.exit(f'usage: {sys.argv[0]} {{{"|".join(COMMANDS)}}}')
    if sys.argv[1] == 'login':
        private_destination()
    COMMANDS[sys.argv[1]](service_key())


if __name__ == '__main__':
    main()
