#!/bin/bash
# Operator only. Build from a minimal trusted context, never an agent worktree.
set -euo pipefail
cd "$(dirname "$0")/.."
stage=$(mktemp -d); trap 'rm -rf -- "$stage"' EXIT
# mktemp keeps the outer directory private. Contents must be readable by the container UID.
umask 022
git show HEAD:package.json >"$stage/package.json"
git show HEAD:pnpm-lock.yaml >"$stage/pnpm-lock.yaml"
(cd "$stage" && pnpm install --offline --frozen-lockfile --ignore-scripts)
cp "$(command -v node)" "$stage/node"
cp -r "${COREPACK_HOME:-$HOME/.cache/node/corepack}/v1/pnpm/$(pnpm --version)" "$stage/pnpm"
cp deploy/repo-runner/Dockerfile "$stage/"
chmod 755 "$stage/node"
key=$(node --input-type=module -e 'import {readFileSync} from "node:fs"; import {depsKey} from "./src/tasks/repo-dependencies.mjs"; console.log(depsKey(JSON.parse(readFileSync(process.argv[1]))))' "$stage/package.json")
docker build --label "jarvis.deps=$key" --label "jarvis.lock=$(git hash-object "$stage/pnpm-lock.yaml")" -t jarvis-repo-runner:local "$stage"
