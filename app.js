// Calorie Counter: photo calorie counter (personal web app).
// Talks to the Claude API straight from the phone, using the user's own key.
import Anthropic from "./vendor/anthropic-sdk.js";
import { addMeal, deleteMeal, mealsForDay } from "./store.js";
import "./history.js";
import "./sync.js";

export const APP_VERSION = "2.0";
const VERSION_DATE = "30 Nov 2026";
const MODEL = "claude-opus-5-5";
const KEY_STORAGE = "plate.apiKey";
const TARGET_KEY = "plate.target";
const MAX_SIDE = 1568; // long edge sent to Claude; larger adds cost, not accuracy

const $ = (id) => document.getElementById(id);
const round = (n) => Math.round(n);
const fmt = (n) => round(n).toLocaleString();
const state = { photo: null, photoTime: null, items: [], note: "", mealType: null, abort: null, timer: null };

// ---------- Settings ----------
const getKey = () => localStorage.getItem(KEY_STORAGE) || "";
const getTarget = () => Number(localStorage.getItem(TARGET_KEY)) || 0;
const openSettings = () => { $("keyInput").value = getKey(); $("settingsDlg").showModal(); };
$("settingsBtn").addEventListener("click", openSettings);
$("keyCardBtn").onclick = () => { $("targetInput").value = getTarget() || ""; openSettings(); };
$("saveKeyBtn").addEventListener("click", () => {
  localStorage.setItem(KEY_STORAGE, $("keyInput").value.trim());
  setTimeout(renderHome, 0); // history.js saves the target in the same click
});

// ---------- Views ----------
function showMealView(on) {
  $("homeView").hidden = on;
  $("mealView").hidden = !on;
  $("tabbar").hidden = on;
  document.body.classList.toggle("meal-mode", on);
  window.scrollTo(0, 0);
}

// ---------- Photo capture ----------
for (const id of ["photoInput", "libraryInput"]) {
  $(id).addEventListener("change", (e) => handlePhoto(e.target, id));
}

async function handlePhoto(input, id) {
  const file = input.files && input.files[0];
  if (!file) return;
  if (!getKey()) { input.value = ""; openSettings(); return; }

  // Switch screens straight away so the tap always visibly does something.
  $("preview").removeAttribute("src");
  $("hintInput").value = "";
  showMealView(true);
  setPhase("loading");
  $("loadingTitle").textContent = "Preparing your photo…";
  $("loadingSub").textContent = "";

  try {
    state.photo = await shrinkToJpeg(file);
    // A photo picked from the library keeps its own time, if it looks plausible (last 14 days).
    const t = file.lastModified;
    state.photoTime = id === "libraryInput" && t && Date.now() - t < 14 * 864e5 && Date.now() - t > 60e3 ? t : Date.now();
    $("preview").src = "data:image/jpeg;base64," + state.photo;
    analyze();
  } catch (err) {
    console.error(err);
    $("errorText").textContent = "Couldn't open this photo. Try another one, or take a new photo.";
    $("errorRetryBtn").onclick = () => leaveMeal();
    $("errorRetryBtn").textContent = "Back";
    setPhase("error");
  } finally {
    input.value = ""; // allow picking the same photo again
  }
}

// Decode with an <img> first: on iPhone this handles HEIC and rotation reliably.
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ src: img, w: img.naturalWidth, h: img.naturalHeight, done: () => URL.revokeObjectURL(url) });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("decode failed")); };
    img.src = url;
  });
}

