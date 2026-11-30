// Plate: photo calorie counter (personal web app).
// Talks to the Claude API straight from the phone, using the user's own key.
import Anthropic from "./vendor/anthropic-sdk.js";
import { addMeal, mealsForDay } from "./store.js";
import "./history.js";

const MODEL = "claude-opus-5-5";
const KEY_STORAGE = "plate.apiKey";
const MAX_SIDE = 1568; // long edge sent to Claude; larger adds cost, not accuracy

const $ = (id) => document.getElementById(id);
const state = { photo: null, items: [], note: "" };

// ---------- Settings ----------
const getKey = () => localStorage.getItem(KEY_STORAGE) || "";
$("settingsBtn").onclick = () => { $("keyInput").value = getKey(); $("settingsDlg").showModal(); };
$("saveKeyBtn").onclick = () => {
  localStorage.setItem(KEY_STORAGE, $("keyInput").value.trim());
  updateAnalyzeBtn();
};

// ---------- Photo capture ----------
$("photoInput").onchange = $("libraryInput").onchange = async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  state.photo = await shrinkToJpeg(file);
  $("preview").src = "data:image/jpeg;base64," + state.photo;
  $("preview").hidden = false;
  $("photoHint").hidden = true;
  setStatus("");
  updateAnalyzeBtn();
};

function updateAnalyzeBtn() {
  $("analyzeBtn").disabled = !state.photo;
  if (state.photo && !getKey()) setStatus("Add your API key in Settings (⚙︎) first.");
}

async function shrinkToJpeg(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.88).split(",")[1];
}

// ---------- Analysis ----------
const SYSTEM = `You are a registered dietitian estimating the nutrition of a meal from one photo.
Work carefully, because the person relies on these numbers to track their intake.

For each distinct food or drink you can see:
- Name it specifically (e.g. "grilled chicken thigh, skin on", not "meat"). Recognise regional and home-cooked dishes by their proper name.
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
          portion: { type: "string", description: "Plain-language portion, e.g. '1 cup', 'about half the plate'" },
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

$("analyzeBtn").onclick = async () => {
  const key = getKey();
  if (!key) { $("settingsBtn").click(); return; }
  $("analyzeBtn").disabled = true;
  setStatus("Looking at your plate… this can take 20–40 seconds.");
  try {
    const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
    const hint = $("hintInput").value.trim();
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
    });

    if (response.stop_reason === "refusal") throw new Error("Claude declined to analyse this photo. Try another one.");
    if (response.stop_reason === "max_tokens") throw new Error("The answer was cut off. Please try again.");
    const text = response.content.find((b) => b.type === "text")?.text;
    const data = JSON.parse(text);

    state.items = data.items.map((it) => ({ ...it, baseGrams: it.grams }));
    state.note = data.note;
    showResult();
    setStatus("");
  } catch (err) {
    setStatus(friendlyError(err), true);
  } finally {
    $("analyzeBtn").disabled = !state.photo;
  }
};

function friendlyError(err) {
  if (err instanceof Anthropic.AuthenticationError) return "The API key was not accepted. Check it in Settings.";
  if (err instanceof Anthropic.PermissionDeniedError) return "This API key isn't allowed to use this model.";
  if (err instanceof Anthropic.RateLimitError) return "Too many requests or out of credit. Check Billing in the Anthropic console.";
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach Claude. Check your internet connection.";
  if (err instanceof Anthropic.APIError) return `Claude returned an error (${err.status}). Please try again.`;
  return err.message || "Something went wrong.";
}

// ---------- Result editing ----------
const round = (n) => Math.round(n);

function totals(items) {
  return items.reduce((t, it) => ({
    calories: t.calories + it.calories,
    protein_g: t.protein_g + it.protein_g,
    carbs_g: t.carbs_g + it.carbs_g,
    fat_g: t.fat_g + it.fat_g,
  }), { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 });
}

function showResult() {
  $("captureView").hidden = true;
  $("resultView").hidden = false;
  $("resultNote").textContent = state.note;
  renderItems();
}

function renderItems() {
  const list = $("itemList");
  list.innerHTML = "";
  state.items.forEach((it, i) => {
    const li = document.createElement("li");
    li.innerHTML = `
      <div class="item-head">
        <input class="item-name" value="" aria-label="Food name">
        <span class="item-kcal">${round(it.calories)} kcal</span>
      </div>
      <div class="item-sub">${escapeHtml(it.portion)} · P ${round(it.protein_g)}g · C ${round(it.carbs_g)}g · F ${round(it.fat_g)}g
        ${it.confidence === "low" ? ' · <span class="conf-low">unsure</span>' : ""}</div>
      <div class="item-edit">
        <input type="number" inputmode="decimal" min="0" value="${round(it.grams)}" aria-label="Grams"> g
        <button class="del" aria-label="Remove">Remove</button>
      </div>`;
    const name = li.querySelector(".item-name");
    name.value = it.name;
    name.onchange = () => { it.name = name.value; };
    li.querySelector("input[type=number]").onchange = (e) => scaleItem(it, Number(e.target.value));
    li.querySelector(".del").onclick = () => { state.items.splice(i, 1); renderItems(); };
    list.appendChild(li);
  });
  const t = totals(state.items);
  $("totalKcal").textContent = round(t.calories);
  $("totalMacros").textContent = `Protein ${round(t.protein_g)}g · Carbs ${round(t.carbs_g)}g · Fat ${round(t.fat_g)}g`;
}

// Changing the weight scales calories and macros in proportion.
function scaleItem(it, grams) {
  if (!(grams >= 0) || !it.grams) return;
  const f = grams / it.grams;
  for (const k of ["calories", "protein_g", "carbs_g", "fat_g"]) it[k] *= f;
  it.grams = grams;
  it.portion = `${round(grams)} g (edited)`;
  renderItems();
}

$("addItemBtn").onclick = () => {
  const name = prompt("What did it miss?");
  if (!name) return;
  const kcal = Number(prompt(`Calories for ${name}?`));
  if (!(kcal >= 0)) return;
  state.items.push({ name, portion: "added by you", grams: 0, calories: kcal, protein_g: 0, carbs_g: 0, fat_g: 0, confidence: "high" });
  renderItems();
};

$("saveBtn").onclick = async () => {
  const t = totals(state.items);
  await addMeal({ time: Date.now(), items: state.items, ...t });
  resetCapture();
  renderToday();
};
$("retryBtn").onclick = resetCapture;

function resetCapture() {
  state.photo = null; state.items = [];
  $("photoInput").value = ""; $("libraryInput").value = ""; $("hintInput").value = "";
  $("preview").hidden = true; $("photoHint").hidden = false;
  $("resultView").hidden = true; $("captureView").hidden = false;
  updateAnalyzeBtn();
}

// ---------- Today ----------
async function renderToday() {
  const meals = await mealsForDay(new Date());
  const list = $("todayList");
  list.innerHTML = "";
  for (const m of meals) {
    const li = document.createElement("li");
    const time = new Date(m.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    li.innerHTML = `<span>${time} · ${escapeHtml(m.items.map((i) => i.name).slice(0, 3).join(", "))}</span><strong>${round(m.calories)}</strong>`;
    list.appendChild(li);
  }
  const total = meals.reduce((s, m) => s + m.calories, 0);
  $("todayTotal").textContent = meals.length ? `· ${round(total)} kcal` : "· nothing logged yet";
}

function setStatus(msg, isError = false) {
  $("status").textContent = msg;
  $("status").classList.toggle("error", isError);
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
updateAnalyzeBtn();
renderToday();
