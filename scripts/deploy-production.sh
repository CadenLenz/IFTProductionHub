#!/usr/bin/env bash
set -euo pipefail

script_root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

echo "deploy-production.sh is retained only as a compatibility wrapper." >&2
echo "Production updates now require an official release ZIP and SHA256SUMS.txt; Git revisions are not accepted." >&2
exec "$script_root/update-production-macos.sh" "$@"
