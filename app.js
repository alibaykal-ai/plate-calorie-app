// Calorie Counter: photo calorie counter (personal web app).
// Talks to the Claude API straight from the phone, using the user's own key.
import Anthropic from "./vendor/anthropic-sdk.js";
import { addMeal, deleteMeal, putMeal, mealsForDay, allMeals, appDay, DAY_START_HOUR } from "./store.js";
import "./history.js";
import "./sync.js";

export const APP_VERSION = "2.22";
const VERSION_DATE = "9 Dec 2026";
const MODEL = "claude-opus-5-5";
const KEY_STORAGE = "plate.apiKey";
const TARGET_KEY = "plate.target";
const MAX_SIDE = 1568; // long edge sent to Claude; larger adds cost, not accuracy

const $ = (id) => document.getElementById(id);
const round = (n) => Math.round(n);
const fmt = (n) => round(n).toLocaleString();
const state = { photo: null, thumb: null, text: "", photoTime: null, items: [], note: "", mealType: null, abort: null, timer: null, editId: null, base: null };
const PROTEIN_KEY = "plate.proteinTarget";
const HEALTH_KEY = "plate.healthShortcut";
const USAGE_KEY = "plate.usage";
const HEALTH_BTN_KEY = "plate.healthButtons"; // per-meal resend buttons, off by default to avoid double logging
const getProteinTarget = () => Number(localStorage.getItem(PROTEIN_KEY)) || 0;
const CARBS_KEY = "plate.carbsTarget", FAT_KEY = "plate.fatTarget";
const getGoal = (key) => Number(localStorage.getItem(key)) || 0;

// ---------- Settings ----------
const getKey = () => localStorage.getItem(KEY_STORAGE) || "";
const getTarget = () => Number(localStorage.getItem(TARGET_KEY)) || 0;
const openSettings = () => {
  $("keyInput").value = getKey();
  $("proteinInput").value = getProteinTarget() || "";
  $("carbsInput").value = getGoal(CARBS_KEY) || "";
  $("fatInput").value = getGoal(FAT_KEY) || "";
  $("healthChk").checked = !!localStorage.getItem(HEALTH_KEY);
  $("healthBtnChk").checked = localStorage.getItem(HEALTH_BTN_KEY) === "1";
  renderUsage();
  $("settingsDlg").showModal();
};
$("settingsBtn").addEventListener("click", openSettings);
$("keyCardBtn").onclick = () => { $("targetInput").value = getTarget() || ""; openSettings(); };
$("saveKeyBtn").addEventListener("click", () => {
  localStorage.setItem(KEY_STORAGE, $("keyInput").value.trim());
  localStorage.setItem(PROTEIN_KEY, String(Number($("proteinInput").value) || ""));
  localStorage.setItem(CARBS_KEY, String(Number($("carbsInput").value) || ""));
  localStorage.setItem(FAT_KEY, String(Number($("fatInput").value) || ""));
  if ($("healthChk").checked) localStorage.setItem(HEALTH_KEY, HEALTH_SHORTCUT); else localStorage.removeItem(HEALTH_KEY);
  localStorage.setItem(HEALTH_BTN_KEY, $("healthBtnChk").checked ? "1" : "");
  setTimeout(renderHome, 0); // history.js saves the target in the same click
});

// ---------- Views ----------
// mode: "photo" | "describe" | "edit" | "again"
function openMeal(mode) {
  state.mode = mode;
  $("mealTitle").textContent = mode === "edit" ? "Edit meal" : mode === "again" ? "Log again" : "New meal";
  $("photoFrame").hidden = mode !== "photo";
  $("describeBox").hidden = mode !== "describe";
  $("hintInput").value = "";
  $("favChk").checked = false;
  state.typeLocked = mode === "edit"; // a saved meal keeps its type unless you change it
  showMealView(true);
}

