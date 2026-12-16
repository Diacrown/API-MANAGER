#!/bin/sh
# Starts the Diacrown Stock Hub and opens it in your browser (Linux / macOS).
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install the LTS version from https://nodejs.org/en/download and run this again."
  exit 1
fi
if [ ! -d node_modules ]; then
  echo "First run: installing components, this takes a minute..."
  npm install --omit=dev || { echo "Install failed - check your internet connection."; exit 1; }
fi
exec node src/cli.js serve --open
