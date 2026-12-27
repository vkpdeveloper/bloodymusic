# Bloody Music

A native YouTube Music desktop client built with [Blood](https://blood-lang.org/) for Windows, Linux and macOS on Apple silicon and Intel.

Bloody Music controls one YouTube Music tab in your browser. The desktop window shows Home, your library, search results, the queue and Now Playing. Audio stays in the YouTube Music tab. The app starts with a sample library until you connect.

## Get the app

Download the artifact for your platform from a successful [Desktop build](https://github.com/vkpdeveloper/bloodymusic/actions/workflows/desktop.yml). Extract the downloaded archive and the package inside it.

- **Windows x64** runs `Bloody Music.exe`.
- **Linux x64** runs `./"Bloody Music"` inside the extracted folder. A Vulkan driver and `xdg-open` are required.
- **macOS 15 or later** runs `Bloody Music.app` on Apple silicon and Intel.

These are development builds. The Mac app uses an ad hoc signature and is not notarized. The Windows executable is unsigned.

## Connect YouTube Music

1. Open **Sign in** in Bloody Music. Select **Open extension folder**.
2. In your default browser, open `chrome://extensions` (Chrome) or `edge://extensions` (Edge). Turn on **Developer mode**, choose **Load unpacked** and select that folder. Keep the folder in place.
3. Select **Connect** in Bloody Music. Confirm the prompt in the new YouTube Music tab only if the six characters match the ones in the app.
4. You can browse as a guest or sign in with Google in that tab. To sign up, choose **Create account** on Google's sign-in screen. Return to the app after signing in. Keep the paired tab open.

Search with Ctrl+L (Command+L on Mac), then press Enter. You can also paste a YouTube Music link. Select a card to open it, use the bottom bar for playback, or open the queue with Ctrl+J (Command+J on Mac). Some browser sessions require starting playback in the tab first.

**Account → Disconnect** clears the app's session and restores the sample library. The browser stays signed in. Connect again after restarting the app or closing the paired tab. The extension only needs installing once.

### What the connection shares

The extension reads the account label, visible shelves, sidebar, queue, thumbnails and playback state from the paired tab. It sends these over an authenticated local connection to the app. It has no permission to read cookies. The app keeps this data in memory. Passwords, audio and Google sign-in stay in your browser.

Only items loaded by YouTube Music are available. Open **Your library** to populate more entries. The desktop shows up to 80 sidebar items, 80 queue entries and 10 shelves of up to 30 cards per update. Site changes can affect which links and controls work. The extension currently targets Chrome and Edge.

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
