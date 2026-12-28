<p align="center">
  <img src="docs/hero.webp" width="100%" alt="EARBLEED, in huge letters of dripping blood. A grinning drop of blood in headphones nods along underneath.">
</p>

<p align="center"><b>A music player for people who aren't scared of the dark.</b></p>

<details>
<summary><b>Open it. If you dare.</b></summary>
<br>
<img src="docs/corridor.webp" width="100%" alt="A black corridor. Red light thumps around a closed door, and blood creeps out from under it.">

Something behind that door has a beat.

<details>
<summary><b>Go in</b></summary>
<br>
<img src="docs/eyes.webp" width="100%" alt="Two huge slanted eyes in the dark, much too close. Then the fangs.">

Don't move. It's listening to something.

<details>
<summary><b>Turn around</b></summary>
<br>
<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/tour-light.webp">
  <img src="docs/tour.webp" width="100%" alt="An almost empty window: a short list of playlists, one cover and one thin red line. A song starts to play.">
</picture>

Oh. It's just your music, and nothing else.

That's the whole trick. **The scariest name in music, on the calmest app you'll ever use.**

</details>
</details>
</details>

Earbleed plays your YouTube Music library in a small, fast, native app for macOS, Windows and Linux. One list, one cover, one red line.

## Let it in

**macOS and Linux**

```sh
curl -fsSL https://raw.githubusercontent.com/vkpdeveloper/earbleed/main/install.sh | sh
```

**Windows,** in PowerShell

```powershell
irm https://raw.githubusercontent.com/vkpdeveloper/earbleed/main/install.ps1 | iex
```

On a Mac, Earbleed tells you when there is a new version and installs it for you. On Windows and Linux, run the same command again to update. You stay signed in either way.

<details>
<summary>What you need, and what the script does</summary>

