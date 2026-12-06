#!/bin/zsh
# Wait out 502's rate hour, then ask for a window a few minutes ahead.
cd /Users/sakshamgarg/Desktop/hush
for i in $(seq 1 60); do
  out=$(pnpm ask 502 "$(date -v+6M +%H:%M)" "$(date -v+12M +%H:%M)" 2>&1)
  if print -r -- "$out" | grep -q "deal hush-"; then
    print -r -- "$out" | tail -4
    exit 0
  fi
  sleep 60
done
print "gave up waiting for the rate limit"
exit 1
