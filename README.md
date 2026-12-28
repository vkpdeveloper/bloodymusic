<img src="tools/icon/bloody-music.png" width="128" alt="">

# Bloody Music

A native YouTube Music desktop client built with [Blood](https://blood-lang.org/) for Windows, Linux and macOS on Apple silicon and Intel.

Sign in with Google once in your browser. After that, your library, Home feed, search and playlists load in the app and music plays inside it. The browser only opens a window when you need to sign in.

## Get the app

**macOS 15 or later, on Apple silicon or Intel, and Linux x64:**

```sh
curl -fsSL https://raw.githubusercontent.com/vkpdeveloper/bloodymusic/main/install.sh | sh
```

**Windows 10 or later, x64,** in PowerShell:

```powershell
irm https://raw.githubusercontent.com/vkpdeveloper/bloodymusic/main/install.ps1 | iex
```

Run the same command again to update. You stay signed in.

Linux needs glibc 2.38 or later, such as Ubuntu 24.04, Debian 13 or Fedora 39, and a Vulkan driver. If a system library is missing, the script installs it with `apt`, `dnf` or `pacman` and may ask for your password. On Windows, it also downloads [mpv](https://mpv.io/installation/)'s library, which plays the music.

You can also download the packages from [Releases](https://github.com/vkpdeveloper/bloodymusic/releases/latest). On Windows, put `libmpv-2.dll` next to `Bloody Music.exe`.

These are development builds. The Mac app uses an ad hoc signature and is not notarized. The Windows executable is unsigned.

## Sign in

You need Google Chrome, Microsoft Edge, Brave or Chromium for this step.

1. Choose **Sign in** in Bloody Music. The app checks its own browser profile, separate from the one you normally use.
2. If a window opens, sign in to YouTube Music with your Google account. Close that window if it stays open after you sign in.

Your login is saved on this device, so the next launch goes straight to your music. If Google ends the session, the app asks you to sign in again. Your picture at the bottom right opens your profile, where **Sign out** deletes the saved login and the browser profile from this device. Press the picture again to see your history as a wall of covers, or choose a day to follow its songs along the red line (Right, then Enter from a song).

## Use it

Once signed in, start typing to search, or paste a YouTube Music link. Move with the arrow keys, press Enter to open or play, and Esc to go back. Right-click a song, or press the right arrow on it, for its actions. Press Tab to go from the list to the lyrics and to what plays next. Drag the line at the bottom to seek.

Use media keys or your system's playback controls to see and control the current song, even when the window is hidden. On Linux this uses MPRIS on the session bus.

On macOS, click the song in the menu bar to search, seek, play a list or use its arrow to pick a song. Closing the window keeps music playing, so use the Dock or the menu bar to reopen it and Cmd+Q to quit.

Press `?` for every key. The theme follows your system until you choose one on your profile. Lyrics depend on what YouTube Music has for the song.

### How it works

Google sign-in happens in an ordinary browser window that nothing controls. When it closes, the app opens that profile once more without a window, reads its YouTube cookies and closes it. If YouTube refuses a saved login, the app visits YouTube Music once in that profile without a window to renew it. It never sees your password. The cookies are saved in your user data folder. On macOS they are encrypted with a key in your Keychain. On Windows and Linux they are a plain file in your user account, so treat that account as you would a signed-in browser.

A small Node.js helper runs next to the app. It asks YouTube Music for your pages with the same web endpoints that music.youtube.com uses, and keeps recent pages in memory. The app and the helper talk only on this device, with a new random key for each launch.

To play a song, the helper looks up its audio stream as a guest, without your account, and passes it to the app's player. It gets the start of a few songs ready before you press them, about 256 KB each: the one you rest on, and the ones before and after the playing song. After five seconds of playback, the app asks YouTube Music to add the song to your history. Open **History** on Home to see recent plays across devices. Songs with an age limit and songs that need a Premium account can't be played. Audio stays in memory and isn't saved to disk.

This is an unofficial client. It depends on endpoints that YouTube doesn't document and can break when they change. [YouTube's terms](https://www.youtube.com/static?template=terms) restrict automated access and playback outside YouTube's own players, so using it is at your own risk.

## Build from source

Install [Blood 0.0.25](https://github.com/anomalyco/blood/releases/tag/v0.0.25) and [Node.js 24.24](https://nodejs.org/) or later. Packaged builds include the Node runtime. Run commands from the repository root so the app can find its fonts.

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
  mesa-vulkan-drivers fonts-noto-cjk fonts-noto-color-emoji libmpv2 unzip xdg-utils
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

To draw the app with made-up music and without opening a window, pass a folder, a width, a height and the steps to take. `app/bloodymusic/pretend/shots.blood` lists the steps. Set `SHOT_SCALE` for double size.

```sh
blood run bloodymusic.shots.main -- /tmp 1200 720 home.png key.Down key.Enter wait.900 list.png
```

## Credits

[YouTube Music GPUI](https://github.com/AksharP5/yt-music-gpui) is where the stream lookup and request signing come from. See [NOTICE](NOTICE) for attribution and licenses.
