"use client";

import { useState } from "react";
import type { Platform } from "./platforms";

export function DownloadLink({
  file,
  help,
  children,
}: {
  file: string;
  help: Platform["help"];
  children: React.ReactNode;
}) {
  return (
    <a className="download" href={file} onClick={() => document.getElementById(help)?.showPopover()}>
      {children}
      <span className="drips" aria-hidden>
        <i />
        <i />
        <i />
        <i />
      </span>
    </a>
  );
}

export function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    if (window.isSecureContext) {
      await navigator.clipboard.writeText(command);
    } else {
      // Browsers only offer the clipboard on https and localhost.
      const field = document.createElement("textarea");
      field.value = command;
      document.body.append(field);
      field.select();
      document.execCommand("copy");
      field.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  return (
    <button type="button" className="command" onClick={copy} aria-label={`Copy command: ${command}`}>
      <code>{command}</code>
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}
