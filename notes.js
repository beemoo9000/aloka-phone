// What the page does with the notes, without the page itself, Google or the browser.

// ─── Reading notes.json ───────────────────────────────────────────────────

/** The notes as Aloka saved them, or an error that can be shown. */
export function read(json) {
  let data;
  try { data = JSON.parse(json); } catch { /* answered below */ }
  if (!Array.isArray(data?.notes) || typeof data.format !== "number") throw new Error("The notes in Google Drive could not be read.");
  if (data.format !== 1) throw new Error("Aloka on your computer is newer than this page. The page has to be updated.");
  const tags = new Map((data.tags ?? []).map(t => [t.id, t.name]));
  return {
    workspaces: data.workspaces ?? [],
    images: data.images ?? {},
    notes: data.notes.map(n => ({ ...n, title: n.title ?? "", body: n.body ?? "", tags: (n.tags ?? []).map(id => tags.get(id)).filter(Boolean) })),
  };
}

const plainId = id => String(id).replaceAll("-", "").toLowerCase();
/** Aloka writes ids with dashes in notes.json and without them inside the text. */
export const sameId = (a, b) => plainId(a) === plainId(b);

/** The notes that wait on this phone or in Google Drive, before those that Aloka has. */
export function withWaiting(notes, waiting) {
  return [...waiting.filter(w => !notes.some(n => sameId(n.id, w.id)))
    .map(w => ({ id: w.id, title: w.title, body: w.text, color: "#CBF0F8", created: w.created, modified: w.created, tags: [], workspace: null, waiting: w.sent ? "Waiting for Aloka" : "Not sent yet" })), ...notes];
}

const fold = text => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Every word must be in the note. Accents and capitals do not count. Pinned notes first, then the newest. */
export function find(notes, typed, workspace) {
  const words = fold(typed).split(/\s+/).filter(Boolean);
  return notes
    .filter(n => !workspace || n.workspace === workspace || n.waiting)
    .filter(n => {
      if (words.length === 0) return true;
      const text = fold([n.title, plain(n.body), ...n.tags, ...(n.linkedPaths ?? [])].join("\n"));
      return words.every(w => text.includes(w));
    })
    .sort((a, b) => !!b.waiting - !!a.waiting || !!b.pinned - !!a.pinned || Date.parse(b.modified) - Date.parse(a.modified));
}

/** The file that Aloka looks for (PhoneNotes.cs reads it). */
export const fileOf = note => ({
  name: `phone-note ${note.id}.json`,
  content: JSON.stringify({ format: 1, id: note.id, title: note.title, text: note.text, created: note.created }),
});

/** What still waits after a refresh: not what Aloka has, nor what it took and the user deleted there since. */
export const stillWaiting = (waiting, notes, filesInDrive, notesSaved) => waiting.filter(w =>
  !notes.some(n => sameId(n.id, w.id))
  && (!w.sent || filesInDrive.includes(fileOf(w).name) || Date.parse(notesSaved) <= Date.parse(w.sent)));

// ─── Markdown, with the same rules as NoteMarkdown.cs ─────────────────────

