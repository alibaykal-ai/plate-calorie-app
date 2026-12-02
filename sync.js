// Automatic backup to a private GitHub repo (one JSON file), and restore from it.
// Needs a fine-grained GitHub token limited to that one repo with "Contents: read and write".
import { allMeals, addMeal } from "./store.js";

const TOKEN_KEY = "plate.ghToken";
const REPO_KEY = "plate.ghRepo";
const LAST_KEY = "plate.lastBackup";
const INCLUDE_KEY = "plate.backupApiKey";
const DEFAULT_REPO = "alibaykal-ai/calorie-counter-data";
const FILE = "calorie-counter-backup.json";

const $ = (id) => document.getElementById(id);
export const getToken = () => localStorage.getItem(TOKEN_KEY) || "";
const getRepo = () => localStorage.getItem(REPO_KEY) || DEFAULT_REPO;

// ---------- GitHub contents API ----------
async function gh(path, opts = {}) {
  const res = await fetch(`https://api.github.com/repos/${getRepo()}/contents/${path}`, {
    ...opts,
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${getToken()}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(opts.headers || {}),
    },
  });
  return res;
}

function ghError(res) {
  if (res.status === 401) return "The GitHub token was not accepted. Check it in Settings.";
  if (res.status === 403) return "The GitHub token can't write to the backup repo. It needs Contents: Read and write.";
  if (res.status === 404) return `Backup repo ${getRepo()} not found, or the token doesn't include it.`;
  return `GitHub returned an error (${res.status}).`;
}

const toB64 = (str) => { const bytes = new TextEncoder().encode(str); let bin = ""; for (const b of bytes) bin += String.fromCharCode(b); return btoa(bin); };

async function currentSha() {
  const res = await gh(FILE);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(ghError(res));
  return (await res.json()).sha;
}

async function snapshot() {
  const data = {
    app: "calorie-counter",
    version: 2,
    saved: new Date().toISOString(),
    target: Number(localStorage.getItem("plate.target")) || 0,
    proteinTarget: Number(localStorage.getItem("plate.proteinTarget")) || 0,
    carbsTarget: Number(localStorage.getItem("plate.carbsTarget")) || 0,
    fatTarget: Number(localStorage.getItem("plate.fatTarget")) || 0,
    meals: await allMeals(),
  };
  if (localStorage.getItem(INCLUDE_KEY) === "1") data.apiKey = localStorage.getItem("plate.apiKey") || "";
  return data;
}

let timer = null, running = false, again = false;

export async function backupNow() {
  if (!getToken()) return;
  if (running) { again = true; return; }
  running = true;
  setSyncStatus("Backing up…");
  try {
    const body = JSON.stringify(await snapshot(), null, 1);
    for (let attempt = 0; attempt < 2; attempt++) {
      const sha = await currentSha();
      const res = await gh(FILE, {
        method: "PUT",
        body: JSON.stringify({ message: `Backup ${new Date().toISOString()}`, content: toB64(body), ...(sha ? { sha } : {}) }),
      });
      if (res.ok) {
        localStorage.setItem(LAST_KEY, String(Date.now()));
        setSyncStatus();
        break;
      }
      if (res.status !== 409 && res.status !== 422) throw new Error(ghError(res));
    }
  } catch (err) {
    setSyncStatus(err.message || "Backup failed. It will try again on the next change.", true);
  } finally {
    running = false;
    if (again) { again = false; scheduleBackup(); }
  }
}

export function scheduleBackup() {
  if (!getToken()) return;
  clearTimeout(timer);
  timer = setTimeout(backupNow, 2000);
}

// Pull the backup and add any meals this phone doesn't have yet.
export async function restore({ quiet = false } = {}) {
  if (!getToken()) return 0;
  const res = await gh(FILE, { headers: { Accept: "application/vnd.github.raw+json" } });
  if (res.status === 404) { if (!quiet) setSyncStatus("No backup in the repo yet."); return 0; }
  if (!res.ok) throw new Error(ghError(res));
  const data = await res.json();
  const have = new Set((await allMeals()).map((m) => m.time));
  let added = 0;
  for (const m of data.meals || []) {
    if (have.has(m.time)) continue;
    const { id, ...rest } = m;
    await addMeal(rest); added++;
  }
  let settings = false;
  if (data.target && !localStorage.getItem("plate.target")) { localStorage.setItem("plate.target", String(data.target)); settings = true; }
  for (const k of ["proteinTarget", "carbsTarget", "fatTarget"]) {
    if (data[k] && !localStorage.getItem("plate." + k)) { localStorage.setItem("plate." + k, String(data[k])); settings = true; }
  }
  if (data.apiKey && !localStorage.getItem("plate.apiKey")) { localStorage.setItem("plate.apiKey", data.apiKey); settings = true; }
  if (added || settings) window.dispatchEvent(new Event("plate:restored"));
  return added;
}

// ---------- Settings UI ----------
function setSyncStatus(msg, bad = false) {
  const el = $("syncStatus");
  if (!el) return;
  if (!msg) {
    const last = Number(localStorage.getItem(LAST_KEY));
    msg = !getToken() ? "Off. Add a GitHub token to turn on automatic backup."
      : last ? `✓ Last backup ${new Date(last).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
      : "On. Waiting for the first backup.";
  }
  el.textContent = msg;
  el.className = "key-status" + (bad ? " bad" : msg.startsWith("✓") ? " good" : "");
}

$("settingsBtn").addEventListener("click", () => {
  $("ghTokenInput").value = getToken();
  $("ghRepoInput").value = getRepo();
  $("backupKeyChk").checked = localStorage.getItem(INCLUDE_KEY) === "1";
  setSyncStatus();
});

$("saveKeyBtn").addEventListener("click", () => {
  const before = getToken();
  localStorage.setItem(TOKEN_KEY, $("ghTokenInput").value.trim());
  localStorage.setItem(REPO_KEY, $("ghRepoInput").value.trim() || DEFAULT_REPO);
  localStorage.setItem(INCLUDE_KEY, $("backupKeyChk").checked ? "1" : "0");
  if (getToken() && getToken() !== before) firstConnect();
  else scheduleBackup(); // target or key setting may have changed
});

$("backupNowBtn").onclick = async () => {
  localStorage.setItem(TOKEN_KEY, $("ghTokenInput").value.trim());
  localStorage.setItem(REPO_KEY, $("ghRepoInput").value.trim() || DEFAULT_REPO);
  localStorage.setItem(INCLUDE_KEY, $("backupKeyChk").checked ? "1" : "0");
  if (!getToken()) { setSyncStatus("Paste your GitHub token first.", true); return; }
  try {
    await restore({ quiet: true });
    await backupNow();
  } catch (err) { setSyncStatus(err.message, true); }
};

// When a token is first added: bring in anything already in the repo, then back up.
async function firstConnect() {
  try {
    await restore({ quiet: true });
  } catch (err) { setSyncStatus(err.message, true); return; }
  backupNow();
}

window.addEventListener("plate:changed", scheduleBackup);

// On start: if this phone has no meals but a backup exists, restore it automatically.
(async () => {
  if (!getToken()) return;
  try {
    if ((await allMeals()).length === 0) {
      await restore({ quiet: true });
    }
  } catch { /* offline or token problem: shown in Settings on the next backup */ }
})();
