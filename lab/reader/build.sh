#!/bin/bash
# Builds a local Apple Silicon app with no package manager or remote fetch.
set -euo pipefail
cd "$(dirname "$0")"
root=${CAST_ROOT:-../..}
native="$root/native"
app="build/Caramel Reader.app"
out="$app/Contents"
mkdir -p "$out/MacOS" "$out/Resources" build/obj build/modules
export CLANG_MODULE_CACHE_PATH="$PWD/build/modules"
python=${PYTHON:-python3}
if [[ -n "${SHEET:-}" ]]; then
  cp "$SHEET" "$out/Resources/Ada.pdf"
else
  "$python" make_page.py "$root/public/voices/ada.cast.wav" "$out/Resources/Ada.pdf"
fi
cxx=(xcrun clang++ -arch arm64 -std=c++17 -O3 -fobjc-arc -Wall -Wextra -Wno-unused-parameter
     -mmacosx-version-min=15 -DNDEBUG -DCARAMEL_ACCELERATE -ffp-contract=fast
     -I"$native/src" -isystem "$native/include")
# The encoder is unused. The optional SME path requires a recent Apple SDK.
if printf '#include <arm_sme.h>\n__arm_locally_streaming __arm_new("za") __attribute__((target("sme,sme2"))) void f(){svzero_za();}\n' |
  "${cxx[@]}" -x c++ - -fsyntax-only >/dev/null 2>&1; then
  cxx+=(-DCARAMEL_SME)
fi
frameworks=(-framework AppKit -framework AVFoundation -framework Accelerate -framework UniformTypeIdentifiers)
# Script bytes are trusted by source review only. User-provided PDF paths
# select a known file. Their contents never configure the allowlist.
pin() {
  local name=$1 source=$2 prefix=$3
  local file="$out/Resources/$name.pdf"
  local expected
  expected=$(awk -F'"' "/^#define ${prefix}_FILE_SHA / {print \$2}" Pins.h)
  if [[ "$(shasum -a 256 "$source" | cut -d' ' -f1)" != "$expected" ]]; then
    echo "$name.pdf is not the approved original. Refusing to bundle it." >&2
    exit 1
  fi
  cp "$source" "$file"
  cxx+=("-DWITH_$prefix")
}
if [[ -n "${VOICE_PDF:-}" ]]; then
  pin Voice "$VOICE_PDF" VOICE
else
  rm -f "$out/Resources/Voice.pdf"
fi
if [[ "${DIGITS:-0}" == 1 ]]; then
  pin Digits "$root/lab/pdf/digits.pdf" DIGITS
else
  rm -f "$out/Resources/Digits.pdf"
fi
if [[ "${SATURN:-0}" == 1 ]]; then
  pin Saturn "$root/docs/saturn.pdf" TAKE
else
  rm -f "$out/Resources/Saturn.pdf"
fi
if [[ -n "${VOICE_PDF:-}" || "${DIGITS:-0}" == 1 ]]; then
  frameworks+=(-framework JavaScriptCore)
fi
for file in "$native/src/caramel.cpp" Sheet.mm Speech.mm Pinned.mm; do
  name=$(basename "$file")
  "${cxx[@]}" -c "$file" -o "build/obj/${name%.*}.o"
done
objects=(build/obj/caramel.o build/obj/Sheet.o build/obj/Speech.o build/obj/Pinned.o)
"${cxx[@]}" Reader.mm "${objects[@]}" "${frameworks[@]}" -Wl,-S,-x,-dead_strip -o "$out/MacOS/CaramelReader"
cp Info.plist "$out/"
cp "$native/LICENSE" "$native/NOTICE" "$native/LICENSE.mlx" "$native/include/nlohmann/LICENSE.MIT" "$out/Resources/"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --strict "$app"

if [[ "${1:-}" == "--check" || "${1:-}" == "--kit" ]]; then
  "${cxx[@]}" -DOFFSCREEN Reader.mm "${objects[@]}" "${frameworks[@]}" -o build/check
  verify=("$app" --check build/check)
  if [[ "$1" == "--kit" ]]; then
    verify+=(--package "build/Caramel-Reader-macOS-arm64.zip")
  fi
  "$python" verify.py "${verify[@]}"
fi
echo "Ready in $app"
