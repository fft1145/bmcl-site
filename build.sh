#!/bin/sh
set -eu
mkdir -p dist
cp server.mjs api-core.js run.sh package.json dist/
cp -R public dist/public
chmod 755 dist/run.sh
