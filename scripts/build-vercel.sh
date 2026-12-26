#!/bin/sh
set -eu

case "${VERCEL_ENV:-}" in
  production)
    sh scripts/build-production-web.sh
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