- **macOS 15 or later,** on Apple silicon or Intel.
- **Windows 10 or later,** x64. The script also downloads [mpv](https://mpv.io/installation/)'s library, which plays the music.
- **Linux x64** with glibc 2.38 or later, such as Ubuntu 24.04, Debian 13 or Fedora 39, and a Vulkan driver. If a system library is missing, the script installs it with `apt`, `dnf` or `pacman` and may ask for your password.
- **To sign in:** Google Chrome, Microsoft Edge, Brave or Chromium.

You can also download the packages from [Releases](https://github.com/vkpdeveloper/earbleed/releases/latest). On Windows, put `libmpv-2.dll` next to `Earbleed.exe`.

These are early builds. The Mac app isn't notarized and the Windows app isn't signed.

</details>

## Pick your entrance

Sign in with Google once. The button turns into your picture and throws itself into the app. There are four ways that can go, and you never know which one you'll get.

<details name="entrance">
<summary><b>Jump off a bridge</b></summary>
<br>
<img src="docs/in-bungee.webp" width="100%" alt="The sign-in button becomes a portrait that drops on a red bungee cord and swings into its corner.">
</details>

<details name="entrance">
<summary><b>Bounce off the floor</b></summary>
<br>
<img src="docs/in-trampoline.webp" width="100%" alt="The portrait falls onto the bottom line, which bends like a trampoline and throws it back up.">
</details>

<details name="entrance">
<summary><b>Take the slide</b></summary>
<br>
<img src="docs/in-slide.webp" width="100%" alt="The portrait rides a long curved slide that turns red behind it.">
</details>

<details name="entrance">
<summary><b>Flip a coin</b></summary>
<br>
<img src="docs/in-flip.webp" width="100%" alt="The portrait spins like a coin while the list of playlists swings into place.">
</details>

## Just start typing

There's no search box to find. Type anywhere and the songs are there.

<img src="docs/search.webp" width="100%" alt="Typing the letters v and e. The list fills with matching songs and artists as the cover changes.">

## Sing along

Press <kbd>Tab</kbd> for the lyrics. They keep up with the song.

<img src="docs/lyrics.webp" width="100%" alt="Lyrics moving up line by line next to a large cover, with the current line in white.">

## See what you're made of

Open your profile and your history reads like a page in a book. Press your picture, and it's rebuilt from the covers of everything you played.

<img src="docs/profile.webp" width="100%" alt="A profile page with recent songs in large type. The portrait then falls apart and returns as a mosaic of album covers.">

## Keep your hands on the keys

| Press | To |
| --- | --- |
| Any letter | Search |
| <kbd>↑</kbd> <kbd>↓</kbd> | Move |
| <kbd>Enter</kbd> | Open or play |
| <kbd>Space</kbd> | Play or pause |
| <kbd>Tab</kbd> | Songs, lyrics, queue |
| <kbd>?</kbd> | See every key |

<details>
<summary>Every key</summary>

On Windows and Linux, use <kbd>Ctrl</kbd> instead of <kbd>Cmd</kbd>.

| Press | To |
| --- | --- |
| <kbd>Cmd</kbd> <kbd>L</kbd> | Search, or paste a YouTube Music link |
| <kbd>→</kbd> or right-click | Song actions |
| <kbd>←</kbd> or <kbd>Esc</kbd> | Back |
| <kbd>Shift</kbd> <kbd>→</kbd> | Next song |
| <kbd>Shift</kbd> <kbd>←</kbd> | Previous song |
| <kbd>[</kbd> <kbd>]</kbd> | Skip 10 seconds |
| <kbd>Shift</kbd> <kbd>↑</kbd> <kbd>↓</kbd> | Volume |
| <kbd>Cmd</kbd> <kbd>S</kbd> | Shuffle |
| <kbd>Cmd</kbd> <kbd>R</kbd> | Repeat |
| <kbd>Cmd</kbd> <kbd>,</kbd> | Profile |

</details>

Your keyboard's media keys work too, even when the window is hidden. On a Mac, Earbleed also lives in the menu bar, and closing the window keeps the music playing.

## Look under the bed

<details>
<summary><b>How it works, and where your login goes</b></summary>

Google sign-in happens in an ordinary browser window that nothing controls. When it closes, the app opens that profile once more without a window, reads its YouTube cookies and closes it. If YouTube refuses a saved login, the app visits YouTube Music once in that profile without a window to renew it. It never sees your password. The cookies are saved in your user data folder. On macOS they are encrypted with a key in your Keychain. On Windows and Linux they are a plain file in your user account, so treat that account as you would a signed-in browser.

A small Node.js helper runs next to the app. It asks YouTube Music for your pages with the same web endpoints that music.youtube.com uses, and keeps recent pages in memory. The app and the helper talk only on this device, with a new random key for each launch.

To play a song, the helper looks up its audio stream as a guest, without your account, and passes it to the app's player. It gets the start of a few songs ready before you press them, about 256 KB each: the one you rest on, and the ones before and after the playing song. After five seconds of playback, the app asks YouTube Music to add the song to your history. Open **History** on Home to see recent plays across devices. Songs with an age limit and songs that need a Premium account can't be played. Audio stays in memory and isn't saved to disk.

Your login is saved on this device, so the next launch goes straight to your music. If Google ends the session, the app asks you to sign in again. **Sign out** on your profile deletes the saved login and the browser profile from this device.

</details>

<details>
<summary><b>Is this allowed?</b></summary>

This is an unofficial client. It depends on endpoints that YouTube doesn't document and can break when they change. [YouTube's terms](https://www.youtube.com/static?template=terms) restrict automated access and playback outside YouTube's own players, so using it is at your own risk.

</details>

<details>
<summary><b>Build it yourself</b></summary>

Install [Blood 0.0.25](https://github.com/anomalyco/blood/releases/tag/v0.0.25) and [Node.js 24.24](https://nodejs.org/) or later. Packaged builds include the Node runtime. Run commands from the repository root so the app can find its fonts.

#### Windows x64

Install Visual Studio Build Tools with Desktop development with C++, a Windows SDK and LLVM with Clang 19 or newer and `lld-link`. Blood's [Windows support](https://github.com/anomalyco/blood/blob/v0.0.25/docs/windows-bootstrap.md) is experimental.

```powershell
blood pkg fetch
blood run earbleed.main
```

#### macOS 15 or newer

Install Xcode Command Line Tools 16.3 or newer. On Apple silicon, run the app directly.

```sh
. ./env.sh
blood pkg fetch
blood run earbleed.main
```

Blood ships an Apple silicon compiler and [cross-compiles for Intel](https://github.com/anomalyco/blood/blob/v0.0.25/docs/targets.md). To build for Intel on Apple silicon, run the following commands. Copy the binary to the same repository checkout on the Intel Mac and launch it from the repository root.

```sh
. ./env.sh
blood pkg fetch
mkdir -p out
blood build earbleed.main --target macos-x64 -o out/earbleed-intel
```

#### Linux x64

Install the development packages, a Vulkan driver and fonts. On Ubuntu 24.04, run the following command.

```sh
sudo apt install clang-19 lld-19 libwayland-dev libxcb1-dev libxcb-randr0-dev \
  libxkbcommon-dev libfreetype-dev libharfbuzz-dev libfontconfig-dev \
  mesa-vulkan-drivers fonts-noto-cjk fonts-noto-color-emoji libmpv2 unzip xdg-utils
```

Download [wgpu-linux-x86_64-release.zip](https://github.com/gfx-rs/wgpu-native/releases/download/v29.0.1.1/wgpu-linux-x86_64-release.zip). The setup script verifies the archive and installs the renderer under `/usr/local`.

```sh
tools/setup-linux "$HOME/Downloads/wgpu-linux-x86_64-release.zip"
. ./env.sh
blood pkg fetch
blood run earbleed.main
```

#### Check your changes

On Linux and macOS, source `env.sh` in each new shell first.

```sh
blood check
blood lint
blood test app/earbleed
node --test service/*.test.mjs
```

To draw the app with made-up music and without opening a window, pass a folder, a width, a height and the steps to take. `app/earbleed/pretend/shots.blood` lists the steps. Set `SHOT_SCALE` for double size.

```sh
blood run earbleed.shots.main -- /tmp 1200 720 home.png key.Down key.Enter wait.900 list.png
```

</details>

## Credits

Earbleed is written in [Blood](https://blood-lang.org/). Yes, really.

[YouTube Music GPUI](https://github.com/AksharP5/yt-music-gpui) is where the stream lookup and request signing come from. See [NOTICE](NOTICE) for attribution and licenses.

<details>
<summary>You read all the way down here. Alone?</summary>
<br>
<img src="docs/eyes.webp" width="100%" alt="The same two eyes. Still there.">

It never left.

</details>
