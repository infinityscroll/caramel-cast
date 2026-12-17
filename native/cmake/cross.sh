#!/bin/sh
# Build the portable release and tests from a Unix host. Keep Zig on PATH
# for subsequent incremental builds. No downloads, packaging or emulation.
set -eu
case "$#" in
    1|2) ;;
    *) echo "Usage: sh cmake/cross.sh PLATFORM [BUILD_DIR]" >&2; exit 2 ;;
esac
case "$1" in
    linux-arm64)    system=Linux;   arch=aarch64; target=aarch64-linux-musl ;;
    linux-x86_64)   system=Linux;   arch=x86_64;  target=x86_64-linux-musl ;;
    windows-x86_64) system=Windows; arch=x86_64;  target=x86_64-windows-gnu ;;
    *) echo "Choose linux-arm64, linux-x86_64 or windows-x86_64." >&2; exit 2 ;;
esac
src=$(CDPATH='' cd "$(dirname "$0")/.." && pwd)
build=${2:-"$src/build/$1"}
if [ "$(zig version)" != 0.14.1 ]; then
    echo "The portable release builds use Zig 0.14.1 on PATH." >&2
    exit 1
fi
mkdir -p "$build"
build=$(CDPATH='' cd "$build" && pwd)
tools="$build/zig-$target"
mkdir -p "$tools"
# CMake expects one executable per tool, including the archiver.
for tool in ar ranlib rc; do
    printf '%s\n' '#!/bin/sh' "exec zig $tool \"\$@\"" > "$tools/$tool"
    chmod +x "$tools/$tool"
done
printf '%s\n' '#!/bin/sh' "exec zig c++ -target $target -mcpu=baseline \"\$@\"" > "$tools/cxx"
chmod +x "$tools/cxx"
cat > "$tools/target.cmake" <<EOF
set(CMAKE_SYSTEM_NAME $system)
set(CMAKE_SYSTEM_PROCESSOR $arch)
set(CMAKE_CXX_COMPILER "\${CMAKE_CURRENT_LIST_DIR}/cxx")
set(CMAKE_AR "\${CMAKE_CURRENT_LIST_DIR}/ar")
set(CMAKE_RANLIB "\${CMAKE_CURRENT_LIST_DIR}/ranlib")
set(CMAKE_RC_COMPILER "\${CMAKE_CURRENT_LIST_DIR}/rc")
EOF
cmake -S "$src" -B "$build" -DCMAKE_TOOLCHAIN_FILE="$tools/target.cmake" \
    -DCMAKE_BUILD_TYPE=Release -DCARAMEL_OPENMP=OFF -DCMAKE_EXE_LINKER_FLAGS=-s
cmake --build "$build" --config Release --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-2}"
