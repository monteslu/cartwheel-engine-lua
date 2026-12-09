#!/usr/bin/env bash
# The Android player kit: wasmcart-android (which embeds wasmcart-native's host on V8) built once, so that a game's
# APK is made later from prebuilt pieces with no compiler (tools/export-native.mjs --target android-arm64 needs the
# Android SDK's build tools and a JDK, nothing else).
#
#   scripts/android-player.sh [out dir]          (default: build/android/kit)
#
# Needs the Android SDK with NDK 27.2.12479018, platforms;android-36 and CMake 3.22 (ANDROID_HOME), and JDK 17: it
# runs wasmcart-android's own Gradle build. The sources are the ones scripts/deps.lock pins (android:*), sha256
# checked, so the kit is the same wherever it is built. The release workflow runs this and attaches the kit as
# cartwheel-lua-android-<v>.zip; a released tools archive downloads it (its release.json names it).
#
# The kit (a directory, and <out dir>.zip of it):
#   kit.json                 what it was built from, the activity, minSdk and targetSdk
#   AndroidManifest.xml      the app's manifest as Gradle merged it (export-native sets the package and versions)
#   classes.dex              the app's Java side (wasmcart-android's activity and SDL's), compiled
#   lib/arm64-v8a/*.so       libmain.so (the player: SDL, wasmcart-native's host, V8) and libSDL2.so
#   res/                     the default launcher icon (an adaptive icon), used when a game has no icon
#   licenses/                the licenses of what is inside
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out=${1:-$ROOT/build/android/kit}
work=$ROOT/build/android
dl=$work/dl
SDK=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}
[ -d "$SDK/ndk/27.2.12479018" ] || { echo "no NDK 27.2.12479018 in $SDK (sdkmanager \"ndk;27.2.12479018\")" >&2; exit 1; }
command -v java >/dev/null || { echo "no java: JDK 17 is needed" >&2; exit 1; }
sha_check() { if command -v sha256sum >/dev/null; then sha256sum -c --quiet -; else shasum -a 256 -c --quiet -; fi; }

# get <lock name> <dir>: a pinned source archive unpacked into <dir>
get() {
  local line url ver sha f
  line="$(grep -E "^$1[[:space:]]" "$ROOT/scripts/deps.lock")" || { echo "scripts/deps.lock pins no $1" >&2; exit 1; }
  read -r _ url ver sha <<< "$line"
  f="$dl/${1#android:}-$ver.tgz"
  mkdir -p "$dl"
  [ -f "$f" ] && echo "$sha  $f" | sha_check 2>/dev/null || { echo "fetching $1 $ver" >&2; curl -fsSL "$url" -o "$f.part" && mv -f "$f.part" "$f"; }
  echo "$sha  $f" | sha_check || { echo "$f: sha256 mismatch (pinned $sha)" >&2; rm -f "$f"; exit 1; }
  rm -rf "$2" && mkdir -p "$2"
  tar -xzf "$f" -C "$2" --strip-components="${3:-1}"
  echo "$ver"
}

src=$work/src
rm -rf "$src"
v_app=$(get android:wasmcart-android "$src")
v_native=$(get android:wasmcart-native "$src/deps/wasmcart-native")
v_sdl=$(get android:sdl "$src/deps/SDL")
v_node=$(get android:libnode "$src/deps/libnode" 0)
[ -f "$src/deps/libnode/libnode.a" ] || { echo "the libnode archive has no libnode.a at its top" >&2; exit 1; }
for p in "$ROOT"/patches/wasmcart-android/*.patch; do
  ( cd "$src" && patch -p1 --quiet --forward < "$p" )
done

# a placeholder cart: Gradle reads the manifest of whatever cart is bundled; the kit carries none
rm -f "$src/app/src/main/assets/cart.wasc"
node --input-type=module -e '
  const [lib, out] = process.argv.slice(1);
  const { writeZip } = await import(lib);
  writeZip(out, [{ name: "manifest.json", data: Buffer.from(JSON.stringify({ name: "player", version: "0.1.0" })) }]);
' "$ROOT/tools/lib/archive.mjs" "$src/app/src/main/assets/cart.wasc"
printf 'sdk.dir=%s\n' "$SDK" > "$src/local.properties"
chmod +x "$src/gradlew"
echo "building wasmcart-android $v_app with wasmcart-native $v_native, SDL $v_sdl, libnode $v_node (Gradle, NDK)" >&2
( cd "$src" && ANDROID_HOME="$SDK" ./gradlew --no-daemon -q assembleRelease )
apk=$src/app/build/outputs/apk/release/app-release.apk
[ -f "$apk" ] || { echo "Gradle made no $apk" >&2; exit 1; }
manifest=$(find "$src/app/build/intermediates" -path '*release*' -name AndroidManifest.xml | grep -E 'merged_manifest|packaged_manifests' | head -1)
[ -n "$manifest" ] || { echo "no merged manifest in the Gradle build" >&2; exit 1; }

rm -rf "$out" && mkdir -p "$out/lib/arm64-v8a" "$out/res" "$out/licenses"
( cd "$out" && unzip -q -o "$apk" 'classes*.dex' 'lib/arm64-v8a/*' )
cp "$manifest" "$out/AndroidManifest.xml"
cp -r "$src/app/src/main/res/mipmap-anydpi-v26" "$out/res/"
for d in mdpi hdpi xhdpi xxhdpi xxxhdpi; do
  mkdir -p "$out/res/mipmap-$d"
  cp "$src/app/icon-default/mipmap-$d/ic_launcher_foreground.png" "$out/res/mipmap-$d/"
done
cp "$src/LICENSE" "$out/licenses/wasmcart-android.txt"
cp "$src/deps/wasmcart-native/LICENSE" "$out/licenses/wasmcart-native.txt"
cp "$src/deps/SDL/LICENSE.txt" "$out/licenses/SDL.txt"
for f in "$src"/deps/libnode/LICENSE*; do [ -f "$f" ] && cp "$f" "$out/licenses/node.txt"; done
min=$(sed -n 's/.*android:minSdkVersion="\([0-9]*\)".*/\1/p' "$manifest" | head -1)
target=$(sed -n 's/.*android:targetSdkVersion="\([0-9]*\)".*/\1/p' "$manifest" | head -1)
cat > "$out/kit.json" <<EOF
{
  "wasmcart_android": "$v_app",
  "wasmcart_native": "$v_native",
  "sdl": "$v_sdl",
  "libnode": "$v_node",
  "activity": "dev.wasmcart.player.WasmcartActivity",
  "min_sdk": ${min:-33},
  "target_sdk": ${target:-36}
}
EOF
[ -n "${KEEP_SRC:-}" ] || rm -rf "$src"   # the Gradle build tree (about 0.7 GB); KEEP_SRC=1 keeps it
ls -la "$out" "$out/lib/arm64-v8a"
