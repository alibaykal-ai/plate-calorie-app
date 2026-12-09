// Meal storage on the phone (IndexedDB). Nothing leaves the device.
const DB_NAME = "plate";
const STORE = "meals";

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
      s.createIndex("time", "time");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const result = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(result.result ?? result);
    t.onerror = () => reject(t.error);
  });
}

// Tell the backup module whenever meals change.
const changed = (r) => { window.dispatchEvent(new Event("plate:changed")); return r; };
export const addMeal = (meal) => tx("readwrite", (s) => s.add(meal)).then(changed);
export const deleteMeal = (id) => tx("readwrite", (s) => s.delete(id)).then(changed);
export const putMeal = (meal) => tx("readwrite", (s) => s.put(meal)).then(changed);

export function mealsBetween(from, to) {
  return tx("readonly", (s) => s.index("time").getAll(IDBKeyRange.bound(from.getTime(), to.getTime(), false, true)));
}

// Ali's day runs from 4 am to 4 am: a snack before bed at 1 am still counts toward the evening before.
export const DAY_START_HOUR = 4;
export const appDay = (t) => new Date(new Date(t).getTime() - DAY_START_HOUR * 3600e3);

export function mealsForDay(day) {
  const start = appDay(day); start.setHours(DAY_START_HOUR, 0, 0, 0);
  const end = new Date(start); end.setDate(end.getDate() + 1);
  return mealsBetween(start, end);
}

export const allMeals = () => tx("readonly", (s) => s.getAll());