async function shrinkToJpeg(file) {
  let pic;
  try {
    pic = await loadImage(file);
  } catch {
    const bmp = await createImageBitmap(file);
    pic = { src: bmp, w: bmp.width, h: bmp.height, done: () => bmp.close?.() };
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(pic.w, pic.h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(pic.w * scale);
  canvas.height = Math.round(pic.h * scale);
  canvas.getContext("2d").drawImage(pic.src, 0, 0, canvas.width, canvas.height);
  pic.done();
  const data = canvas.toDataURL("image/jpeg", 0.88).split(",")[1];
  if (!data || data.length < 1000) throw new Error("empty image");
  return data;
}

// ---------- Analysis ----------
const SYSTEM = `You are a registered dietitian estimating the nutrition of a meal from one photo.
Work carefully, because the person relies on these numbers to track their intake.

For each distinct food or drink you can see:
- Name it specifically but briefly, in at most about 40 characters (e.g. "Grilled chicken thigh", not "meat"). Recognise regional and home-cooked dishes by their proper name. Put extra detail (ingredients, preparation, "skin on", "blended into the base") in the portion text, not the name.
- Estimate the portion weight in grams. Use visual scale cues: a standard dinner plate is about 26 cm across, a fork about 19 cm, a tablespoon about 15 ml. Consider depth and height, not only area.
- Account for things that are easy to miss: cooking oil and butter, sauces, dressings, sugar in drinks, bread on the side.
- Base calories and macros on standard nutrition references (USDA FoodData Central or equivalent) for that food as prepared.
- Rate your confidence: "high" if the food and portion are clear, "medium" if one of them is uncertain, "low" if both are.

If the person adds a note, trust it over what the photo suggests.
If the photo shows no food, return an empty items list and say so in the note.
Keep the note to one or two short sentences: the main source of uncertainty, or nothing to flag.`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["items", "note"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "portion", "grams", "calories", "protein_g", "carbs_g", "fat_g", "confidence"],
        properties: {
          name: { type: "string" },
          portion: { type: "string", description: "Plain-language portion plus any useful detail, e.g. '1 cup, cooked in butter', 'about half the plate'" },
          grams: { type: "number" },
          calories: { type: "number" },
          protein_g: { type: "number" },
          carbs_g: { type: "number" },
          fat_g: { type: "number" },
          confidence: { type: "string", enum: ["high", "medium", "low"] },
        },
      },
    },
    note: { type: "string" },
  },
};

function setPhase(phase) {
  // phase: "loading" | "error" | "review"
  $("loadingBox").hidden = phase !== "loading";
  $("photoFrame").classList.toggle("scanning", phase === "loading");
  $("errorBox").hidden = phase !== "error";
  $("reviewBox").hidden = phase !== "review";
  $("photoFrame").classList.toggle("compact", phase === "review");
  $("saveBar").hidden = phase !== "review";
}

async function analyze(hint = "") {
  setPhase("loading");
  $("loadingTitle").textContent = hint ? "Recounting with your note…" : "Looking at your plate…";
  const started = Date.now();
  clearInterval(state.timer);
  $("loadingSub").textContent = "Usually 20–40 seconds";
  state.timer = setInterval(() => {
    const s = Math.round((Date.now() - started) / 1000);
    $("loadingSub").textContent = s < 12 ? "Identifying the foods" : s < 25 ? "Estimating portions" : "Working out calories and macros";
  }, 1000);
  state.abort = new AbortController();

  try {
    const client = new Anthropic({ apiKey: getKey(), dangerouslyAllowBrowser: true });
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "high", format: { type: "json_schema", schema: SCHEMA } },
      system: SYSTEM,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: state.photo } },
          { type: "text", text: hint ? `Note from me: ${hint}` : "Estimate this meal." },
        ],
      }],
    }, { signal: state.abort.signal });

    if (response.stop_reason === "refusal") throw new Error("Claude declined to analyse this photo. Try another one.");
    if (response.stop_reason === "max_tokens") throw new Error("The answer was cut off. Please try again.");
    const data = JSON.parse(response.content.find((b) => b.type === "text")?.text);

    state.items = data.items;
    state.note = data.note;
    if (!state.items.length) throw new Error(data.note || "No food found in this photo.");
    showReview();
  } catch (err) {
    if (err instanceof Anthropic.APIUserAbortError || err?.name === "AbortError") return;
    $("errorText").textContent = friendlyError(err);
    $("errorRetryBtn").textContent = "Try again";
    $("errorRetryBtn").onclick = () => analyze(hint);
    setPhase("error");
  } finally {
    clearInterval(state.timer);
  }
}

function apiMessage(err) {
  return err?.error?.error?.message || err?.error?.message || "";
}

