#!/usr/bin/env bash
set -euo pipefail
root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root_dir/loan-app"
python_bin="${PYTHON:-python3}"
exec "$python_bin" -m pytest -m qa_regression --runxfail -q
