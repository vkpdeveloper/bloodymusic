import type { Platform } from "./platforms";

function Sheet({
  id,
  title,
  children,
}: {
  id: Platform["help"];
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div id={id} popover="auto" className="help" role="dialog" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{title}</h2>
      {children}
      <button type="button" className="close" popoverTarget={id} popoverTargetAction="hide">
        Close
      </button>
    </div>
  );
}

export function Help() {
  return (
    <>
      <Sheet id="mac" title="Let it into your Mac">
        <ol>
          <li>Unzip it, move Earbleed to Applications and open it.</li>
          <li>Your Mac will say no. Press Done.</li>
          <li>
            In <b>Privacy &amp; Security</b>, scroll down to Security and press <b>Open Anyway</b>.
          </li>
        </ol>
        <a
          className="settings"
          href="x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Security"
        >
          Open Privacy &amp; Security
        </a>
        <p>You only do this once. The terminal command skips it.</p>
      </Sheet>
      <Sheet id="windows" title="Let it into your PC">
        <ol>
          <li>Unzip it.</li>
          <li>
            Get the newest <b>mpv-dev-x86_64</b> file from{" "}
            <a href="https://github.com/shinchiro/mpv-winbuild-cmake/releases/latest">mpv</a> and put
            its <b>libmpv-2.dll</b> next to Earbleed.exe. It plays the music.
          </li>
          <li>
            Open Earbleed. If Windows stops it, press <b>More info</b>, then <b>Run anyway</b>.
          </li>
        </ol>
        <p>The PowerShell command does the first two for you.</p>
      </Sheet>
      <Sheet id="linux" title="Let it into your Linux box">
        <ol>
          <li>Unpack it.</li>
          <li>
            Install <b>mpv</b> and a <b>Vulkan</b> driver with your package manager.
          </li>
          <li>
            Run <b>./earbleed</b> in the unpacked folder.
          </li>
        </ol>
        <p>The terminal command does all of it, except the driver for your graphics card.</p>
      </Sheet>
    </>
  );
}
