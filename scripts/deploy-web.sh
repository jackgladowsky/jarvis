#!/usr/bin/env bash
# Publish only trusted frontend code. Never modify service state or chat data.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p dist/web/assets
exec 9>dist/web-deploy.lock
flock -n 9 || { echo 'Another UI deployment is running.' >&2; exit 1; }
stage=$(mktemp -d "$PWD/dist/.ui-stage.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
live=$PWD/dist/web
prior=$PWD/dist/web.previous.html

if [[ ${1:-} == --rollback && $# == 1 ]]; then
  test -s "$prior" || { echo 'No previous UI entrypoint.' >&2; exit 1; }
  cp -- "$prior" "$stage/index.html"
else
  [[ $# == 0 ]] || { echo 'Usage: pnpm web:deploy [--rollback]' >&2; exit 2; }
  dashboard_url_file=$HOME/.jarvis/dashboard/url
  if [[ ! -v VITE_JARVIS_DASHBOARD_URL && -f $dashboard_url_file ]]; then
    export VITE_JARVIS_DASHBOARD_URL="$(<"$dashboard_url_file")"
  fi
  pnpm exec tsc -p src/web/ui/tsconfig.json
  pnpm exec vite build src/web/ui --base /jarvis/ --outDir "$stage" --emptyOutDir
  node scripts/smoke-web-ui.mjs "$stage"
  for asset in "$stage"/assets/*; do
    dest="$live/assets/${asset##*/}"
    # Never overwrite a hash-addressed asset that an open tab may still need.
    if [[ -e $dest ]]; then cmp -s "$asset" "$dest" || { echo 'Asset name collision; not publishing.' >&2; exit 1; }
    else ln -- "$asset" "$dest"; fi
  done
fi
if [[ -f $live/index.html ]]; then
  if cmp -s "$live/index.html" "$stage/index.html"; then echo 'UI already current.'; exit 0; fi
  cp -- "$live/index.html" "$stage/previous.html"
  mv -T -- "$stage/previous.html" "$prior"
fi
# All files are on the same filesystem. The only commit point is this rename.
mv -T -- "$stage/index.html" "$live/index.html"
echo 'Published web UI. Refresh the page; no service restart required.'
