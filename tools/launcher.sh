#!/bin/bash -p
# /usr/bin/cairn. The app must start whatever is missing or odd on this computer,
# so everything before the last line is left out in silence when it cannot be done.
# `-p` and the next line: no setting of the person's own bash changes this script.
# In POSIX mode, for one, a redirection that fails would end it.
set +o posix

# Without an X server an X11 window cannot open.
if [ -n "${WAYLAND_DISPLAY:-}" ] && [ -z "${DISPLAY:-}" ]; then
  set -- --ozone-platform=wayland "$@"
fi

# On a virtual (virtio) graphics card Chromium never shows a frame by itself.
for d in /sys/class/drm/card[0-9]*/device/driver; do
  [ -e "$d" ] || continue
  if [ "$(basename "$(readlink -f "$d")")" = virtio-pci ]; then
    set -- --disable-gpu "$@"
    break
  fi
done

# Some processors have a few cores for quiet times: less than half as fast as the
# best ones, and without the large cache that the others share. A key or a scroll
# step that is handled there comes late. This prints the other cores, or fails.
fast_cores() {
  local cpus=/sys/devices/system/cpu name value online allowed core max top=0 speed=()
  read -r online <"$cpus/online" || return
  while read -r name value; do
    [ "$name" = Cpus_allowed_list: ] && allowed=$value
  done </proc/self/status
  # A container, or a person, has made a choice already.
  [ "$allowed" = "$online" ] || return
  for core in "$cpus"/cpu[0-9]*; do
    read -r max <"$core/cpufreq/cpuinfo_max_freq" || return
    [[ $max =~ ^[1-9][0-9]{0,11}$ ]] || return
    speed[${core##*/cpu}]=$max
    ((max > top)) && top=$max
  done
  local fast=() shares_cache=
  for core in "${!speed[@]}"; do
    if [ -e "$cpus/cpu$core/cache/index3" ]; then
      shares_cache=yes
    elif ((speed[$core] * 2 < top)); then
      continue
    fi
    fast+=("$core")
  done
  # Fewer than four would be worse than a slow one now and then.
  [ -n "$shares_cache" ] && ((${#fast[@]} >= 4 && ${#fast[@]} < ${#speed[@]})) || return
  local IFS=,
  echo "${fast[*]}"
}
if cores=$(fast_cores) && [ -n "$cores" ]; then
  taskset -cp "$cores" $$
fi >/dev/null 2>&1

# Each time the table of open files of a program with threads becomes too small,
# the kernel stops it for some milliseconds. This one is large enough from the start.
{ exec 511</dev/null && exec 511<&-; } 2>/dev/null

exec /usr/lib/cairn/cairn "$@"
