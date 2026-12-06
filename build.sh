#!/bin/sh
set -eu
mkdir -p dist
cp server.mjs run.sh package.json pg-store.js dist/
cp -R public dist/public
cp -R netlify dist/netlify
chmod 755 dist/run.sh
