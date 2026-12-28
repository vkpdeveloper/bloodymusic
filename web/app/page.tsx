import { headers } from "next/headers";
import { CopyCommand, DownloadLink } from "./download";
import { GitHubLink } from "./github";
import { Help } from "./help";
import { detectPlatform, platforms } from "./platforms";
import { Stage } from "./stage";

export default async function Home() {
  const detected = detectPlatform(await headers());

  return (
    <Stage>
      {/* The radios pick which platform shows, in CSS alone. */}
      <section className="downloads" aria-label="Download">
        <fieldset className="platforms">
          <legend className="sr-only">Your computer</legend>
          {platforms.map(({ id, name }) => (
            <label key={id}>
              <input type="radio" name="platform" value={id} defaultChecked={id === detected} />
              {name}
            </label>
          ))}
        </fieldset>
        {platforms.map(({ id, name, file, command, help }) => (
          <div key={id} className="platform" data-platform={id}>
            <DownloadLink file={file} help={help}>
              Download for {name}
            </DownloadLink>
            <div className="terminal">
              <CopyCommand command={command} />
              <button type="button" className="help-link" popoverTarget={help}>
                {help === "mac" ? "Mac won't open it?" : "How to install"}
              </button>
            </div>
          </div>
        ))}
      </section>
      <GitHubLink />
      <Help />
      <noscript>
        <style>{`.door, .skip, .sound { display: none !important }
          .film picture, .downloads, .github { visibility: visible !important; opacity: 1 !important }`}</style>
      </noscript>
    </Stage>
  );
}
