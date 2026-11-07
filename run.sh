#!/usr/bin/env bash
# Start Agent Dash and open it in the browser. Ctrl-C to stop.
cd "$(dirname "$0")" && exec python3 server.py "$@"
