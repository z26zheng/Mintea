#!/bin/sh

set -eu

for test_file in tests/*.test.mjs; do
  node --experimental-strip-types "$test_file"
done
