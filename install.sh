#!/bin/sh
# Installs or updates Bloody Music on macOS and Linux:
#   curl -fsSL https://raw.githubusercontent.com/vkpdeveloper/bloodymusic/main/install.sh | sh
set -eu

# A folder or address with the packages and SHA256SUMS. The build tests new packages with it.
from=${BLOODY_MUSIC_FROM:-https://github.com/vkpdeveloper/bloodymusic/releases/latest/download}
work=
installed=

fail() {
    echo "$*" >&2
    exit 1
}

# If the install stops halfway, the old version goes back.
clean() {
    [ -n "$work" ] || return 0
    if [ -n "$installed" ] && [ ! -e "$installed" ] && [ -e "$work/old" ]; then mv "$work/old" "$installed"; fi
    rm -rf "$work"
}

check_closed() {
    if command -v pgrep >/dev/null && pgrep -x -u "$(id -u)" "$1" >/dev/null; then
        fail "Bloody Music is open. Quit it, then run this again."
    fi
}

# Downloads next to where the app goes, so putting it in place is only a rename.
download() {
    file=$1
    mkdir -p "$2"
    work=$(mktemp -d "$2/.bloody-music.XXXXXX")
    echo "Downloading Bloody Music"
    curl -fL --retry 3 --progress-bar "$from/$file" -o "$work/$file" || fail "The download failed."
    curl -fsSL --retry 3 "$from/SHA256SUMS" -o "$work/SHA256SUMS" || fail "The download failed."
    expected=$(awk -v file="$file" '$2 == file { print $1 }' "$work/SHA256SUMS")
    if command -v sha256sum >/dev/null; then actual=$(sha256sum "$work/$file"); else actual=$(shasum -a 256 "$work/$file"); fi
    [ -n "$expected" ] && [ "$expected" = "${actual%% *}" ] || fail "The download is damaged. Run this again."
}

put() {
    installed=$2
    if [ -e "$installed" ]; then mv "$installed" "$work/old"; fi
    mv "$1" "$installed"
}

install_mac() {
    [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 15 ] || fail "Bloody Music needs macOS 15 or later."
    check_closed BloodyMusic
    folder=/Applications
    [ -w "$folder" ] || folder=$HOME/Applications
    download bloodymusic-macos-universal.zip "$folder"
    ditto -x -k "$work/$file" "$work"
    codesign --verify --deep --strict "$work/Bloody Music/Bloody Music.app"
    put "$work/Bloody Music/Bloody Music.app" "$folder/Bloody Music.app"
    echo "Installed in $folder. Open Bloody Music from Spotlight."
}

missing_libraries() {
    known=$(PATH="$PATH:/usr/sbin:/sbin" ldconfig -p)
    for library in libwayland-client.so.0 libxkbcommon.so.0 libxcb.so.1 libxcb-randr.so.0 libharfbuzz.so.0 \
        libfontconfig.so.1 libfreetype.so.6 libdbus-1.so.3 libvulkan.so.1 libmpv.so.2; do
        case $known in *"$library "*) ;; *) printf '%s ' "$library" ;; esac
    done
}

add_libraries() {
    if command -v apt-get >/dev/null; then
        set -- apt-get install -y libwayland-client0 libxkbcommon0 libxcb1 libxcb-randr0 libharfbuzz0b libfontconfig1 \
            libfreetype6 libdbus-1-3 libvulkan1 mesa-vulkan-drivers libmpv2 xdg-utils
    elif command -v dnf >/dev/null; then
        set -- dnf install -y libwayland-client libxkbcommon libxcb harfbuzz fontconfig freetype dbus-libs \
            vulkan-loader mesa-vulkan-drivers mpv-libs xdg-utils
    elif command -v pacman >/dev/null; then
        set -- pacman -S --needed --noconfirm wayland libxkbcommon libxcb harfbuzz fontconfig freetype2 dbus \
            vulkan-icd-loader mpv xdg-utils
    else
        fail "Install these libraries, then run this again: $missing"
    fi
    if [ "$(id -u)" != 0 ]; then
        command -v sudo >/dev/null || fail "Run this as root, then try again: $*"
        set -- sudo "$@"
    fi
    echo "Bloody Music needs a few system libraries. Running: $*"
    "$@" </dev/null || fail "Could not install the libraries."
    missing=$(missing_libraries)
    [ -z "$missing" ] || fail "These libraries are still missing: $missing"
}

install_linux() {
    [ "$(uname -m)" = x86_64 ] || fail "Bloody Music for Linux needs a 64-bit Intel or AMD computer."
    glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null) || glibc=
    minor=${glibc#glibc 2.}
    [ "$minor" != "$glibc" ] && [ "${minor%%.*}" -ge 38 ] ||
        fail "Bloody Music needs a newer Linux with glibc 2.38, such as Ubuntu 24.04, Debian 13 or Fedora 39."
    check_closed bloodymusic
    missing=$(missing_libraries)
    [ -z "$missing" ] || add_libraries
    download bloodymusic-linux-x64.tar.gz "$HOME/.local/opt"
    tar -xzf "$work/$file" -C "$work"
    put "$work/Bloody Music" "$HOME/.local/opt/bloody-music"
    "$installed/Bloody Music" --add-to-menu
    mkdir -p "$HOME/.local/bin"
    ln -sfn "$installed/Bloody Music" "$HOME/.local/bin/bloody-music"
    echo "Installed. Open Bloody Music from your app menu, or run ~/.local/bin/bloody-music."
    # Without a driver the app closes at once, and the app menu doesn't show why.
    if [ -z "$(find /usr/share/vulkan/icd.d /etc/vulkan/icd.d -name '*.json' 2>/dev/null)" ]; then
        echo "No Vulkan driver found. Bloody Music won't open until you install the one for your graphics card." >&2
    fi
}

# Called last, so a script that arrives only in part does nothing.
main() {
    trap clean EXIT
    trap 'exit 1' HUP INT TERM
    case "$(uname -s)" in
        Darwin) install_mac ;;
        Linux) install_linux ;;
        *) fail "This script is for macOS and Linux. On Windows, use install.ps1." ;;
    esac
}
main
