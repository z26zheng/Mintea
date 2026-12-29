#!/usr/bin/env bash
# Only for the disposable Ubuntu runner. No project login or hosted services.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_OS:-}" == Linux && "${RUNNER_ARCH:-}" == X64 ]]
grep -qx 'VERSION_CODENAME=noble' /etc/os-release
mkdir "${RUNNER_TEMP:?}/services"
cd "$RUNNER_TEMP/services"

download() {
  curl --proto '=https' --proto-redir '=https' --fail --silent --show-error --location \
    --retry 3 --max-time 120 "$1" -o "$2"
  printf '%s  %s\n' "$3" "$2" | sha256sum --check
}

# The runner image currently ships PostgreSQL 16. Use the upstream signed
# packages for 17 and let initdb create only the private fixture clusters.
if [[ ! -x /usr/lib/postgresql/17/bin/postgres ]]; then
  download https://www.postgresql.org/media/keys/ACCC4CF8.asc postgresql.asc \
    0144068502a1eddd2a0280ede10ef607d1ec592ce819940991203941564e8e76
  sudo install -m 0644 postgresql.asc /usr/share/keyrings/mintea-pgdg.asc
  echo 'deb [signed-by=/usr/share/keyrings/mintea-pgdg.asc] https://apt.postgresql.org/pub/repos/apt noble-pgdg main' \
    | sudo tee /etc/apt/sources.list.d/mintea-pgdg.list >/dev/null
  echo 'create_main_cluster = false' | sudo tee -a /etc/postgresql-common/createcluster.conf >/dev/null
  sudo apt-get -o Acquire::Retries=3 update -qq
  sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends postgresql-17 postgresql-client-17
fi
/usr/lib/postgresql/17/bin/postgres --version
/usr/lib/postgresql/17/bin/psql --version

download https://github.com/PostgREST/postgrest/releases/download/v16.8/postgrest-v16.8-linux-static-x86-64.tar.xz \
  rest.tar.xz b71a3d14938c9539d04080d14ecfb21bf2ee010feb8f20261abd38eabcaf2fac
download https://github.com/supabase/auth/releases/download/v2.200.0/auth-v2.200.0-amd64.tar.xz \
  auth.tar.xz 99584134a45538a950f880ed53edc2a08164e08b1d5fd8c61afde968c856bb3f
tar -xJf rest.tar.xz postgrest
tar -xJf auth.tar.xz auth migrations
rm rest.tar.xz auth.tar.xz
test -x auth && test -d migrations
./postgrest --version
