#!/usr/bin/env bash
# Concatène logic.js + tests et lance sous node.exe (Node Windows, accessible depuis WSL).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .build
cat logic.js tests/logic.test.js > .build/test-bundle.js
node.exe "$(wslpath -w .build/test-bundle.js)"
