#!/bin/sh
set -eu

read_git_line() {
  # Mark command failures and preserve the final newline. Replace NUL bytes
  # before the shell can discard them while capturing stdout.
  { git "$@" 2>/dev/null && printf '.' || printf '!'; } | LC_ALL=C tr '\000' '?'
}

valid_revision() {
  case "$1" in
    *[!0123456789abcdef]*) return 1 ;;
  esac
  [ "${#1}" -eq 40 ]
}

# Workflow reruns keep their original checkout. Query origin at deployment
# time, because the checkout's remote-tracking ref can be stale too.
line_end=$(printf '\n.')
main_ref_end=$(printf '\trefs/heads/main%s' "$line_end")
remote_main=$(read_git_line ls-remote --exit-code origin refs/heads/main)
remote_revision=${remote_main%"$main_ref_end"}
if ! valid_revision "$remote_revision"; then
  printf '%s\n' 'Could not verify the current main revision on origin.' >&2
  exit 1
fi

checkout=$(read_git_line rev-parse HEAD)
checkout_revision=${checkout%"$line_end"}
if ! valid_revision "$checkout_revision"; then
  printf '%s\n' 'Could not read the deployment checkout revision.' >&2
  exit 1
fi

if [ "$remote_revision" = "$checkout_revision" ]; then
  exit 0
fi

# Only the initial backend step may treat a superseded push as a deferral.
if [ "${1:-}" = --report-superseded-push ] &&
  [ "${GITHUB_EVENT_NAME:-}" = push ] &&
  [ "${GITHUB_RUN_ATTEMPT:-}" = 1 ] &&
  [ "${GITHUB_REF:-}" = refs/heads/main ]; then
  exit 3
fi

printf '%s\n' 'The deployment checkout is no longer the current main revision.' >&2
exit 1
