#!/usr/bin/env bash
# Retry only the transient eject failure from Tauri's DMG bundler.
build_macos_with_retry() {
  local bundle="$1" log="$2" attempt device image_dir attached
  shift 2
  image_dir="$(pwd -P)/$bundle/dmg/"
  for attempt in 1 2 3; do
    if npm run tauri build -- "$@" 2>&1 | tee "$log"; then
      return 0
    fi
    if [[ "$attempt" == 3 ]] || ! grep -Eq 'hdiutil: couldn.t eject "disk[0-9]+" - Resource busy' "$log"; then
      return 1
    fi

    # Detach only the reported device if it still belongs to this build's DMG.
    device="$(sed -nE 's/.*hdiutil: couldn.t eject "(disk[0-9]+)" - Resource busy.*/\1/p' "$log" | sort -u)"
    if [[ ! "$device" =~ ^disk[0-9]+$ ]]; then
      return 1
    fi
    sleep "$((5 * attempt))"
    attached="$(hdiutil info | awk -v device="/dev/$device" '
      /^image-path[[:space:]]*:/ { sub(/^[^:]*:[[:space:]]*/, ""); path=$0 }
      $1 == device { print path }
    ')"
    if [[ -n "$attached" ]]; then
      if [[ "$attached" != "$image_dir"* ]]; then
        echo "Refusing to detach an image outside the build directory" >&2
        return 1
      fi
      hdiutil detach "/dev/$device" || { sleep 5; hdiutil detach "/dev/$device" || return 1; }
    fi
    rm -f "$bundle"/dmg/*.dmg
    echo "Retrying DMG packaging after a busy disk image (attempt $((attempt + 1))/3)" >&2
  done
  return 1
}