function friendlyError(err) {
  const detail = apiMessage(err);
  const tail = detail ? `\n\nDetails from Anthropic (${err.status}): ${detail}` : "";
  if (/credit balance/i.test(detail)) return "Your Anthropic account has no credit. Add credit under Billing in the Anthropic console." + tail;
  if (err instanceof Anthropic.AuthenticationError) return "The API key was not accepted. Open Settings, paste the full key again and tap Test key." + tail;
  if (err instanceof Anthropic.PermissionDeniedError) return "This API key isn't allowed to use this model." + tail;
  if (err instanceof Anthropic.NotFoundError) return "The model wasn't found for this key." + tail;
  if (err instanceof Anthropic.RateLimitError) return "Too many requests right now. Wait a minute and try again." + tail;
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach Claude. Check your internet connection.";
  if (err instanceof Anthropic.APIError) return `Claude returned an error (${err.status}).` + tail;
  return err?.message || "Something went wrong.";
}

// Settings: check the key without analysing a photo (no tokens used).
$("testKeyBtn").onclick = async () => {
  const key = $("keyInput").value.trim();
  const out = $("keyStatus");
  out.className = "key-status";
  if (!key) { out.textContent = "Paste your key first."; return; }
  if (!key.startsWith("sk-ant-")) { out.textContent = "That doesn't look like a full Anthropic key. It should start with sk-ant-"; out.classList.add("bad"); return; }
  if (key.includes("...") || key.includes("…")) { out.textContent = "This looks like the shortened key shown in the console list. You need the full key, which is only shown once when the key is created."; out.classList.add("bad"); return; }
  out.textContent = "Checking…";
  try {
    const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 0 });
    await client.models.retrieve(MODEL);
    out.textContent = `✓ Key works (${key.length} characters).`;
    out.classList.add("good");
  } catch (err) {
    out.textContent = friendlyError(err);
    out.classList.add("bad");
  }
};

// ---------- Review ----------
function guessMealType(time) {
  const h = new Date(time).getHours();
  return h < 11 ? "Breakfast" : h < 16 ? "Lunch" : h < 22 ? "Dinner" : "Snack";
}

function toLocalInput(t) {
  const d = new Date(t);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

function showReview() {
  $("mealTime").value = toLocalInput(state.photoTime);
  selectMealType(state.mealType || guessMealType(state.photoTime));
  $("resultNote").textContent = state.note;
  $("resultNote").hidden = !state.note;
  renderItems();
  setPhase("review");
}

function selectMealType(type) {
  state.mealType = type;
  document.querySelectorAll("#mealTypeChips button").forEach((b) => {
    b.classList.toggle("on", b.dataset.type === type);
    b.setAttribute("aria-checked", String(b.dataset.type === type));
  });
}
document.querySelectorAll("#mealTypeChips button").forEach((b) => { b.onclick = () => selectMealType(b.dataset.type); });
$("mealTime").onchange = () => { const t = new Date($("mealTime").value).getTime(); if (t) state.photoTime = t; };

function totals(items) {
  return items.reduce((t, it) => ({
    calories: t.calories + it.calories,
    protein_g: t.protein_g + it.protein_g,
    carbs_g: t.carbs_g + it.carbs_g,
    fat_g: t.fat_g + it.fat_g,
  }), { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 });
}

function renderItems() {
  const list = $("itemList");
  list.innerHTML = "";
  state.items.forEach((it, i) => {
    const li = document.createElement("li");
    li.className = "item";
    li.innerHTML = `
      <div class="item-head">
        <textarea class="item-name" rows="1" aria-label="Food" autocomplete="off" autocorrect="off" autocapitalize="sentences" spellcheck="false" enterkeyhint="done" data-1p-ignore data-lpignore="true"></textarea>
        <button class="x-btn" aria-label="Remove"><svg><use href="#i-close"/></svg></button>
      </div>
      <div class="item-meta"></div>
      <div class="item-foot">
        <div class="stepper" ${it.grams ? "" : "hidden"}>
          <button class="minus" aria-label="Less">−</button>
          <label><input type="number" inputmode="decimal" min="0" aria-label="Grams"> g</label>
          <button class="plus" aria-label="More">+</button>
        </div>
        <div class="item-kcal">${fmt(it.calories)} <small>kcal</small></div>
      </div>`;
    const name = li.querySelector(".item-name");
    name.value = it.name;
    const fit = () => { name.style.height = "auto"; name.style.height = name.scrollHeight + "px"; };
    name.oninput = fit;
    name.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); name.blur(); } };
    name.onchange = () => { it.name = name.value.replace(/\s*\n\s*/g, " ").trim(); };
    requestAnimationFrame(fit);
    const meta = li.querySelector(".item-meta");
    meta.textContent = `${it.portion} · P ${round(it.protein_g)} · C ${round(it.carbs_g)} · F ${round(it.fat_g)} g`;
    if (it.confidence === "low") {
      const tag = document.createElement("span");
      tag.className = "check-tag"; tag.textContent = "Check portion";
      meta.prepend(tag);
    }
    const grams = li.querySelector("input[type=number]");
    grams.value = round(it.grams);
    grams.onchange = () => scaleItem(it, Number(grams.value));
    li.querySelector(".minus").onclick = () => scaleItem(it, Math.max(5, round(it.grams * 0.9)));
    li.querySelector(".plus").onclick = () => scaleItem(it, round(it.grams * 1.1));
    li.querySelector(".x-btn").onclick = () => { state.items.splice(i, 1); renderItems(); };
    list.appendChild(li);
  });
  const t = totals(state.items);
  $("totalKcal").textContent = fmt(t.calories);
  $("totalMacros").textContent = `Protein ${round(t.protein_g)} g · Carbs ${round(t.carbs_g)} g · Fat ${round(t.fat_g)} g`;
  $("saveBtn").textContent = `Save · ${fmt(t.calories)} kcal`;
}

