#!/usr/bin/env bash
# Copies the fixture repository into the run's working directory.
set -euo pipefail
cp -R "$(dirname "$0")/repo/." .
