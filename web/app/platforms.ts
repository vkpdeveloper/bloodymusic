export const repo = "https://github.com/vkpdeveloper/earbleed";
const releases = `${repo}/releases/latest/download`;
const scripts = "https://raw.githubusercontent.com/vkpdeveloper/earbleed/main";
const unix = `curl -fsSL ${scripts}/install.sh | sh`;

// One Mac package runs on both kinds of Mac.
const macPackage = `${releases}/earbleed-macos-universal.zip`;

export const platforms = [
  { id: "apple-silicon", name: "Apple silicon", file: macPackage, command: unix, help: "mac" },
  { id: "intel-mac", name: "Intel Mac", file: macPackage, command: unix, help: "mac" },
  {
    id: "windows",
    name: "Windows",
    file: `${releases}/earbleed-windows-x64.zip`,
    command: `irm ${scripts}/install.ps1 | iex`,
    help: "windows",
  },
  {
    id: "linux",
    name: "Linux",
    file: `${releases}/earbleed-linux-x64.tar.gz`,
    command: unix,
    help: "linux",
  },
] as const;

export type Platform = (typeof platforms)[number];

export function detectPlatform(headers: Headers): Platform["id"] {
  const agent = headers.get("user-agent") ?? "";
  if (/Windows/.test(agent)) return "windows";
  if (/Linux|X11/.test(agent) && !/Android/.test(agent)) return "linux";
  return headers.get("sec-ch-ua-arch") === '"x86"' ? "intel-mac" : "apple-silicon";
}
