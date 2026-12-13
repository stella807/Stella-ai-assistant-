#!/bin/bash
# Checks Moltbook every 2 minutes for up to 2 hours; exits early when something new arrives.
cd "$(dirname "$0")"; echo $$ > fastwatch.pid
for i in $(seq 1 60); do
  o=$(timeout 100 python3 moltwatch.py 2>&1)
  if [ "$o" != "NOTHING NEW" ] && [ "$o" != "BASELINE SAVED" ]; then echo "$o"; exit 0; fi
  sleep 120
done
echo "WATCH TIMEOUT"
