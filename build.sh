#!/bin/sh
set -eu
npm install --production
mkdir -p dist
cp server.mjs run.sh package.json pg-store.js mail.js sms.js dist/
cp -R public dist/public
cp -R netlify dist/netlify
cp -R node_modules dist/node_modules
chmod 755 dist/run.sh
