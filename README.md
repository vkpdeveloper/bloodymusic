# Bloody Music

A native YouTube Music desktop client built with [Blood](https://blood-lang.org/) for Windows, Linux and macOS on Apple silicon and Intel.

Sign in with Google once in your browser. After that, your library, Home feed, search and playlists load in the app and music plays inside it. The browser closes and stays closed. You can also search and play as a guest.

## Get the app

Download the artifact for your platform from a successful [Desktop build](https://github.com/vkpdeveloper/bloodymusic/actions/workflows/desktop.yml). Extract the downloaded archive and the package inside it.

- **Windows x64** runs `Bloody Music.exe`. To play music, put `libmpv-2.dll` from [mpv](https://mpv.io/installation/) next to it.
- **Linux x64** runs `./"Bloody Music"` inside the extracted folder. A Vulkan driver, `xdg-open` and libmpv (`libmpv2` on Ubuntu and Debian) are required.
- **macOS 15 or later** runs `Bloody Music.app` on Apple silicon and Intel.

These are development builds. The Mac app uses an ad hoc signature and is not notarized. The Windows executable is unsigned.

## Sign in

You need Google Chrome, Microsoft Edge, Brave or Chromium for this step. Listening as a guest needs no browser.

1. Choose **Sign in** in Bloody Music. A browser window opens with its own profile, separate from the one you normally use.
2. Sign in to YouTube Music with your Google account. The window closes by itself and your music appears in the app.

Your login is saved on this device, so the next launch goes straight to your music. If Google ends the session, the app asks you to sign in again. **Account** → **Sign out** deletes the saved login and the browser profile from this device.

Use Ctrl+L (Command+L on Mac) to search. Choose a suggestion, press Enter or paste a YouTube Music link. Right-click a song or open its three-dot menu for queue actions. Ctrl+J (Command+J on Mac) opens the queue. Lyrics and related tracks depend on availability for the selected song.

### How it works

Google sign-in happens in an ordinary browser window that nothing controls. When it closes, the app opens that profile once more without a window, reads its YouTube cookies and closes it. It never sees your password. The cookies are saved in your user data folder. On macOS they are encrypted with a key in your Keychain. On Windows and Linux they are a plain file in your user account, so treat that account as you would a signed-in browser.

A small Node.js helper runs next to the app. It asks YouTube Music for your pages with the same web endpoints that music.youtube.com uses, and keeps recent pages in memory. The app and the helper talk only on this device, with a new random key for each launch.

To play a song, the helper looks up its audio stream as a guest, without your account, and passes it to the app's player. Songs you play here don't appear in your YouTube Music history. Songs with an age limit and songs that need a Premium account can't be played. Audio stays in memory and isn't saved to disk.

This is an unofficial client. It depends on endpoints that YouTube doesn't document and can break when they change. [YouTube's terms](https://www.youtube.com/static?template=terms) restrict automated access and playback outside YouTube's own players, so using it is at your own risk.

## Build from source

Install [Blood 0.0.25](https://github.com/anomalyco/blood/releases/tag/v0.0.25) and [Node.js 24.24](https://nodejs.org/) or later. Packaged builds include the Node runtime. Run commands from the repository root so the app can find its fonts and covers.

### Windows x64

Install Visual Studio Build Tools with Desktop development with C++, a Windows SDK and LLVM with Clang 19 or newer and `lld-link`. Blood's [Windows support](https://github.com/anomalyco/blood/blob/v0.0.25/docs/windows-bootstrap.md) is experimental.

```powershell
blood pkg fetch
blood run bloodymusic.main
```

### macOS 15 or newer

Install Xcode Command Line Tools 16.3 or newer. On Apple silicon, run the app directly.

```sh
. ./env.sh
blood pkg fetch
blood run bloodymusic.main
```

Blood ships an Apple silicon compiler and [cross-compiles for Intel](https://github.com/anomalyco/blood/blob/v0.0.25/docs/targets.md). To build for Intel on Apple silicon, run the following commands. Copy the binary to the same repository checkout on the Intel Mac and launch it from the repository root.

```sh
. ./env.sh
blood pkg fetch
mkdir -p out
blood build bloodymusic.main --target macos-x64 -o out/bloodymusic-intel
```

### Linux x64

Install the development packages, a Vulkan driver and fonts. On Ubuntu 24.04, run the following command.

```sh
sudo apt install clang-19 lld-19 libwayland-dev libxcb1-dev libxcb-randr0-dev \
  libxkbcommon-dev libfreetype-dev libharfbuzz-dev libfontconfig-dev \
  mesa-vulkan-drivers fonts-noto-cjk libmpv2 unzip xdg-utils
```

Download [wgpu-linux-x86_64-release.zip](https://github.com/gfx-rs/wgpu-native/releases/download/v29.0.1.1/wgpu-linux-x86_64-release.zip). The setup script verifies the archive and installs the renderer and compiler wrapper under `~/.local/share/bloodymusic`.

```sh
tools/setup-linux "$HOME/Downloads/wgpu-linux-x86_64-release.zip"
. ./env.sh
blood pkg fetch
blood run bloodymusic.main
```

## Verify

On Linux and macOS, source `env.sh` in each new shell first.

```sh
blood check
blood lint
blood test app/bloodymusic
node --test service/*.test.mjs
```

To render the Home screen without opening a window, pass an output path, width, height and optional vertical scroll distance.

```sh
blood run bloodymusic.shots.main -- /tmp/bloodymusic.png 1280 820
```

## Credits

[YouTube Music GPUI](https://github.com/AksharP5/yt-music-gpui) is where the stream lookup and request signing come from. See [NOTICE](NOTICE) for attribution and licenses.
