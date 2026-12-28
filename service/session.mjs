// The YouTube Music account: its cookies, how requests are signed, and the saved copy of both.
// Cookie values stay inside this module and are never logged.
import { execFile } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import { Readable, pipeline } from "node:stream";
import { createGunzip } from "node:zlib";

const ORIGIN = "https://music.youtube.com";
const TIMEOUT = 15000;
// Used until the first page has told us the current one.
const CLIENT_VERSION = "1.20261014.01.00";
const SYSTEMS = {
  darwin: "Macintosh; Intel Mac OS X 10_15_7", win32: "Windows NT 10.0; Win64; x64", linux: "X11; Linux x86_64",
};
const USER_AGENT = `Mozilla/5.0 (${SYSTEMS[process.platform] ?? SYSTEMS.linux}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36`;
const allowed = new Set(["/browse", "/search", "/next", "/music/get_search_suggestions",
  "/account/account_menu", "/guide", "/like/like", "/like/dislike", "/like/removelike"]);
// The phone app gets the times of lyrics, which the website never does.
const PHONE = { clientName: "ANDROID_MUSIC", clientVersion: "7.21.50" };
const signingCookies = ["__Secure-3PAPISID", "SAPISID"];

/** YouTube said this login is no longer valid. */
export class Rejected extends Error {}
/** YouTube could not be reached or could not answer. Says nothing about the login. */
export class Offline extends Error {}

// fetch() drops an idle connection after four seconds. This agent keeps it for the next click.
const agent = new https.Agent({ keepAlive: true });

function open(url, { method = "GET", headers, body, signal, retry = true }) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, { method, agent, signal, headers: { ...headers, "Accept-Encoding": "gzip" } }, answer => {
      const stream = answer.headers["content-encoding"] === "gzip" ? pipeline(answer, createGunzip(), () => {}) : answer;
      const received = new Headers();
      for (const [name, values] of Object.entries(answer.headersDistinct)) {
        for (const value of values) received.append(name, value);
      }
      // Playback statistics normally return 204, which cannot have a Response body.
      const empty = [204, 205, 304].includes(answer.statusCode);
      if (empty) stream.resume();
      resolve(new Response(empty ? null : Readable.toWeb(stream), { status: answer.statusCode, headers: received }));
    });
    request.on("error", error => {
      // The server may close an idle connection just as it is reused.
      if (retry && request.reusedSocket && error.code === "ECONNRESET") resolve(open(url, { method, headers, body, signal, retry: false }));
      else reject(error);
    });
    request.end(body);
  });
}

const failed = status => status >= 500 || status === 429 || status === 408;

