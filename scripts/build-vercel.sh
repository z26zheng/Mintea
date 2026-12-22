#!/bin/sh
set -eu

case "${VERCEL_ENV:-}" in
  production)
    node scripts/check-client-export.mjs production-target
    npm run build:web --workspace=@mintea/app
    node scripts/check-client-export.mjs production-web apps/mintea/dist
    node scripts/verify-production-readiness.mjs
    ;;
  preview|development)
    exec sh scripts/build-web-demo.sh
    ;;
  *)
    printf '%s\n' 'Set the Vercel build environment using Vercel system variables.' >&2
    exit 1
    ;;
esac