function showMealView(on) {
  $("homeView").hidden = on;
  $("mealView").hidden = !on;
  $("tabbar").hidden = on;
  document.body.classList.toggle("meal-mode", on);
  document.getElementById("scroller").scrollTo(0, 0);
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
  openMeal("photo");
  setPhase("loading");
  $("loadingTitle").textContent = "Preparing your photo…";
  $("loadingSub").textContent = "";

  try {
    ({ data: state.photo, thumb: state.thumb } = await shrinkToJpeg(file));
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
  // Small square thumbnail for the meal list (a few KB, so it fits in the backup).
  const T = 120, side = Math.min(pic.w, pic.h);
  const tc = document.createElement("canvas");
  tc.width = tc.height = T;
  tc.getContext("2d").drawImage(pic.src, (pic.w - side) / 2, (pic.h - side) / 2, side, side, 0, 0, T, T);
  pic.done();
  const data = canvas.toDataURL("image/jpeg", 0.88).split(",")[1];
  if (!data || data.length < 1000) throw new Error("empty image");
  return { data, thumb: tc.toDataURL("image/jpeg", 0.7) };
}

// ---------- Describe a meal (no photo) ----------
$("typeMealBtn").onclick = () => {
  if (!getKey()) { openSettings(); return; }
  Object.assign(state, { photo: null, thumb: null, text: "", items: [], note: "", mealType: null, editId: null, base: null, photoTime: Date.now() });
  openMeal("describe");
  setPhase("describe");
  $("describeInput").value = "";
  $("describeInput").focus();
};
$("describeBtn").onclick = () => {
  const text = $("describeInput").value.trim();
  if (!text) { $("describeInput").focus(); return; }
  state.text = text;
  state.photoTime = Date.now();
  $("describeBox").hidden = true;
  analyze();
};

// ---------- Analysis ----------
const SYSTEM = `You are a registered dietitian estimating the nutrition of a meal from one photo.
Work carefully, because the person relies on these numbers to track their intake.

For each distinct food or drink you can see:
- Name it specifically but briefly, in at most about 40 characters (e.g. "Grilled chicken thigh", not "meat"). Recognise regional and home-cooked dishes by their proper name. Put extra detail (ingredients, preparation, "skin on", "blended into the base") in the portion text, not the name.
- Estimate the portion weight in grams. Use visual scale cues: a standard dinner plate is about 26 cm across, a fork about 19 cm, a tablespoon about 15 ml. Consider depth and height, not only area.
- Account for things that are easy to miss: cooking oil and butter, sauces, dressings, sugar in drinks, bread on the side.
- Base calories and macros on standard nutrition references (USDA FoodData Central or equivalent) for that food as prepared.
- Rate your confidence: "high" if the food and portion are clear, "medium" if one of them is uncertain, "low" if both are.

Also choose the meal type. "Snack" is a small amount eaten on its own: a piece of fruit, a few nuts or seeds, a date, a spoon of honey, a yogurt bowl, a drink, whatever the time of day. "Breakfast", "Lunch" or "Dinner" is a main meal (for example eggs with bread and salad, or chicken with rice), chosen by the local time given: this person's first main meal is usually around 12:00-15:30 (Lunch) and the evening meal around 18:30-21:00 (Dinner). Anything eaten between midnight and 05:00 is a Snack.
If the person adds a note, trust it over what the photo suggests.
If the photo shows no food, return an empty items list and say so in the note.
Keep the note to one or two short sentences: the main source of uncertainty, or nothing to flag.`;

const TEXT_SYSTEM = `You are a registered dietitian estimating the nutrition of a meal from the person's own description (typed or dictated, so expect loose wording and speech-to-text slips).
Work carefully, because the person relies on these numbers to track their intake.

For each food or drink mentioned:
- Name it specifically but briefly, in at most about 40 characters. Put extra detail in the portion text, not the name.
- If an amount is given, use it, converting household measures to grams (1 slice of bread ≈ 30 g, 1 tbsp oil ≈ 13.5 g, 1 glass ≈ 200 ml). If not, assume a typical adult portion and say so in the portion text.
- Include what the description implies even if not listed separately, such as butter for "fried in butter" or sugar in "tea with 1 sugar".
- Base calories and macros on standard nutrition references (USDA FoodData Central or equivalent) for that food as prepared.
- Rate your confidence: "high" if food and amount are clear, "medium" if one is guessed, "low" if both are.

Also choose the meal type. "Snack" is a small amount eaten on its own: a piece of fruit, a few nuts or seeds, a date, a spoon of honey, a yogurt bowl, a drink, whatever the time of day. "Breakfast", "Lunch" or "Dinner" is a main meal (for example eggs with bread and salad, or chicken with rice), chosen by the local time given: this person's first main meal is usually around 12:00-15:30 (Lunch) and the evening meal around 18:30-21:00 (Dinner). Anything eaten between midnight and 05:00 is a Snack.
If the person adds a note, trust it.
If the text describes no food, return an empty items list and say so in the note.
Keep the note to one or two short sentences: the main source of uncertainty, or nothing to flag.`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["items", "note", "meal_type"],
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
    meal_type: { type: "string", enum: ["Breakfast", "Lunch", "Dinner", "Snack"] },
  },
};

