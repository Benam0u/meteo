#!/usr/bin/env bash
# Extrait le bloc <script id="logic"> de index.html et lance les tests avec node.exe (Node Windows).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .build
awk '/<script id="logic">/{flag=1;next} /<\/script>/{if(flag)flag=0} flag' index.html > .build/logic.js
cat .build/logic.js tests/logic.test.js > .build/test-bundle.js
node.exe "$(wslpath -w .build/test-bundle.js)"