// Changing the weight scales calories and macros in proportion.
function scaleItem(it, grams) {
  if (!(grams > 0) || !it.grams) return;
  const f = grams / it.grams;
  for (const k of ["calories", "protein_g", "carbs_g", "fat_g"]) it[k] *= f;
  it.grams = grams;
  it.portion = `${round(grams)} g`;
  renderItems();
}

// Add a missed item: you give the food and amount, Claude fills in grams, calories and macros.
const ITEM_SCHEMA = SCHEMA.properties.items.items;
$("addItemBtn").onclick = () => {
  $("addItemForm").hidden = false;
  $("addItemBtn").hidden = true;
  $("addStatus").textContent = "";
  $("addFood").focus();
};
const closeAddForm = () => {
  $("addItemForm").reset();
  $("addItemForm").hidden = true;
  $("addItemBtn").hidden = false;
};
$("addCancelBtn").onclick = closeAddForm;

$("addItemForm").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("addFood").value.trim(), amount = $("addAmount").value.trim();
  if (!name || !amount) return;
  $("addSubmitBtn").disabled = true;
  $("addStatus").className = "add-status";
  $("addStatus").textContent = "Working out the calories…";
  try {
    const client = new Anthropic({ apiKey: getKey(), dangerouslyAllowBrowser: true });
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: ITEM_SCHEMA } },
      system: `You are a registered dietitian. Give the nutrition for one food at the amount the person states, using standard nutrition references (USDA FoodData Central or equivalent) for that food as usually prepared. Convert household measures to grams (e.g. 1 slice of bread ≈ 30 g, 1 tbsp oil ≈ 13.5 g, 1 glass ≈ 200 ml). Keep the person's own wording for the portion. The meal it belongs to contains: ${state.items.map((i) => i.name).join(", ") || "unknown"}.`,
      messages: [{ role: "user", content: `Food: ${name}
Amount: ${amount}` }],
    });
    if (response.stop_reason === "refusal") throw new Error("Claude couldn't estimate this item.");
    const item = JSON.parse(response.content.find((b) => b.type === "text")?.text);
    item.name = item.name || name;
    item.portion = amount;
    state.items.push(item);
    renderItems();
    closeAddForm();
  } catch (err) {
    $("addStatus").textContent = friendlyError(err);
    $("addStatus").classList.add("bad");
  } finally {
    $("addSubmitBtn").disabled = false;
  }
};

$("recountBtn").onclick = () => {
  const hint = $("hintInput").value.trim();
  if (!hint) { $("hintInput").focus(); return; }
  analyze(hint);
};

$("saveBtn").onclick = async () => {
  const t = totals(state.items);
  await addMeal({ time: state.photoTime, mealType: state.mealType, items: state.items, note: state.note, ...t });
  closeMeal();
};

function leaveMeal() {
  if (!$("reviewBox").hidden && !confirm("Discard this meal?")) return;
  state.abort?.abort();
  closeMeal();
}
$("discardBtn").onclick = leaveMeal;
$("backBtn").onclick = leaveMeal;