function setPhase(phase) {
  // phase: "loading" | "error" | "review"
  // phase "describe" shows only the text box.
  $("loadingBox").hidden = phase !== "loading";
  $("photoFrame").classList.toggle("scanning", phase === "loading");
  $("errorBox").hidden = phase !== "error";
  $("reviewBox").hidden = phase !== "review";
  $("photoFrame").classList.toggle("compact", phase === "review");
  $("saveBar").hidden = phase !== "review";
}

async function analyze(hint = "") {
  setPhase("loading");
  $("loadingTitle").textContent = hint ? "Recounting with your note…" : state.photo ? "Looking at your plate…" : "Reading your meal…";
  const started = Date.now();
  clearInterval(state.timer);
  $("loadingSub").textContent = "Usually 20–40 seconds";
  state.timer = setInterval(() => {
    const s = Math.round((Date.now() - started) / 1000);
    $("loadingSub").textContent = s < 12 ? "Identifying the foods" : s < 25 ? "Estimating portions" : "Working out calories and macros";
  }, 1000);
  state.abort = new AbortController();

  try {
    // Without a photo (described, edited or logged again), Claude works from the text.
    const text = state.items.length ? state.items.map((i) => `${i.name} (${i.portion})`).join("; ") : state.text;
    const content = state.photo
      ? [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: state.photo } },
         { type: "text", text: `${whenLine()}\n\n${hint ? `Note from me: ${hint}` : "Estimate this meal."}` }]
      : [{ type: "text", text: `${whenLine()}\n\nWhat I ate: ${text}${hint ? `\n\nNote from me: ${hint}` : ""}` }];
    const client = new Anthropic({ apiKey: getKey(), dangerouslyAllowBrowser: true });
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "high", format: { type: "json_schema", schema: SCHEMA } },
      system: state.photo ? SYSTEM : TEXT_SYSTEM,
      messages: [{ role: "user", content }],
    }, { signal: state.abort.signal });
    recordUsage(response);

    if (response.stop_reason === "refusal") throw new Error("Claude declined to analyse this photo. Try another one.");
    if (response.stop_reason === "max_tokens") throw new Error("The answer was cut off. Please try again.");
    const data = JSON.parse(response.content.find((b) => b.type === "text")?.text);

    state.items = data.items;
    state.note = data.note;
    // Claude picks the meal type from what was eaten; a type you tapped yourself always wins.
    if (!state.typeLocked) state.mealType = data.meal_type || mealTypeFor(state.photoTime, totals(state.items).calories);
    if (!state.items.length) throw new Error(data.note || (state.photo ? "No food found in this photo." : "Couldn't find any food in that description."));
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
// Clock-only guess (used when Claude didn't choose): midnight to 5 am is a snack, not breakfast.
function guessMealType(time) {
  const h = new Date(time).getHours();
  return h < 5 ? "Snack" : h < 11 ? "Breakfast" : h < 16 ? "Lunch" : h < 22 ? "Dinner" : "Snack";
}
// Small amounts are snacks whatever the time.
const mealTypeFor = (time, kcal) => (kcal && kcal < 200 ? "Snack" : guessMealType(time));
const whenLine = () => `Eaten at ${new Date(state.photoTime || Date.now()).toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit" })} local time.`;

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
  $("errorRetryBtn").textContent = "Try again";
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
document.querySelectorAll("#mealTypeChips button").forEach((b) => { b.onclick = () => { state.typeLocked = true; selectMealType(b.dataset.type); }; });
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
        <button class="item-name" aria-label="Rename food"></button>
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
    name.textContent = it.name;
    name.onclick = () => renameItem(it);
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

