// The calls to Google. With the access "drive.file" this page sees only files that Aloka or the page made.
import { clientId } from "./config.js";

const scope = "https://www.googleapis.com/auth/drive.file", api = "https://www.googleapis.com";

export class DriveError extends Error {}

// Lasts an hour, and only while this tab is open.
let access = JSON.parse(sessionStorage.getItem("access") ?? "null");
export const signedIn = () => access !== null && access.until > Date.now();

export function forgetAccess() {
  access = null;
  sessionStorage.removeItem("access");
}

/**
 * Must be called directly in a tap, or the browser blocks the window of Google.
 * Never add a call to google.accounts.oauth2.revoke: it would also end the online backup of Aloka.
 */
export function signIn() {
  return new Promise((done, fail) => {
    if (!window.google?.accounts?.oauth2) {
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      document.head.append(script);
      return fail(new DriveError("Google could not be reached. Check the connection and try again."));
    }
    google.accounts.oauth2.initTokenClient({
      client_id: clientId, scope,
      callback: answer => {
        if (!answer.access_token || !google.accounts.oauth2.hasGrantedAllScopes(answer, scope))
          return fail(new DriveError("Without the access to the files of Aloka, this page cannot show your notes."));
        access = { token: answer.access_token, until: Date.now() + (Number(answer.expires_in) - 60) * 1000 };
        sessionStorage.setItem("access", JSON.stringify(access));
        done();
      },
      error_callback: error => fail(new DriveError(error.type === "popup_failed_to_open"
        ? "The browser blocked the sign-in window. Allow pop-ups for this page and try again."
        : "You are not signed in to Google.")),
    }).requestAccessToken({ prompt: "" });
  });
}

async function call(path, options = {}) {
  let response;
  try { response = await fetch(api + path, { ...options, cache: "no-store", headers: { ...options.headers, Authorization: "Bearer " + access?.token } }); }
  catch { throw new DriveError("There is no connection."); }
  if (response.status === 401) {
    forgetAccess();
    throw new DriveError("The sign-in has ended. Tap Refresh to sign in again.");
  }
  if (!response.ok) throw new DriveError(`Google Drive did not answer as expected (${response.status}). Try again later.`);
  return response;
}

export async function list(query) {
  const files = [];
  let page = "";
  do {
    const parameters = new URLSearchParams({ q: query + " and trashed=false", fields: "nextPageToken,files(id,name,parents,modifiedTime)", pageSize: "200", ...(page && { pageToken: page }) });
    const answer = await (await call("/drive/v3/files?" + parameters)).json();
    files.push(...answer.files);
    page = answer.nextPageToken;
  } while (page);
  return files;
}

export const about = async id => (await call(`/drive/v3/files/${id}?fields=id,name`)).json();
export const savedAt = async id => (await (await call(`/drive/v3/files/${id}?fields=modifiedTime`)).json()).modifiedTime;
export const download = id => call(`/drive/v3/files/${id}?alt=media`);

/** The notes.json of every computer, the newest first. Folders that are backed up can hold a notes.json too. */
export async function computers() {
  const found = [];
  for (const file of await list("name='notes.json'")) {
    if (!file.parents) continue;
    const folder = await about(file.parents[0]);
    if (/^Aloka( \(.+\))?$/.test(folder.name)) found.push({ file: file.id, folder: folder.id, name: folder.name, saved: file.modifiedTime });
  }
  return found.sort((a, b) => Date.parse(b.saved) - Date.parse(a.saved));
}

export async function add(folder, { name, content }) {
  const line = "aloka" + crypto.randomUUID();
  await call("/upload/drive/v3/files?uploadType=multipart&fields=id", {
    method: "POST",
    headers: { "Content-Type": `multipart/related; boundary=${line}` },
    body: `--${line}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [folder], mimeType: "application/json" })}\r\n`
      + `--${line}\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${line}--`,
  });
}