/** The cookies a browser would send to music.youtube.com. */
export function musicCookies(cookies) {
  const now = Date.now() / 1000;
  return cookies.filter(({ name, value, domain, path = "/", expires = -1, partitionKey }) =>
    [".youtube.com", ".music.youtube.com", "music.youtube.com"].includes(domain) && path === "/" && !partitionKey
      && /^[\w!#$%&'*+.^`|~-]+$/.test(name) && /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*$/.test(value)
      && (expires <= 0 || expires > now),
  ).map(({ name, value, domain, expires = -1 }) => ({ name, value, domain, expires }));
}

const signingKey = cookies => signingCookies.map(name => cookies.find(cookie => cookie.name === name)?.value).find(Boolean);

export const hasAccount = cookies => !!signingKey(musicCookies(cookies));

export function authorization(cookies, seconds = Math.floor(Date.now() / 1000)) {
  const digest = createHash("sha1").update(`${seconds} ${signingKey(cookies)} ${ORIGIN}`).digest("hex");
  return `SAPISIDHASH ${seconds}_${digest}`;
}

/** Applies Set-Cookie headers. Returns the same array when nothing changed. */
export function mergeCookies(cookies, headers) {
  const jar = new Map(cookies.map(cookie => [`${cookie.domain} ${cookie.name}`, cookie]));
  let changed = false;
  for (const header of headers) {
    const [pair, ...attributes] = header.split(";").map(part => part.trim());
    const split = pair.indexOf("=");
    const values = Object.fromEntries(attributes.map(part => {
      const [key, ...value] = part.split("=");
      return [key.toLowerCase(), value.join("=")];
    }));
    const domain = values.domain ? "." + values.domain.replace(/^\./, "").toLowerCase() : "music.youtube.com";
    const age = Number.parseInt(values["max-age"], 10);
    const expires = Number.isNaN(age) ? Date.parse(values.expires) / 1000 || -1 : age > 0 ? Date.now() / 1000 + age : 1;
    const cookie = { name: pair.slice(0, split), value: pair.slice(split + 1), domain, path: values.path || "/", expires };
    const key = `${domain} ${cookie.name}`;
    const [valid] = split > 0 ? musicCookies([cookie]) : [];
    if (valid) {
      const old = jar.get(key);
      changed ||= old?.value !== valid.value || (valid.expires > 0 && old.expires !== valid.expires);
      jar.set(key, valid);
    } else if (expires > 0 && expires <= Date.now() / 1000) changed = jar.delete(key) || changed;
  }
  return changed ? [...jar.values()] : cookies;
}

// YouTube sends its settings early and spends another second on the rest of the page.
// Later ytcfg.set calls contain JavaScript, so read only the first and stop there.
export async function readConfig(body) {
  const decoder = new TextDecoder();
  let html = "";
  for await (const chunk of body) {
    html += decoder.decode(chunk, { stream: true });
    if (html.length > 4 * 1024 * 1024) break;
    const call = html.indexOf("ytcfg.set(");
    if (call < 0) continue;
    const start = html.indexOf("{", call);
    const end = start < 0 ? -1 : objectEnd(html, start);
    if (end > 0) return JSON.parse(html.slice(start, end));
  }
  throw new Error("YouTube Music sent no settings");
}

function objectEnd(text, start) {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === "\\") i++;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

export function accountConfig(page) {
  const [first, second] = typeof page.DATASYNC_ID === "string" ? page.DATASYNC_ID.split("||") : [];
  const index = String(page.SESSION_INDEX ?? "");
  const version = page.INNERTUBE_CLIENT_VERSION;
  if (page.LOGGED_IN === true && (!/^\d+$/.test(index) || !first || second === undefined)) {
    throw new Error("YouTube Music did not identify the account");
  }
  return {
    // A brand channel is listed before the Google account that owns it.
    ...(page.LOGGED_IN === true && { user: index, delegated: second ? first : "" }),
    version: /^[\d.]+$/.test(version) ? version : CLIENT_VERSION,
    visitor: typeof page.VISITOR_DATA === "string" ? page.VISITOR_DATA : "",
    country: /^[A-Z]{2}$/.test(page.GL) ? page.GL : "",
  };
}

function loggedOut(response) {
  const context = response.responseContext;
  return response.LOGGED_IN === false || context?.mainAppWebResponseContext?.loggedOut === true
    || (context?.serviceTrackingParams ?? []).some(service => service.params?.some(
      ({ key, value }) => (key === "logged_in" || key === "yt_li") && value === "0"));
}

/**
 * Requests to YouTube Music, as a guest or with an account's cookies.
 * `recover` reads the cookies again from the sign-in browser's profile.
 */
export class Session {
  #cookies;
  #config;
  #recover;
  #changed;
  #expired;
  #transport;
  #generation = 0;
  #renewed = false;
  #renewing;
  signed;
  expired = false;

  constructor({ cookies = [], config } = {}, { recover = async () => [], changed = () => {}, expired = () => {}, transport = open } = {}) {
    this.#cookies = musicCookies(cookies);
    this.#config = config ?? { version: CLIENT_VERSION, visitor: "", country: "" };
    this.#recover = recover;
    this.#changed = changed;
    this.#expired = expired;
    this.#transport = transport;
    this.signed = !!signingKey(this.#cookies);
  }

  get saved() { return { cookies: this.#cookies, config: this.#config }; }

  async #fetch(url, options) {
    const generation = this.#generation;
    let response;
    try {
      response = await this.#transport(url, { ...options, signal: AbortSignal.timeout(TIMEOUT) });
    } catch (error) {
      throw new Offline("Could not reach YouTube Music", { cause: error });
    }
    if (failed(response.status)) {
      await response.body?.cancel();
      throw new Offline("YouTube Music is busy");
    }
    // Keep rotated cookies, but never ones that belong to an answer refusing the login.
    const accept = () => {
      if (!this.signed || generation !== this.#generation) return;
      const cookies = mergeCookies(this.#cookies, response.headers.getSetCookie());
      if (cookies === this.#cookies || !signingKey(cookies)) return;
      this.#cookies = cookies;
      this.#changed();
    };
    return { response, accept };
  }

  #cookieHeader() {
    // Guests decline optional cookies. Without that, Europe gets a consent page instead.
    return this.signed ? this.#cookies.map(({ name, value }) => `${name}=${value}`).join("; ") : "SOCS=CAI";
  }

  // The startup page and the first API requests race. Either can be the first
  // to discover a refusal, and all must share the same visit to the browser.
  async resume() {
    const generation = this.#generation;
    try {
      await this.refresh();
    } catch (error) {
      if (!(error instanceof Rejected) || this.expired || generation !== this.#generation) return;
      await this.#renewOnce();
    }
  }

  /** Reads the current settings from the website. Throws Rejected when the account is signed out. */
  async refresh() {
    const generation = this.#generation;
    const { response, accept } = await this.#fetch(ORIGIN + "/", {
      headers: {
        Cookie: this.#cookieHeader(), "User-Agent": USER_AGENT, "Accept-Language": "en",
        ...(this.#config.delegated && { "X-Goog-AuthUser": this.#config.user, "X-Goog-PageId": this.#config.delegated }),
      },
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw response.status === 401 ? new Rejected() : new Error("YouTube Music did not open");
    }
    let page;
    try {
      page = await readConfig(response.body);
    } catch (error) {
      // A connection that breaks off mid-page is a network problem, not an answer.
      throw error instanceof SyntaxError || /settings/.test(error.message) ? error : new Offline("Lost the connection", { cause: error });
    }
    if (generation !== this.#generation || this.expired) return;
    if (this.signed && page.LOGGED_IN === false) throw new Rejected("Signed out");
    if (this.signed && page.LOGGED_IN !== true) throw new Error("Missing login status");
    this.#config = accountConfig(page);
    accept();
    this.#changed();
  }

  /** `phone` asks as the phone app and without the account. */
  async request(path, body = {}, { phone = false } = {}) {
    if (!allowed.has(path)) throw new Error("Unsupported request");
    if (phone) return this.#ask(path, body);
    let tried = false;
    for (;;) {
      if (this.expired) throw new Rejected("Signed out");
      await this.#renewing;
      const generation = this.#generation;
      try {
        return await this.#send(path, body);
      } catch (error) {
        if (!(error instanceof Rejected) || this.expired) throw error;
        // Another request may have renewed the login while this one was on its way.
        if (generation !== this.#generation) continue;
        if (tried) this.#expire();
        tried = true;
        await this.#renewOnce();
      }
    }
  }

  #expire() {
    if (!this.expired) {
      this.expired = true;
      this.#expired();
    }
    throw new Rejected("Signed out");
  }

  #renewOnce() {
    this.#renewing ??= this.#renew().finally(() => { this.#renewing = undefined; });
    return this.#renewing;
  }

  async #renew() {
    if (this.#renewed) this.#expire();
    let cookies;
    try {
      cookies = await this.#recover();
    } catch (error) {
      // An unread profile says nothing about the login. The app may be quitting, or the browser too slow.
      throw new Offline("Could not read the sign-in browser", { cause: error });
    }
    if (!hasAccount(cookies)) this.#expire();
    const previous = this.#cookies;
    this.#cookies = musicCookies(cookies);
    this.#generation++;
    try {
      await this.refresh();
      this.#renewed = true;
    } catch (error) {
      if (error instanceof Rejected) this.#expire();
      this.#cookies = previous;
      throw error;
    }
  }

  async #ask(path, body) {
    const { country } = this.#config;
    const { response } = await this.#fetch(`${ORIGIN}/youtubei/v1${path}?prettyPrint=false`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ ...body, context: { client: { ...PHONE, hl: "en", ...(country && { gl: country }) } } }),
    });
    const result = await response.json();
    if (result.error || !response.ok) throw new Error("Music request failed");
    return result;
  }

  // Obtain tracking from the signed-in web player. The guest stream belongs
  // to a different session. A refused report must never renew or end a login.
  async reportPlay(videoId, signal) {
    if (!this.signed || this.expired || !/^[\w-]{11}$/.test(videoId)) return;
    const generation = this.#generation;
    const data = await this.#send("/player", {
      videoId, playbackContext: { contentPlaybackContext: { html5Preference: "HTML5_PREF_WANTS" } },
    });
    if (data.videoDetails?.videoId && data.videoDetails.videoId !== videoId) return;
    if (signal.aborted || this.expired || generation !== this.#generation) return;
    const base = data.playbackTracking?.videostatsPlaybackUrl?.baseUrl;
    if (typeof base !== "string" || !URL.canParse(base)) return;
    const url = new URL(base);
    if (!["https://s.youtube.com", "https://www.youtube.com", ORIGIN].includes(url.origin)
        || url.username || url.password || url.pathname !== "/api/stats/playback") return;
    url.searchParams.set("ver", "2");
    url.searchParams.set("c", "WEB_REMIX");
    url.searchParams.set("cpn", randomBytes(12).toString("base64url"));
    const cookies = this.#cookies.filter(cookie => url.origin === ORIGIN || cookie.domain === ".youtube.com");
    const response = await this.#transport(url.href, {
      method: "GET", retry: false, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]),
      headers: {
        Cookie: cookies.map(({ name, value }) => `${name}=${value}`).join("; "),
        "User-Agent": USER_AGENT, Origin: ORIGIN, Referer: ORIGIN + "/",
      },
    });
    await response.body?.cancel();
  }

  async #send(path, body) {
    const generation = this.#generation;
    const { user, delegated, version, visitor, country } = this.#config;
    const { response, accept } = await this.#fetch(`${ORIGIN}/youtubei/v1${path}?prettyPrint=false`, {
      method: "POST",
      headers: {
        Cookie: this.#cookieHeader(), "User-Agent": USER_AGENT, "Content-Type": "application/json",
        Origin: ORIGIN, Referer: ORIGIN + "/", "X-YouTube-Client-Name": "67", "X-YouTube-Client-Version": version,
        // An account's cookies already name its visitor.
        ...(visitor && !this.signed && { "X-Goog-Visitor-Id": visitor }),
        ...(this.signed && { Authorization: authorization(this.#cookies), "X-Goog-AuthUser": user ?? "0", "X-Origin": ORIGIN }),
      },
      body: JSON.stringify({
        ...body,
        context: {
          client: {
            // The parsers read English text.
            clientName: "WEB_REMIX", clientVersion: version, hl: "en", ...(country && { gl: country }),
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, utcOffsetMinutes: -new Date().getTimezoneOffset(),
          },
          user: delegated ? { onBehalfOfUser: delegated } : {},
        },
      }),
    });
    let result;
    try {
      result = JSON.parse(await response.text());
    } catch (error) {
      if (this.signed && response.status === 401) throw new Rejected("Signed out");
      if (error instanceof SyntaxError) throw new Error("Unreadable answer from YouTube Music");
      throw new Offline("Lost the connection", { cause: error });
    }
    const code = result.error?.code ?? response.status;
    if (this.signed && (code === 401 || loggedOut(result))) throw new Rejected("Signed out");
    if (failed(code)) throw new Offline("YouTube Music is busy");
    if (result.error || !response.ok) throw new Error("Music request failed");
    if (path === "/player") return result;
    if (this.signed && generation === this.#generation) this.#renewed = false;
    if (!this.signed) this.#config.visitor ||= result.responseContext?.visitorData ?? "";
    accept();
    return result;
  }
}

