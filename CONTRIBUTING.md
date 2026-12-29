# Contributing to Mintea

**The contributor guide lives in [AGENTS.md](AGENTS.md).**

Onboarding, test accounts, Plaid sandbox, unit and E2E testing, what CI runs,
the append-only migration rule, how to send pull requests, and where credentials
live — all of it is there, in one place.

This file is a pointer rather than a second copy on purpose. The guide used to be
split across `AGENTS.md`, `CONTRIBUTING.md` and `README.md`, and the copies
drifted: a hard requirement for E2E access ended up documented only in a script's
docstring, so contributors hit a confusing CLI error with no way to tell whether
the fault was theirs. One file, one place to change.

The name `AGENTS.md` is a convention coding agents load automatically. It is not
agents-only — it is the guide for everyone, with a short section near the top for
the constraints specific to agents.

For what the app is and how it is architected, start with [README.md](README.md).
