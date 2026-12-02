#!/usr/bin/env bash
# Scans the tree and the whole history for secrets with Gitleaks (GITLEAKS_BIN, or gitleaks on PATH).
set -euo pipefail
project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
scanner="${GITLEAKS_BIN:-gitleaks}"
if ! command -v "$scanner" >/dev/null 2>&1; then
  printf 'Install Gitleaks or set GITLEAKS_BIN to its executable.\n' >&2
  exit 1
fi
# Every match is redacted: a finding's log must not become a public artifact.
"$scanner" dir "$project_root" --redact --no-banner
if git -C "$project_root" rev-parse --verify HEAD >/dev/null 2>&1; then
  "$scanner" git "$project_root" --log-opts='--all' --redact --no-banner
fi
