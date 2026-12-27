# Bloody Music

A native YouTube Music desktop client built with [Blood](https://blood-lang.org/) for Windows, Linux and macOS on Apple silicon and Intel.

The native Home and Explore screens use sample data. Sign in, Library, search and playback links open in your default browser. Google handles authentication and YouTube Music plays the audio. The desktop app does not receive a Google session from this flow.

## Get the app

Download the artifact for your platform from a successful [Desktop build](https://github.com/vkpdeveloper/bloodymusic/actions/workflows/desktop.yml). Extract the downloaded archive and the package inside it.

- **Windows x64** runs `Bloody Music.exe`.
- **Linux x64** runs `./"Bloody Music"` inside the extracted folder. A Vulkan driver and `xdg-open` are required.
- **macOS 15 or later** runs `Bloody Music.app` on Apple silicon and Intel.

These are development builds. The Mac app uses an ad hoc signature and is not notarized. The Windows executable is unsigned.

## Use YouTube Music

Choose **Sign in** to open Google's sign-in page. You can also create a Google account there. No extension or pairing code is required. Open **Library** to see your saved music on YouTube Music.

Use Ctrl+L (Command+L on Mac) to search or paste a YouTube Music link, then press Enter. While typing, the desktop window filters the sample library. Selecting a sample title searches for it on YouTube Music.

## Development status

Native account sync needs a supported API integration. Google sign-in alone does not make your library or listening history available to this app. The repository also contains an experimental tab extension and local bridge for development. Both are inactive by default. They rely on reading the website and controlling the player, which can conflict with [YouTube's terms](https://www.youtube.com/static?template=terms). The standard sign-in flow does not use them.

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
