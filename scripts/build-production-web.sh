#!/bin/sh
set -eu

node scripts/check-client-export.mjs production-target
if [ "$#" -gt 0 ]; then
  set -- -- "$@"
fi
npm run build:web --workspace=@mintea/app "$@"
node scripts/check-client-export.mjs production-web apps/mintea/dist
