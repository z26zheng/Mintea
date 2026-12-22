#!/bin/sh
set -eu

# Workflow reruns keep their original checkout. Query origin at deployment
# time, because the checkout's remote-tracking ref can be stale too.
if ! remote_main=$(git ls-remote --exit-code origin refs/heads/main); then
  printf '%s\n' 'Could not verify the current main revision on origin.' >&2
  exit 1
fi

checkout=$(git rev-parse HEAD)
if [ "$remote_main" != "$(printf '%s\trefs/heads/main' "$checkout")" ]; then
  printf '%s\n' 'The deployment checkout is no longer the current main revision.' >&2
  exit 1
fi