const security = (args, input = "") => new Promise((resolve, reject) => {
  const child = execFile("/usr/bin/security", args, { timeout: 30000 }, (error, output) => {
    if (error) reject(error);
    else resolve(output.trim());
  });
  child.stdin.on("error", () => {}).end(input);
});

/** The key that encrypts the saved session, in the login Keychain. */
export function loginKeychain(service = "Bloody Music") {
  const item = ["-s", service, "-a", "session"];
  async function read() {
    const key = Buffer.from(await security(["find-generic-password", ...item, "-w"]), "hex");
    if (key.length !== 32) throw new Error("Unusable Keychain item");
    return key;
  }
  return {
    read,
    async create() {
      // The key goes through stdin. Arguments are visible to every process.
      await security(["-i"], `add-generic-password -U -s "${service}" -a session -w ${randomBytes(32).toString("hex")}\n`);
      return read();
    },
    async remove() { await security(["delete-generic-password", ...item]).catch(() => {}); },
  };
}

/** The saved session: a private file, encrypted when a keychain is given. */
export function openVault(file, keychain = process.platform === "darwin" ? loginKeychain() : undefined) {
  let key;
  let closed = false;
  let writing = Promise.resolve();

  async function write(session) {
    let text = JSON.stringify(session);
    if (keychain) {
      key ??= await keychain.read().catch(() => keychain.create());
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      text = JSON.stringify({ iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") });
    }
    if (closed) return;
    const temporary = `${file}.${randomUUID()}`;
    try {
      fs.writeFileSync(temporary, text, { flag: "wx", mode: 0o600, flush: true });
      fs.renameSync(temporary, file);
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      throw error;
    }
  }

  return {
    /** The saved session, or nothing when it is missing or unreadable. */
    async load() {
      try {
        const info = fs.lstatSync(file);
        if (!info.isFile() || (process.getuid && info.uid !== process.getuid())) return;
        let session = JSON.parse(fs.readFileSync(file, "utf8"));
        if (keychain) {
          key = await keychain.read();
          const [iv, tag, data] = [session.iv, session.tag, session.data].map(text => Buffer.from(text, "base64"));
          const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 }).setAuthTag(tag);
          session = JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8"));
        }
        return hasAccount(session.cookies) && session.config?.version ? session : undefined;
      } catch { /* Read the sign-in browser's profile instead. */ }
    },
    /** Saves in order. A failure only means the profile is read again next time. */
    save(session) {
      writing = writing.then(() => closed ? undefined : write(session)).catch(() => {});
      return writing;
    },
    async clear() {
      closed = true;
      await writing;
      fs.rmSync(file, { force: true });
      await keychain?.remove();
    },
  };
}
