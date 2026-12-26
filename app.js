import * as drive from "./drive.js";
import { clientId } from "./config.js";
import { find, fileOf, lines, preview, read, safeUrl, sameId, stillWaiting, withWaiting } from "./notes.js";

const $ = id => document.getElementById(id), step = 100, checkEvery = 30_000;
const saved = {   // on this phone only
  get: (key, otherwise) => JSON.parse(localStorage.getItem("aloka." + key) ?? "null") ?? otherwise,
  set: (key, value) => value === null ? localStorage.removeItem("aloka." + key) : localStorage.setItem("aloka." + key, JSON.stringify(value)),
};
let data = null, waiting = saved.get("waiting", []), place = saved.get("place", null), shown = step, busy = false, problem = "";
let imageFolder = null, imageUrls = [], checking = false, noteShown = "", foundCount = 0;

// ─── The list ─────────────────────────────────────────────────────────────

const day = time => new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const moment = time => new Date(time).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const all = () => withWaiting(data?.notes ?? [], waiting);

function make(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;   // never as HTML: a note can hold anything
  return element;
}

const paint = (element, color) => { element.style.backgroundColor = /^#[0-9a-f]{6}$/i.test(color ?? "") ? color : ""; };
const facts = n => [n.waiting, n.pinned && "Pinned", day(n.modified), ...n.tags].filter(Boolean).join(" · ");

function showList() {
  const several = (data?.workspaces.length ?? 0) > 1;
  $("workspace").hidden = !several;
  if (several) {
    const chosen = saved.get("workspace", "");
    $("workspace").replaceChildren(new Option("All workspaces", ""), ...data.workspaces.map(w => new Option(w.name, w.id)));
    $("workspace").value = data.workspaces.some(w => w.id === chosen) ? chosen : "";
  }
  const found = find(all(), $("search").value, several ? $("workspace").value : "");
  $("cards").replaceChildren(...found.slice(0, shown).map(n => {
    const card = make("button", "card");
    card.type = "button";
    if (n.title) card.append(make("b", "", n.title));
    card.append(preview(n.body), make("small", "", facts(n)));
    paint(card, n.color);
    card.addEventListener("click", () => { location.hash = "note-" + n.id; });
    return card;
  }));
  $("more").hidden = found.length <= shown;
  foundCount = found.length;
  showStatus();
}

function showStatus() {
  $("refresh").disabled = busy;
  $("refresh").textContent = data || drive.signedIn() ? "Refresh" : "Sign in";
  $("forget").hidden = !data && waiting.length === 0;
  $("status").textContent = !clientId ? "This page is not set up yet: config.js has no client ID."
    : busy ? "Getting your notes…"
    : problem ? problem
    : !data ? "Sign in with the Google account that Aloka uses for its online backup."
    : $("search").value.trim() ? (foundCount === 1 ? "1 note" : `${foundCount} notes`)
    : `As Aloka saved them on ${moment(place.saved)}.` + (drive.signedIn() ? "" : " Tap Refresh to see newer changes.");
}

// ─── Google Drive ─────────────────────────────────────────────────────────

/** From a tap: signs in first when that is needed. */
async function refresh() {
  if (busy) return;
  busy = true;
  problem = "";
  showList();
  try {
    if (!drive.signedIn()) await drive.signIn();
    const computers = await drive.computers();
    if (computers.length === 0) {
      // Nothing was found, so what is on the phone stays.
      problem = "No notes of Aloka were found in this Google Drive. Turn on the online backup in the settings of Aloka, and use the same Google account here.";
      return;
    }
    const chosen = computers.find(c => c.folder === place?.folder) ?? computers[0];
    await send(chosen.folder);
    const json = await (await drive.download(chosen.file)).text();
    const fresh = read(json), files = (await drive.list(`'${chosen.folder}' in parents`)).map(f => f.name);
    if (chosen.folder !== place?.folder) imageFolder = null;
    data = fresh;
    place = chosen;
    waiting = stillWaiting(waiting, data.notes, files, chosen.saved);
    saved.set("place", place);
    saved.set("waiting", waiting);
    await (await caches.open("aloka-notes")).put("notes.json", new Response(json));
    $("computers").hidden = computers.length < 2;
    $("computer").replaceChildren(...computers.map(c => new Option(`${c.name}, ${moment(c.saved)}`, c.folder)));
    $("computer").value = chosen.folder;
  }
  catch (error) { problem = error.message; }
  finally {
    busy = false;
    showList();
    showNewText();
    if (!problem && waiting.some(w => !w.sent)) refresh();   // a note written meanwhile
  }
}

/** Without a tap: gets the notes when Aloka saved them again, for as long as the sign-in lasts. */
async function check() {
  if (document.hidden || busy || checking) return;
  if (!clientId || !data || !drive.signedIn()) return showStatus();
  checking = true;
  try { if (await drive.savedAt(place.file) !== place.saved && !busy) refresh(); }
  catch (error) {
    // A lost connection is not worth a message here: the next check comes soon.
    if (!drive.signedIn()) { problem = error.message; showStatus(); }
  }
  finally { checking = false; }
}

async function send(folder) {
  for (const note of waiting.filter(w => !w.sent)) {
    await drive.add(folder, fileOf(note));   // sent twice after a lost answer is fine: Aloka adds each id once
    note.sent = new Date().toISOString();
    saved.set("waiting", waiting);
  }
}

// ─── One note ─────────────────────────────────────────────────────────────

function showNote(note) {
  const paper = $("paper");
  noteShown = JSON.stringify(note);
  paper.replaceChildren();
  paint(paper, note.color);
  if (note.title) paper.append(make("h1", "", note.title));
  for (const line of lines(note.body)) {
    if (line.kind === "rule") { paper.append(make("hr")); continue; }
    const row = make("div", "line " + line.kind);
    row.append(...line.parts.map(showPart));
    paper.append(row);
  }
  paper.append(make("small", "", facts(note)));
}

/** Shows the open note again when it was changed, and leaves it alone otherwise, so the images do not load again. */
function showNewText() {
  if ($("note").hidden) return;
  const note = all().find(n => sameId(n.id, location.hash.slice(6)));
  if (!note) location.hash = "";   // deleted in Aloka
  else if (JSON.stringify(note) !== noteShown) showNote(note);
}

function showPart(part) {
  if (part.image) {
    const image = make("img");
    image.alt = "Image";
    loadImage(image, part.image);
    return image;
  }
  let element;
  const url = part.url && safeUrl(part.url);
  if (url) {
    element = make("a", "", part.text);
    element.href = url;
    element.target = "_blank";
    element.rel = "noopener noreferrer";
  }
  else if (part.note) {
    const target = all().find(n => sameId(n.id, part.note));
    element = make(target ? "button" : "span", target ? "link" : "", part.text);
    if (target) { element.type = "button"; element.addEventListener("click", () => { location.hash = "note-" + target.id; }); }
  }
  else element = make(part.code ? "code" : "span", "", part.text);
  if (part.bold) element.style.fontWeight = "700";
  if (part.italic) element.style.fontStyle = "italic";
  if (part.strike) element.style.textDecoration = "line-through";
  if (part.done) element.classList.add("done");
  return element;
}

async function loadImage(image, id) {
  const failed = text => image.replaceWith(make("small", "", text));
  const name = Object.entries(data?.images ?? {}).find(([key]) => sameId(key, id))?.[1]?.split("/").pop();
  if (!name) return failed("This image is not in the backup.");
  if (!drive.signedIn()) return failed("Tap Refresh in the list to see the image.");
  try {
    imageFolder ??= drive.list(`'${place.folder}' in parents and name='images'`).then(f => f[0]?.id);
    const file = (await drive.list(`'${await imageFolder}' in parents and name='${name.replace(/['\\]/g, "\\$&")}'`))[0];
    if (!file) return failed("This image is not in the backup.");
    const url = URL.createObjectURL(await (await drive.download(file.id)).blob());
    imageUrls.push(url);
    image.src = url;
  }
  catch (error) {
    imageFolder = null;
    failed(error.message);
  }
}

// ─── A new note ───────────────────────────────────────────────────────────

$("new").addEventListener("input", () => saved.set("draft", { title: $("title").value, text: $("text").value }));   // the phone can close the page at any time

$("new").addEventListener("submit", e => {
  e.preventDefault();
  const title = $("title").value.trim(), text = $("text").value.trim();
  if (title || text) {
    waiting = [{ id: crypto.randomUUID(), title, text, created: new Date().toISOString() }, ...waiting];
    saved.set("waiting", waiting);
    saved.set("draft", null);
  }
  location.replace("#");
  if (title || text) refresh();   // still within the tap, so Google can open its window
});

// ─── The page ─────────────────────────────────────────────────────────────

let scrolled = 0;
function route() {
  const hash = location.hash.slice(1);
  const note = hash.startsWith("note-") ? all().find(n => sameId(n.id, hash.slice(5))) : null;
  if (!$("list").hidden) scrolled = scrollY;
  $("list").hidden = !!note || hash === "new";
  $("note").hidden = !note;
  $("new").hidden = hash !== "new";
  imageUrls.forEach(URL.revokeObjectURL);
  imageUrls = [];
  if (note) showNote(note);
  if (hash === "new") {
    const draft = saved.get("draft", {});
    $("title").value = draft.title ?? "";
    $("text").value = draft.text ?? "";
    $("text").focus();
  }
  if ($("list").hidden) scrollTo(0, 0);
  else { showList(); scrollTo(0, scrolled); }
}

for (const back of document.querySelectorAll(".back"))
  back.addEventListener("click", () => { location.hash = ""; });
addEventListener("hashchange", route);
$("refresh").addEventListener("click", refresh);
$("search").addEventListener("input", () => { shown = step; showList(); });
$("workspace").addEventListener("change", () => { saved.set("workspace", $("workspace").value); shown = step; showList(); });
$("more").addEventListener("click", () => { shown += step; showList(); });
$("computer").addEventListener("change", () => {
  // Notes that were not sent yet then go to that computer too.
  place = { ...place, folder: $("computer").value };
  imageFolder = null;
  refresh();
});
$("forget").addEventListener("click", async () => {
  const unsent = waiting.some(w => !w.sent);
  if (!confirm((unsent ? "Some notes were not sent to Aloka yet and will be lost. " : "") + "Remove the notes from this phone? They stay in Google Drive and on your computer.")) return;
  drive.forgetAccess();
  for (const key of Object.keys(localStorage)) if (key.startsWith("aloka.")) localStorage.removeItem(key);
  await caches.delete("aloka-notes");
  data = place = null;
  waiting = [];
  problem = "";
  $("search").value = "";
  $("computers").hidden = true;
  showList();
});

try {
  const kept = await (await caches.open("aloka-notes")).match("notes.json");
  if (kept && place) data = read(await kept.text());
}
catch (error) { problem = error.message; }
route();
if (clientId && drive.signedIn()) refresh();
setInterval(check, checkEvery);
document.addEventListener("visibilitychange", check);
addEventListener("online", check);
navigator.serviceWorker?.register("sw.js").catch(() => { /* the page then only opens with a connection */ });