function closeMeal() {
  clearInterval(state.timer);
  closeAddForm();
  Object.assign(state, { photo: null, items: [], note: "", mealType: null });
  showMealView(false);
  renderHome();
}

// ---------- Home (today) ----------
async function renderHome() {
  $("keyCard").hidden = !!getKey();
  $("todayDate").textContent = new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });

  const meals = (await mealsForDay(new Date())).sort((a, b) => a.time - b.time);
  const t = totals(meals);
  const target = getTarget();
  const C = 2 * Math.PI * 52;
  const ring = $("ringFg");
  ring.style.strokeDasharray = C;

  $("eatenVal").textContent = fmt(t.calories);
  $("targetStat").hidden = !target;
  if (target) {
    const left = target - t.calories;
    $("targetVal").textContent = fmt(target);
    $("ringValue").textContent = fmt(Math.abs(left));
    $("ringLabel").textContent = left >= 0 ? "kcal left" : "kcal over";
    ring.style.strokeDashoffset = C * (1 - Math.min(1, t.calories / target));
    ring.classList.toggle("over", left < 0);
  } else {
    $("ringValue").textContent = fmt(t.calories);
    $("ringLabel").textContent = "kcal eaten";
    ring.style.strokeDashoffset = C * (t.calories ? 0 : 1);
    ring.classList.remove("over");
  }
  $("macroBars").innerHTML = [["Protein", t.protein_g], ["Carbs", t.carbs_g], ["Fat", t.fat_g]]
    .map(([k, v]) => `<div class="macro"><span>${k}</span><strong>${round(v)} g</strong></div>`).join("");

  const list = $("todayList");
  list.innerHTML = "";
  if (!meals.length) {
    list.innerHTML = '<li class="empty-meals">No meals yet today. Take a photo of your next plate.</li>';
    return;
  }
  for (const m of meals) {
    const li = document.createElement("li");
    const det = document.createElement("details");
    const time = new Date(m.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    det.innerHTML = `<summary>
        <div><div class="meal-type"></div><div class="meal-items"></div></div>
        <div class="meal-kcal">${fmt(m.calories)}<small> kcal</small></div>
      </summary>
      <ul class="meal-detail"></ul>
      <button class="text-btn danger">Delete meal</button>`;
    det.querySelector(".meal-type").textContent = `${m.mealType || "Meal"} · ${time}`;
    det.querySelector(".meal-items").textContent = m.items.map((i) => i.name).join(", ");
    const ul = det.querySelector(".meal-detail");
    for (const it of m.items) {
      const row = document.createElement("li");
      row.innerHTML = "<span></span><span></span>";
      row.children[0].textContent = it.name;
      row.children[1].textContent = `${fmt(it.calories)} kcal`;
      ul.appendChild(row);
    }
    det.querySelector(".danger").onclick = async () => {
      if (!confirm("Delete this meal?")) return;
      await deleteMeal(m.id);
      renderHome();
    };
    li.appendChild(det);
    list.appendChild(li);
  }
}

// Refresh "today" when the app comes back to the foreground (e.g. the next morning).
document.addEventListener("visibilitychange", () => { if (!document.hidden && $("mealView").hidden) renderHome(); });
document.querySelector('.tabbar button[data-tab="addTab"]').addEventListener("click", renderHome);

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");

// Version label in Settings, and a one-time notice after an update.
// Updates only replace the app's files; the key and meals in this phone's storage are never touched.
$("versionLabel").textContent = `Calorie Counter v${APP_VERSION} · ${VERSION_DATE}`;
const seen = localStorage.getItem("plate.version");
if (seen && seen !== APP_VERSION) toast(`Updated to v${APP_VERSION}`);
localStorage.setItem("plate.version", APP_VERSION);
// Ask the phone to keep this app's storage even when space is low.
navigator.storage?.persist?.();

window.addEventListener("plate:restored", () => { renderHome(); toast("Meals restored from your backup"); });

function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast"; t.textContent = msg; t.setAttribute("role", "status");
  document.body.appendChild(t);
  setTimeout(() => t.classList.add("out"), 2600);
  setTimeout(() => t.remove(), 3200);
}
renderHome();
