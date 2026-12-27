# Bloody Music

A native YouTube Music desktop client built with [Blood](https://blood-lang.org/) for Windows, Linux and macOS on Apple silicon and Intel.

Bloody Music uses a YouTube Music tab in your existing browser profile. The Blood window shows search suggestions, your playlists, albums, and queue. Playback stays in the YouTube Music tab. The app starts with sample artwork and titles until you connect.

## Get the app

Download the artifact for your platform from a successful [Desktop build](https://github.com/vkpdeveloper/bloodymusic/actions/workflows/desktop.yml). Extract the downloaded archive and the package inside it.

- **Windows x64** runs `Bloody Music.exe`.
- **Linux x64** runs `./"Bloody Music"` inside the extracted folder. A Vulkan driver and `xdg-open` are required.
- **macOS 15 or later** runs `Bloody Music.app` on Apple silicon and Intel.

These are development builds. The Mac app uses an ad hoc signature and is not notarized. The Windows executable is unsigned.

## Connect your existing session

1. Select **Sign in** in Bloody Music. The app opens YouTube Music in your default browser.
2. The first time, use **Open extension folder** in Bloody Music. In a compatible Chromium browser open **Manage Extensions**, turn on **Developer mode** and use **Load unpacked** to select that folder. In Bloody Music select **Try again**.
3. Approve the connection only when you just initiated it from the app. Keep the tab open. If you already use YouTube Music in this browser profile, the tab uses that session. Otherwise sign in or create an account directly with Google.

Use Ctrl+L (Command+L on Mac) for search. Select a suggestion, press Enter to submit or paste a YouTube Music link. Right-click a song or use its three-dot button for playback and queue actions. Open the queue with Ctrl+J (Command+J on Mac). **Account** lets you disconnect without signing out of Google.

### Access and limits

The extension is limited to YouTube Music and the local desktop connection. It shares visible titles, artwork, account label, library entries, suggestions and player state with the app. It does not read cookies or passwords. The local connection uses a fresh random token each session. Reconnect after closing the app or the tab.

This unofficial client depends on the controls and content loaded in that tab. Queue actions need matching menu entries, some of which use English labels. YouTube Music can change its interface or restrict playback. [YouTube's terms](https://www.youtube.com/static?template=terms) restrict automated access. Connecting a browser session does not remove that risk.

## Build from source

Install [Blood 0.0.25](https://github.com/anomalyco/blood/releases/tag/v0.0.25) and follow the instructions for your platform below. Run commands from the repository root so the app can find its fonts and covers.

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
  mesa-vulkan-drivers fonts-noto-cjk unzip xdg-utils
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
node --test extension/tests/*.test.js
```

To render the Home screen without opening a window, pass an output path, width, height and optional vertical scroll distance.

```sh
blood run bloodymusic.shots.main -- /tmp/bloodymusic.png 1280 820
```

## Credits

[YouTube Music GPUI](https://github.com/AksharP5/yt-music-gpui) is a reference for YouTube Music features. See [NOTICE](NOTICE) for attribution and licenses.