const heading = /^(#{1,6}) +/, bullet = /^([ \t]*)([-*+•])( +)(?:(\[[ xX]\])( +|$))?/, number = /^([ \t]*)(\d{1,4})([.)]) +/,
  rule = /^ {0,3}(-{3,}|\*{3,}|_{3,})\s*$/, address = /(?:https?:\/\/|www\.)[^\s<>"]+/iy,
  link = /\[([^\[\]]+)\]\(((?:https?:\/\/|mailto:|www\.)[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)/iy,
  image = /!\[\]\(image:([0-9a-f]{32})\)/y, reference = /\[([^\[\]\r\n]+)\]\(note:([0-9a-f]{32})\)/y;
const isWord = c => c !== undefined && /[\p{L}\p{Nd}]/u.test(c);

function at(pattern, line, i) {
  pattern.lastIndex = i;
  return pattern.exec(line);
}

/** The lines of a note: { kind, parts }, and each part { text, bold, italic, strike, code, done, url, note, image }. */
export function lines(text) {
  const all = text.replace(/\r\n?/g, "\n").split("\n"), result = [];
  const fences = all.flatMap((l, i) => l.startsWith("```") ? [i] : []);
  const paired = Math.floor(fences.length / 2) * 2;
  let next = 0;
  all.forEach((line, i) => {
    if (next < paired && fences[next] === i) next++;
    else if (next % 2 === 1) result.push({ kind: "code", parts: [{ text: line }] });
    else result.push(readLine(line));
  });
  return result;
}

function readLine(line) {
  let m;
  if (rule.test(line)) return { kind: "rule", parts: [] };
  if ((m = heading.exec(line))) return { kind: "heading", parts: inline(line.slice(m[0].length)) };
  if ((m = bullet.exec(line))) {
    const done = m[4] !== undefined && m[4] !== "[ ]";
    return { kind: "bullet", parts: [{ text: m[1] + (m[4] ? (done ? "☑ " : "☐ ") : "• ") }, ...inline(line.slice(m[0].length), done ? { done } : {})] };
  }
  if ((m = number.exec(line))) return { kind: "number", parts: [{ text: m[0] }, ...inline(line.slice(m[0].length))] };
  if (line.startsWith(">")) return { kind: "quote", parts: inline(line.slice(line.startsWith("> ") ? 2 : 1)) };
  return { kind: "text", parts: inline(line) };
}

function inline(line, style = {}, from = 0, end = line.length, parts = []) {
  let start = from, i = from;
  const flush = () => { if (i > start) parts.push({ ...style, text: line.slice(start, i) }); };
  const add = (part, length) => { flush(); parts.push({ ...style, ...part }); start = i += length; };
  while (i < end) {
    const c = line[i];
    let m, close;
    if (c === "`" && (close = codeEnd(line, i, end)) > 0) add({ text: line.slice(i + 1, close), code: true }, close + 1 - i);
    else if (c === "!" && (m = at(image, line, i))) add({ text: "", image: m[1] }, m[0].length);
    else if (c === "[" && (m = at(reference, line, i))) add({ text: m[1], note: m[2] }, m[0].length);
    else if (c === "[" && (m = at(link, line, i)) && i + m[0].length <= end) add({ text: m[1], url: m[2] }, m[0].length);
    else if (/[hw]/i.test(c) && !isWord(line[i - 1]) && (m = at(address, line, i))) {
      const url = trimUrl(m[0].slice(0, end - i));
      add({ text: url, url }, url.length);
    }
    else if (c === "*" || c === "_" || c === "~") {
      const width = run(line, i, end), closing = closeOf(line, i, width, end);
      if (closing > 0) {
        flush();
        inline(line, { ...style, ...(c === "~" ? { strike: true } : { ...(width >= 2 && { bold: true }), ...(width !== 2 && { italic: true }) }) }, i + width, closing, parts);
        start = i = closing + width;
      }
      else i += width;
    }
    else i++;
  }
  flush();
  return parts;
}

function codeEnd(line, open, end) {
  const close = line.indexOf("`", open + 1);
  return close > open + 1 && close < end ? close : -1;
}

function run(line, i, end) {
  let n = 1;
  while (i + n < end && line[i + n] === line[i]) n++;
  return n;
}

function trimUrl(url) {
  const count = c => url.split(c).length;
  while (url && (".,;:!?'*_~".includes(url.at(-1)) || url.at(-1) === ")" && count(")") > count("("))) url = url.slice(0, -1);
  return url;
}

function closeOf(line, open, width, end) {
  const mark = line[open], from = open + width;
  if (mark === "~" ? width !== 2 : width > 3) return -1;
  if (from >= end || !(isWord(line[from]) || line[from] > "\x7f" && !/\s/.test(line[from]) || "*_~`[(\"'$€#@&+-".includes(line[from]))) return -1;
  const before = open === 0 ? " " : line[open - 1];
  if (before === "\\" || before === "/") return -1;
  const inside = isWord(before), wordMarks = width === 2 && mark !== "_";
  if (inside && !wordMarks) return -1;
  for (let i = from; i < end;) {
    let code;
    if (line[i] === "`" && (code = codeEnd(line, i, end)) > 0) { i = code + 1; continue; }
    if (line[i] !== mark) { i++; continue; }
    const n = run(line, i, end), next = line[i + n] ?? " ";
    if ((n === width || n === 3 && mark !== "~") && !/\s/.test(line[i - 1]) && next !== "/"
        && (!(inside || isWord(next)) || wordMarks && !/[ \t]/.test(line.slice(from, i)))) return i + n - width;
    i += n;
  }
  return -1;
}

/** The text without formatting characters. */
export const plain = text => lines(text).map(l => l.parts.map(p => p.text).join("")).join("\n");

/** The start of a note for its card. */
export function preview(body) {
  const text = plain(body).split("\n").filter(l => l.trim()).slice(0, 6).join("\n");
  return text.length > 200 ? text.slice(0, 200).trimEnd() + "…" : text || (/!\[\]\(image:/.test(body) ? "Image" : "");
}

/** Only addresses that are safe to open. */
export function safeUrl(url) {
  const full = /^www\./i.test(url) ? "https://" + url : url;
  return /^(https?:\/\/|mailto:)/i.test(full) ? full : null;
}