// Text editing happens in small popups pinned to the top of the screen, so the keyboard never covers them.
function openTop(dlg, field) {
  dlg.showModal();
  field.focus();
  field.setSelectionRange?.(field.value.length, field.value.length);
}
for (const d of ["addDlg", "hintDlg", "nameDlg"]) {
  $(d).addEventListener("click", (e) => { if (e.target === $(d)) $(d).close(); }); // tap outside to cancel
}

// Rename a food.
let renaming = null;
function renameItem(it) {
  renaming = it;
  $("nameInput").value = it.name;
  openTop($("nameDlg"), $("nameInput"));
}
$("nameInput").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); $("nameForm").requestSubmit(); } };
$("nameForm").onsubmit = () => {
  const v = $("nameInput").value.replace(/\s*\n\s*/g, " ").trim();
  if (renaming && v) { renaming.name = v; renderItems(); }
  renaming = null;
};
$("nameCancelBtn").onclick = () => $("nameDlg").close();

// Add a missed item: you give the food and amount, Claude fills in grams, calories and macros.
const ITEM_SCHEMA = SCHEMA.properties.items.items;
$("addItemBtn").onclick = () => {
  $("addItemForm").reset();
  $("addStatus").textContent = "";
  openTop($("addDlg"), $("addFood"));
};
const closeAddForm = () => {
  $("addItemForm").reset();
  if ($("addDlg").open) $("addDlg").close();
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
    recordUsage(response);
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

// Recount with a detail the photo can't show.
$("recountOpenBtn").onclick = () => openTop($("hintDlg"), $("hintInput"));
$("hintCancelBtn").onclick = () => $("hintDlg").close();
$("hintForm").onsubmit = (e) => {
  const hint = $("hintInput").value.trim();
  if (!hint) { e.preventDefault(); $("hintInput").focus(); return; }
  analyze(hint);
};

$("saveBtn").onclick = async () => {
  const t = totals(state.items);
  const meal = { ...(state.base || {}), time: state.photoTime, mealType: state.mealType, items: state.items, note: state.note, fav: $("favChk").checked, ...t };
  if (state.thumb) meal.thumb = state.thumb;
  if (state.text) meal.text = state.text;
  const isNew = !state.editId;
  if (isNew) { delete meal.id; await addMeal(meal); } else await putMeal(meal);
  closeMeal();
  if (isNew) sendToHealth(meal);
  else toast("Meal updated");
};

function leaveMeal() {
  if (!$("reviewBox").hidden && !confirm(state.editId ? "Discard your changes?" : "Discard this meal?")) return;
  state.abort?.abort();
  closeMeal();
}
$("discardBtn").onclick = leaveMeal;
$("backBtn").onclick = leaveMeal;

function closeMeal() {
  clearInterval(state.timer);
  closeAddForm();
  Object.assign(state, { photo: null, thumb: null, text: "", items: [], note: "", mealType: null, editId: null, base: null });
  showMealView(false);
  renderHome();
}

// ---------- Edit a saved meal / log it again ----------
const copyItems = (items) => items.map((i) => ({ ...i }));

export function editMeal(m) {
  Object.assign(state, { photo: null, thumb: null, text: m.text || "", items: copyItems(m.items), note: m.note || "", mealType: m.mealType, editId: m.id, base: m, photoTime: m.time });
  openMeal("edit");
  $("favChk").checked = !!m.fav;
  showReview();
}

function logAgain(m) {
  const now = Date.now();
  Object.assign(state, { photo: null, thumb: m.thumb || null, text: m.text || "", items: copyItems(m.items), note: "", mealType: m.mealType === "Snack" ? "Snack" : mealTypeFor(now, m.calories), editId: null, base: null, photoTime: now });
  openMeal("again");
  showReview();
}

// "Send to Health" from the History tab.
window.addEventListener("plate:health", (e) => sendToHealth(e.detail));

// Opened from the History tab.
window.addEventListener("plate:edit", (e) => {
  document.querySelector('.tabbar button[data-tab="addTab"]').click();
  editMeal(e.detail);
});

// ---------- Favorites ----------
const mealTitle = (m) => m.items.map((i) => i.name).slice(0, 2).join(" + ") + (m.items.length > 2 ? ` +${m.items.length - 2}` : "");
const favKey = (m) => m.items.map((i) => i.name.toLowerCase()).sort().join("|");

// One entry per distinct favorite meal, with how often it was logged (including "Log again" copies)
// and the meal type it's most often eaten as.
async function loadFavorites() {
  const all = await allMeals();
  const favs = new Map();
  for (const m of all.filter((m) => m.fav).sort((a, b) => b.time - a.time)) {
    if (!favs.has(favKey(m))) favs.set(favKey(m), { meal: m, count: 0, last: 0, types: {} });
  }
  for (const m of all) {
    const f = favs.get(favKey(m));
    if (!f) continue;
    f.count++;
    f.last = Math.max(f.last, m.time);
    if (m.mealType) f.types[m.mealType] = (f.types[m.mealType] || 0) + 1;
  }
  for (const f of favs.values()) f.type = Object.entries(f.types).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
  return [...favs.values()];
}

// Most-used first; on Today, favorites usually eaten at this time of day come first.
const byUse = (a, b) => b.count - a.count || b.last - a.last;
function rankForNow(favs) {
  const now = guessMealType(Date.now());
  return [...favs].sort((a, b) => (b.type === now) - (a.type === now) || byUse(a, b));
}

function favRow(f, { editing = false, onRemoved } = {}) {
  const m = f.meal;
  const li = document.createElement("li");
  li.className = "fav-row";
  li.innerHTML = `
    <button class="fav-pick">
      ${m.thumb ? '<img class="thumb" alt="">' : '<span class="thumb thumb-none" aria-hidden="true">★</span>'}
      <span class="fav-text"><span class="fav-name"></span><span class="fav-meta"></span></span>
      <span class="fav-kcal">${fmt(m.calories)}<small> kcal</small></span>
    </button>
    ${editing ? '<button class="fav-remove" aria-label="Remove from favorites">Remove</button>' : '<span class="fav-plus" aria-hidden="true">+</span>'}`;
  if (m.thumb) li.querySelector("img").src = m.thumb;
  li.querySelector(".fav-name").textContent = mealTitle(m);
  li.querySelector(".fav-meta").textContent = [f.type, `logged ${f.count}×`].filter(Boolean).join(" · ");
  const pick = () => { if ($("favSheet").open) $("favSheet").close(); logAgain(m); };
  li.querySelector(".fav-pick").onclick = pick;
  li.querySelector(".fav-plus")?.addEventListener("click", pick);
  li.querySelector(".fav-remove")?.addEventListener("click", async () => {
    for (const x of (await allMeals()).filter((x) => x.fav && favKey(x) === favKey(m))) await putMeal({ ...x, fav: false });
    toast("Removed from favorites");
    onRemoved?.();
  });
  return li;
}

const FAV_TOP = 3;
async function renderFavorites() {
  const favs = await loadFavorites();
  $("favBox").hidden = !favs.length;
  const list = $("favList");
  list.innerHTML = "";
  for (const f of rankForNow(favs).slice(0, FAV_TOP)) list.appendChild(favRow(f));
  $("favAllBtn").hidden = favs.length <= FAV_TOP;
  $("favAllBtn").textContent = `See all ${favs.length}`;
}

// "See all" bottom sheet: search, meal filter, and Edit mode for removing favorites.
const sheet = { type: "", editing: false, seq: 0 };
async function renderFavSheet() {
  const seq = ++sheet.seq; // typing fast starts overlapping renders; only the latest one draws
  const q = $("favSearch").value.trim().toLowerCase();
  const loaded = await loadFavorites();
  if (seq !== sheet.seq) return;
  const favs = loaded
    .filter((f) => !sheet.type || f.type === sheet.type)
    .filter((f) => !q || f.meal.items.some((i) => i.name.toLowerCase().includes(q)))
    .sort(byUse);
  const list = $("favAll");
  list.innerHTML = "";
  for (const f of favs) list.appendChild(favRow(f, { editing: sheet.editing, onRemoved: () => { renderFavSheet(); renderFavorites(); } }));
  if (!favs.length) list.innerHTML = `<li class="fav-empty">${q || sheet.type ? "No favorites match." : "No favorites yet. Star a meal to add it here."}</li>`;
  $("favEditBtn").textContent = sheet.editing ? "Finish" : "Edit";
}
$("favAllBtn").onclick = () => {
  Object.assign(sheet, { type: "", editing: false });
  $("favSearch").value = "";
  document.querySelectorAll("#favFilter button").forEach((b) => b.classList.toggle("on", !b.dataset.type));
  renderFavSheet();
  $("favSheet").showModal();
  $("favAll").scrollTop = 0;
};
$("favDoneBtn").onclick = () => $("favSheet").close();
$("favEditBtn").onclick = () => { sheet.editing = !sheet.editing; renderFavSheet(); };
$("favSearch").oninput = renderFavSheet;
document.querySelectorAll("#favFilter button").forEach((b) => {
  b.onclick = () => {
    sheet.type = b.dataset.type;
    document.querySelectorAll("#favFilter button").forEach((x) => x.classList.toggle("on", x === b));
    renderFavSheet();
  };
});
// Tap above the sheet to close it.
$("favSheet").addEventListener("click", (e) => { if (e.target === $("favSheet")) $("favSheet").close(); });

// ---------- Apple Health (through an iPhone Shortcut) ----------
// A web app can't write to Apple Health, so after saving it hands the numbers to a Shortcut that does.
const HEALTH_SHORTCUT = "Calorie Counter to Health";
function sendToHealth(m) {
  const name = localStorage.getItem(HEALTH_KEY);
  if (!name) return;
  // "date" is the meal's own time as local "YYYY-MM-DD HH:MM", so the shortcut can log past meals at the right time.
  // Before 4 am counts toward the day before, so Health gets it at 23:59 that day.
  const t = new Date(m.time);
  if (t.getHours() < DAY_START_HOUR) { t.setDate(t.getDate() - 1); t.setHours(23, 59, 0, 0); }
  const date = toLocalInput(t.getTime()).replace("T", " ");
  const payload = JSON.stringify({ kcal: round(m.calories), protein: round(m.protein_g), carbs: round(m.carbs_g), fat: round(m.fat_g), meal: m.mealType || "Meal", date });
  location.href = `shortcuts://run-shortcut?name=${encodeURIComponent(name)}&input=text&text=${encodeURIComponent(payload)}`;
}

// ---------- API cost tracker ----------
// Estimated from the token counts Claude returns, at Claude Opus 5.5 prices ($4 in / $20 out per million tokens).
const PRICE_IN = 4 / 1e6, PRICE_OUT = 20 / 1e6;
const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const readUsage = () => { try { return JSON.parse(localStorage.getItem(USAGE_KEY)) || {}; } catch { return {}; } };
function recordUsage(response) {
  const u = response?.usage;
  if (!u) return;
  const cost = ((u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.05) * PRICE_IN + (u.output_tokens || 0) * PRICE_OUT;
  const all = readUsage();
  const k = monthKey();
  all[k] = { usd: (all[k]?.usd || 0) + cost, calls: (all[k]?.calls || 0) + 1 };
  localStorage.setItem(USAGE_KEY, JSON.stringify(all));
}
function renderUsage() {
  const all = readUsage();
  const now = new Date();
  const last = monthKey(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  const line = (u) => `$${(u?.usd || 0).toFixed(2)} (${u?.calls || 0} ${u?.calls === 1 ? "request" : "requests"})`;
  $("usageText").textContent = `This month: about ${line(all[monthKey()])}` + (all[last] ? `. Last month: ${line(all[last])}` : "") + ".";
}

// ---------- Home (today) ----------
async function renderHome() {
  $("keyCard").hidden = !!getKey();
  const now = appDay(Date.now()); // until 4 am, "Today" is still yesterday
  $("calDow").textContent = now.toLocaleDateString([], { weekday: "short" }).toUpperCase();
  $("calDay").textContent = now.getDate();
  $("todayDate").setAttribute("aria-label", now.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" }));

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
  // Macro goals: more than 10% over turns amber, more than 20% over turns red (protein too, at Ali's request).
  $("macroBars").innerHTML = [["Protein", t.protein_g, getProteinTarget(), true], ["Carbs", t.carbs_g, getGoal(CARBS_KEY), true], ["Fat", t.fat_g, getGoal(FAT_KEY), true]]
    .map(([k, v, goal, limit]) => goal
      ? `<div class="macro goal${limit && v > goal * 1.2 ? " over" : limit && v > goal * 1.1 ? " near" : ""}"><span>${k}</span><strong>${round(v)} g</strong><em class="of">of ${fmt(goal)} g</em><div class="pbar"><i style="width:${Math.min(100, (v / goal) * 100)}%"></i></div></div>`
      : `<div class="macro"><span>${k}</span><strong>${round(v)} g</strong></div>`).join("");
  renderFavorites();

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
        ${m.thumb ? '<img class="thumb" alt="">' : '<span class="thumb thumb-none" aria-hidden="true">✎</span>'}
        <div class="meal-main"><div class="meal-type"></div><div class="meal-items"></div><div class="meal-macros" aria-label="Protein ${round(m.protein_g || 0)} grams, carbs ${round(m.carbs_g || 0)} grams, fat ${round(m.fat_g || 0)} grams"><span><i class="sw sw-protein"></i>P ${round(m.protein_g || 0)} g</span><span><i class="sw sw-carbs"></i>C ${round(m.carbs_g || 0)} g</span><span><i class="sw sw-fat"></i>F ${round(m.fat_g || 0)} g</span></div></div>
        <div class="meal-kcal">${fmt(m.calories)}<small> kcal</small></div>
      </summary>
      <ul class="meal-detail"></ul>
      <div class="meal-actions">
        <button class="text-btn edit">Edit</button>
        <button class="text-btn again">Log again</button>
        <button class="text-btn fav-btn" aria-pressed="${!!m.fav}">${m.fav ? "★ Favorite" : "☆ Favorite"}</button>
        <button class="text-btn danger">Delete</button>
      </div>
      ${localStorage.getItem(HEALTH_KEY) && localStorage.getItem(HEALTH_BTN_KEY) === "1" ? '<button class="text-btn health-btn">♥ Send to Health</button>' : ""}`;
    det.querySelector(".health-btn")?.addEventListener("click", () => sendToHealth(m));
    if (m.thumb) det.querySelector("img.thumb").src = m.thumb;
    det.querySelector(".edit").onclick = () => editMeal(m);
    det.querySelector(".again").onclick = () => logAgain(m);
    det.querySelector(".fav-btn").onclick = async () => {
      await putMeal({ ...m, fav: !m.fav });
      toast(m.fav ? "Removed from favorites" : "Added to favorites");
      renderHome();
    };
    det.querySelector(".meal-type").textContent = `${m.fav ? "★ " : ""}${m.mealType || "Meal"} · ${time}`;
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

// iOS sometimes leaves the page nudged up after the keyboard or photo picker closes; put it back.
const unshift = () => { if (window.scrollY || document.documentElement.scrollTop) window.scrollTo(0, 0); };
document.addEventListener("focusout", () => setTimeout(unshift, 100));
window.visualViewport?.addEventListener("resize", () => setTimeout(unshift, 100));

// Keyboard: the page is pinned, so iOS can't scroll the field into view itself. Shrink the scroll area to
// the part of the screen above the keyboard and scroll the field being typed in into the middle of it.
function fitKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  const kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
  const open = kb > 80;
  document.documentElement.style.setProperty("--kb", open ? `${kb}px` : "0px");
  document.body.classList.toggle("kb-open", open);
  const el = document.activeElement;
  if (!open || !el?.matches?.("input, textarea") || !$("scroller").contains(el)) return;
  const sc = $("scroller"), r = el.getBoundingClientRect(), view = sc.getBoundingClientRect();
  const top = view.top + 12, bottom = view.bottom - 12;
  if (r.bottom > bottom || r.top < top) sc.scrollBy({ top: r.top - (top + (bottom - top) / 3), behavior: "smooth" });
}
window.visualViewport?.addEventListener("resize", () => requestAnimationFrame(fitKeyboard));
document.addEventListener("focusin", () => { setTimeout(fitKeyboard, 50); setTimeout(fitKeyboard, 350); });
window.addEventListener("pageshow", unshift);

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");

// ---------- "New version available" banner ----------
// The home-screen app can stay open in the background for days, so check the live app.js for a newer
// APP_VERSION when the app comes back to the foreground (and every 30 minutes while it's open).
const newer = (a, b) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
let lastCheck = 0;
async function checkForUpdate(force = false) {
  if (!force && Date.now() - lastCheck < 60e3) return;
  lastCheck = Date.now();
  try {
    const res = await fetch(`app.js?check=${Date.now()}`, { cache: "no-store" });
    const live = (await res.text()).match(/APP_VERSION = "([\d.]+)"/)?.[1];
    if (live && newer(live, APP_VERSION)) showUpdateBar(live);
  } catch { /* offline: try again later */ }
}
function showUpdateBar(v) {
  let bar = $("updateBar");
  if (!bar) {
    bar = document.createElement("button");
    bar.id = "updateBar";
    bar.className = "update-bar";
    document.body.appendChild(bar);
  }
  bar.innerHTML = `<span>Version ${v} is available</span><strong>Tap to update</strong>`;
  bar.onclick = async () => {
    bar.disabled = true;
    bar.querySelector("strong").textContent = "Updating…";
    try { await (await navigator.serviceWorker?.getRegistration())?.update(); } catch {}
    location.reload();
  };
}
setTimeout(() => checkForUpdate(true), 3000);
setInterval(() => { if (!document.hidden) checkForUpdate(true); }, 30 * 60e3);
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkForUpdate(); });

// Version label in Settings, and a one-time notice after an update.
// Updates only replace the app's files; the key and meals in this phone's storage are never touched.
$("versionLabel").textContent = `Calorie Counter v${APP_VERSION} · ${VERSION_DATE}`;
const seen = localStorage.getItem("plate.version");
if (seen && seen !== APP_VERSION) toast(`Updated to v${APP_VERSION}`);
localStorage.setItem("plate.version", APP_VERSION);
// Ask the phone to keep this app's storage even when space is low.
navigator.storage?.persist?.();

window.addEventListener("plate:restored", () => { renderHome(); toast("Restored from your backup"); });

function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast"; t.textContent = msg; t.setAttribute("role", "status");
  document.body.appendChild(t);
  setTimeout(() => t.classList.add("out"), 2600);
  setTimeout(() => t.remove(), 3200);
}
renderHome();
