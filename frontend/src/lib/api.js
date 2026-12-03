import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  console.warn(
    "Mancano VITE_SUPABASE_URL o VITE_SUPABASE_ANON_KEY nelle variabili d'ambiente."
  );
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

export class apiError extends Error {
  constructor(message, status = 400, details = null) {
    super(message);
    this.name = "apiError";
    this.status = status;
    this.details = details;
  }
}

const LOCAL_SESSION_KEY = "nv_local_auth_session";
const LOCAL_USERS_KEY = "nv_local_auth_users";
const SUPABASE_STATE_TABLE = "user_app_state";

const normalizeEmail = (email) => String(email || "").trim().toLowerCase();

const makeEmailStorageKey = (email) =>
  normalizeEmail(email).replace(/[^a-z0-9]/g, "_");

const makeLocalUserId = (email) => {
  const clean = normalizeEmail(email) || "user";
  let hash = 0;
  for (let i = 0; i < clean.length; i += 1) {
    hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
  }
  return `local_${hash}_${clean.replace(/[^a-z0-9]/g, "_")}`;
};

const readLocalUsers = () => {
  try {
    const raw = localStorage.getItem(LOCAL_USERS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
};

const saveLocalUser = ({ email, password, name }) => {
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail) return null;
  const users = readLocalUsers();
  const existing = users[cleanEmail];
  const userObj = {
    id: existing?.id || makeLocalUserId(cleanEmail),
    email: cleanEmail,
    name:
      (name && String(name).trim()) ||
      existing?.name ||
      cleanEmail.split("@")[0] ||
      "Utente",
    password: password || existing?.password || "",
  };
  users[cleanEmail] = userObj;
  try {
    localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(users));
  } catch {}
  return {
    id: userObj.id,
    email: userObj.email,
    name: userObj.name,
  };
};

const setLocalSessionUser = (userObj) => {
  if (!userObj?.email) return null;
  const cleanUser = {
    id: userObj.id || makeLocalUserId(userObj.email),
    email: normalizeEmail(userObj.email),
    name:
      userObj.name || normalizeEmail(userObj.email).split("@")[0] || "Utente",
    localFallback: true,
  };
  try {
    localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(cleanUser));
  } catch {}
  return cleanUser;
};

const getLocalSessionUser = () => {
  try {
    const raw = localStorage.getItem(LOCAL_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.email) {
      return {
        id: parsed.id || makeLocalUserId(parsed.email),
        email: normalizeEmail(parsed.email),
        name:
          parsed.name || normalizeEmail(parsed.email).split("@")[0] || "Utente",
        user_metadata: {
          name:
            parsed.name || normalizeEmail(parsed.email).split("@")[0] || "Utente",
        },
        localFallback: true,
      };
    }
    return null;
  } catch {
    return null;
  }
};

const clearLocalSessionUser = () => {
  try {
    localStorage.removeItem(LOCAL_SESSION_KEY);
  } catch {}
};

const STORAGE_SUFFIXES = [
  "_profile",
  "_plan",
  "_diary",
  "_favs",
  "_shopping",
  "_recipes",
  "_eaten",
];

const getActiveSessionUser = async ({ forceRefresh = false } = {}) => {
  try {
    if (!forceRefresh) {
      const { data: sessionData, error: sessionErr } =
        await supabase.auth.getSession();
      if (!sessionErr && sessionData?.session?.user) {
        return sessionData.session.user;
      }
    }

    const { data: userData, error: userErr } = await supabase.auth.getUser();
    if (!userErr && userData?.user) {
      return userData.user;
    }
  } catch {}

  return getLocalSessionUser();
};

const isRealSupabaseUser = (user) =>
  Boolean(
    user?.id && !user?.localFallback && !String(user.id).startsWith("local_")
  );

const getStorageContexts = async () => {
  const user = await getActiveSessionUser();
  const idPrefix = user?.id ? `nv_${user.id}` : "nv_guest";
  const emailKey = user?.email
    ? `nv_email_${makeEmailStorageKey(user.email)}`
    : null;
  return { user, idPrefix, emailKey };
};

const readUserJson = ({ idPrefix, emailKey }, suffix) => {
  const userKeys = [
    `${idPrefix}${suffix}`,
    emailKey ? `${emailKey}${suffix}` : null,
  ].filter(Boolean);

  for (const key of userKeys) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          return parsed;
        }
      }
    } catch {}
  }

  const guestKey = `nv_guest${suffix}`;
  try {
    const rawGuest = localStorage.getItem(guestKey);
    if (rawGuest) {
      const parsedGuest = JSON.parse(rawGuest);
      if (parsedGuest && typeof parsedGuest === "object") {
        userKeys.forEach((k) => {
          try {
            localStorage.setItem(k, rawGuest);
          } catch {}
        });
        return parsedGuest;
      }
    }
  } catch {}

  return null;
};

const writeUserJson = ({ idPrefix, emailKey }, suffix, value) => {
  const serialized = JSON.stringify(value);
  const targets = [
    `${idPrefix}${suffix}`,
    emailKey ? `${emailKey}${suffix}` : null,
    `nv_guest${suffix}`,
  ].filter(Boolean);

  targets.forEach((key) => {
    try {
      localStorage.setItem(key, serialized);
    } catch {}
  });
};

const pullCloudState = async (ctx) => {
  if (!isRealSupabaseUser(ctx?.user)) return null;
  try {
    const { data, error } = await supabase
      .from(SUPABASE_STATE_TABLE)
      .select("profile, plan, eaten_meals, updated_at")
      .eq("user_id", ctx.user.id)
      .maybeSingle();

    if (error || !data) return null;

    if (data.profile && typeof data.profile === "object") {
      writeUserJson(ctx, "_profile", data.profile);
    }
    if (data.plan && typeof data.plan === "object") {
      writeUserJson(ctx, "_plan", data.plan);
    }
    if (Array.isArray(data.eaten_meals)) {
      writeUserJson(ctx, "_eaten", data.eaten_meals);
    }

    return data;
  } catch {
    return null;
  }
};

const pushCloudState = async (ctx, patch = {}) => {
  if (!isRealSupabaseUser(ctx?.user)) return;
  try {
    const profile =
      patch.profile !== undefined
        ? patch.profile
        : readUserJson(ctx, "_profile") || undefined;
    const plan =
      patch.plan !== undefined
        ? patch.plan
        : readUserJson(ctx, "_plan") || undefined;
    const eatenMeals =
      patch.eaten_meals !== undefined
        ? patch.eaten_meals
        : Array.isArray(readUserJson(ctx, "_eaten"))
          ? readUserJson(ctx, "_eaten")
          : undefined;

    const payload = {
      user_id: ctx.user.id,
      updated_at: new Date().toISOString(),
    };
    if (profile !== undefined) payload.profile = profile;
    if (plan !== undefined) payload.plan = plan;
    if (eatenMeals !== undefined) payload.eaten_meals = eatenMeals;

    await supabase
      .from(SUPABASE_STATE_TABLE)
      .upsert(payload, { onConflict: "user_id" });
  } catch {}
};

const clearGuestStorage = () => {
  STORAGE_SUFFIXES.forEach((suffix) => {
    localStorage.removeItem(`nv_guest${suffix}`);
  });
};

const clearCorruptedSupabaseAuthKeys = () => {
  for (let i = localStorage.length - 1; i >= 0; i -= 1) {
    const key = localStorage.key(i);
    if (key && key.startsWith("sb-") && key.includes("-auth-token")) {
      localStorage.removeItem(key);
    }
  }
};

const defaultProfile = {
  age: "",
  weight: "",
  height: "",
  sex: "",
  jobType: "",
  trainingFrequency: "",
  trainingType: "",
  measurements: {
    vita: "",
    fianchi: "",
    cosce: "",
    torace: "",
    braccia: "",
  },
  goals: [],
  dietType: "Clean Bulk",
  supplements: [],
  dietActive: false,
  dietStartDate: "",
  dietEndDate: "",
  dietDurationWeeks: "",
  completed: false,
  onboarding_completed: false,
};

const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

const calcKcalFromMacros = (protein, carbs, fats) =>
  Math.round(
    (Number(protein) || 0) * 4 +
      (Number(carbs) || 0) * 4 +
      (Number(fats) || 0) * 9
  );

const cleanTypos = (str) => {
  const cleaned = String(str || "")
    .replace(/\byougurt\b/gi, (m) =>
      m[0] === m[0].toUpperCase() ? "Yogurt" : "yogurt"
    )
    .replace(/\bcaff[eè]\s+liquido\b/gi, "caffè liquido")
    .replace(/\binalata\b/gi, (m) =>
      m[0] === m[0].toUpperCase() ? "Insalata" : "insalata"
    )
    .replace(/\binalate\b/gi, (m) =>
      m[0] === m[0].toUpperCase() ? "Insalate" : "insalate"
    )
    .replace(/\bdi['’]\s*/gi, "")
    .replace(/\bd[ií]\s+(?=[a-zàèéìòù])/gi, "")
    .replace(/\s*,\s*,+/g, ", ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
};

const FOOD_PROFILES = [
  {
    match: ["creatina"],
    p: 0,
    c: 0,
    f: 0,
    defaultGrams: 5,
    unitGrams: 5,
    minGrams: 1,
    maxGrams: 15,
  },
  {
    match: ["caffè liquido", "caffe liquido", "caffè", "caffe"],
    p: 0.2,
    c: 0.4,
    f: 0,
    defaultGrams: 50,
    unitGrams: 50,
    minGrams: 20,
    maxGrams: 250,
  },
  {
    match: ["barretta proteica", "barretta"],
    p: 32,
    c: 36,
    f: 12,
    defaultGrams: 55,
    unitGrams: 55,
    minGrams: 30,
    maxGrams: 100,
  },
  {
    match: ["marmellata light", "confettura light"],
    p: 0.3,
    c: 28,
    f: 0.1,
    defaultGrams: 20,
    unitGrams: 20,
    minGrams: 10,
    maxGrams: 50,
  },
  {
    match: ["marmellata", "confettura", "miele", "sciroppo"],
    p: 0.4,
    c: 62,
    f: 0.1,
    defaultGrams: 20,
    unitGrams: 20,
    minGrams: 10,
    maxGrams: 50,
  },
  {
    match: ["chocobutter", "ciocobutter"],
    p: 16,
    c: 24,
    f: 44,
    defaultGrams: 15,
    unitGrams: 15,
    minGrams: 5,
    maxGrams: 40,
  },
  {
    match: [
      "burro d'arachidi",
      "burro di arachidi",
      "burro arachidi",
      "peanut butter",
    ],
    p: 25,
    c: 14,
    f: 50,
    defaultGrams: 15,
    unitGrams: 15,
    minGrams: 5,
    maxGrams: 40,
  },
  {
    match: ["olio extravergine", "olio evo", "olio", "burro"],
    p: 0,
    c: 0,
    f: 99.9,
    defaultGrams: 10,
    unitGrams: 10,
    minGrams: 3,
    maxGrams: 30,
  },
  {
    match: [
      "mandorle",
      "noci",
      "nocciole",
      "anacardi",
      "frutta secca",
      "pistacchi",
    ],
    p: 21,
    c: 12,
    f: 54,
    defaultGrams: 15,
    unitGrams: 15,
    minGrams: 5,
    maxGrams: 45,
  },
  {
    match: [
      "cacao in polvere",
      "cacao amaro",
      "cacao",
      "cioccolato fondente",
      "cioccolato",
    ],
    p: 18,
    c: 18,
    f: 24,
    defaultGrams: 10,
    unitGrams: 10,
    minGrams: 3,
    maxGrams: 40,
  },
  {
    match: [
      "whey isolate",
      "whey",
      "proteine in polvere",
      "caseine",
      "proteina",
    ],
    p: 78,
    c: 7,
    f: 6,
    defaultGrams: 30,
    unitGrams: 30,
    minGrams: 15,
    maxGrams: 50,
  },
  {
    match: ["albume", "albumi"],
    p: 11,
    c: 0.7,
    f: 0.2,
    defaultGrams: 200,
    unitGrams: 35,
    minGrams: 50,
    maxGrams: 400,
  },
  {
    match: [
      "uova sode medie",
      "uovo sodo medio",
      "uova medie",
      "uovo medio",
      "uovo",
      "uova",
    ],
    p: 12.5,
    c: 1,
    f: 9.5,
    defaultGrams: 100,
    unitGrams: 50,
    minGrams: 40,
    maxGrams: 300,
  },
  {
    match: [
      "yogurt greco 0%",
      "yogurt greco",
      "yougurt greco 0%",
      "yougurt greco",
      "yougurt",
      "yogurt",
    ],
    p: 10.3,
    c: 3.6,
    f: 0.2,
    defaultGrams: 170,
    unitGrams: 170,
    minGrams: 80,
    maxGrams: 350,
  },
  {
    match: [
      "mozzarella light",
      "mozzarella fit",
      "mozzarella magra",
      "mozzarella",
    ],
    p: 19,
    c: 2,
    f: 8,
    defaultGrams: 125,
    unitGrams: 125,
    minGrams: 50,
    maxGrams: 250,
  },
  {
    match: ["feta", "formaggio", "parmigiano"],
    p: 20,
    c: 2,
    f: 22,
    defaultGrams: 70,
    unitGrams: 70,
    minGrams: 20,
    maxGrams: 150,
  },
  {
    match: ["fiocchi di latte", "quark", "ricotta", "fiocchi"],
    p: 11,
    c: 4,
    f: 4,
    defaultGrams: 150,
    unitGrams: 150,
    minGrams: 80,
    maxGrams: 300,
  },
  {
    match: ["latte scremato", "latte", "bevanda vegetale", "latte di mandorla"],
    p: 3.4,
    c: 4.8,
    f: 1.5,
    defaultGrams: 200,
    unitGrams: 200,
    minGrams: 100,
    maxGrams: 400,
  },
  {
    match: ["gnocchi"],
    p: 6,
    c: 34,
    f: 0.8,
    defaultGrams: 200,
    unitGrams: 200,
    minGrams: 100,
    maxGrams: 350,
  },
  {
    match: ["fiocchi d'avena", "farina d'avena", "avena", "farina"],
    p: 13,
    c: 60,
    f: 7,
    defaultGrams: 60,
    unitGrams: 60,
    minGrams: 25,
    maxGrams: 130,
  },
  {
    match: [
      "riso basmati",
      "riso",
      "pasta integrale",
      "pasta",
      "farro",
      "orzo",
      "couscous",
    ],
    p: 12,
    c: 72,
    f: 1.5,
    defaultGrams: 90,
    unitGrams: 90,
    minGrams: 40,
    maxGrams: 200,
  },
  {
    match: [
      "biscotti gran cereali",
      "gran cereale",
      "gran cereali",
      "biscotti",
      "biscotto",
    ],
    p: 9.5,
    c: 64,
    f: 15.5,
    defaultGrams: 36,
    unitGrams: 12,
    minGrams: 12,
    maxGrams: 100,
  },
  {
    match: [
      "pane integrale",
      "pane",
      "fette biscottate",
      "gallette di riso",
      "gallette",
      "crackers",
      "cracker",
      "cereali",
    ],
    p: 9.5,
    c: 58,
    f: 4,
    defaultGrams: 50,
    unitGrams: 25,
    minGrams: 20,
    maxGrams: 120,
  },
  {
    match: ["petto di pollo", "fesa di tacchino", "pollo", "tacchino", "fesa"],
    p: 22.5,
    c: 0,
    f: 2.5,
    defaultGrams: 160,
    unitGrams: 160,
    minGrams: 80,
    maxGrams: 300,
  },
  {
    match: ["hamburger", "manzo", "scottona", "bovino", "vitello", "maiale"],
    p: 20,
    c: 0.5,
    f: 12,
    defaultGrams: 180,
    unitGrams: 120,
    minGrams: 80,
    maxGrams: 300,
  },
  {
    match: ["salmone", "tonno", "merluzzo", "orata", "sgombro", "pesce"],
    p: 22,
    c: 0,
    f: 6,
    defaultGrams: 160,
    unitGrams: 160,
    minGrams: 80,
    maxGrams: 300,
  },
  {
    match: ["fagioli", "lenticchie", "ceci", "piselli", "legumi"],
    p: 7,
    c: 16,
    f: 1.5,
    defaultGrams: 140,
    unitGrams: 140,
    minGrams: 60,
    maxGrams: 260,
  },
  {
    match: ["patate al vapore", "patate dolci", "patate", "patata"],
    p: 2,
    c: 18,
    f: 0.2,
    defaultGrams: 220,
    unitGrams: 150,
    minGrams: 80,
    maxGrams: 400,
  },
  {
    match: ["pomodoro", "pomodori", "polpa di pomodoro", "passata"],
    p: 1.2,
    c: 3.5,
    f: 0.2,
    defaultGrams: 180,
    unitGrams: 120,
    minGrams: 50,
    maxGrams: 350,
  },
  {
    match: ["zucca"],
    p: 1.1,
    c: 7,
    f: 0.1,
    defaultGrams: 180,
    unitGrams: 150,
    minGrams: 80,
    maxGrams: 350,
  },
  {
    match: [
      "banana",
      "mela",
      "pera",
      "frutti di bosco",
      "frutti rossi",
      "fragole",
      "arancia",
      "frutta",
    ],
    p: 0.6,
    c: 13,
    f: 0.3,
    defaultGrams: 140,
    unitGrams: 130,
    minGrams: 60,
    maxGrams: 250,
  },
  {
    match: ["avocado"],
    p: 2,
    c: 8,
    f: 15,
    defaultGrams: 60,
    unitGrams: 60,
    minGrams: 20,
    maxGrams: 120,
  },
  {
    match: [
      "zucchine",
      "spinaci",
      "broccoli",
      "carciofi",
      "cetrioli",
      "insalata",
      "verdura",
      "verdure",
    ],
    p: 1.8,
    c: 3.5,
    f: 0.4,
    defaultGrams: 180,
    unitGrams: 150,
    minGrams: 80,
    maxGrams: 300,
  },
];

const stripLeadingNoise = (str) =>
  String(str || "")
    .replace(
      /^(r\s*d[ií'’]|di['’]?|del|della|dello|dei|degli|delle|un'|una|uno|un|il|lo|la|i|gli|le)\s+/i,
      ""
    )
    .trim();

const formatIngredientLabel = (str) => {
  const s = stripLeadingNoise(cleanTypos(str))
    .replace(/\bdi['’]\s*/gi, "")
    .replace(/\bd[ií]\s+(?=[a-zàèéìòù])/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  return s.charAt(0).toLowerCase() + s.slice(1);
};

const findFoodProfile = (text) => {
  const lower = cleanTypos(text).toLowerCase();
  return (
    FOOD_PROFILES.find((fp) => fp.match.some((m) => lower.includes(m))) || null
  );
};

const canonicalFoodKey = (name) => {
  const prof = findFoodProfile(name);
  if (prof) return prof.match[0];
  return formatIngredientLabel(name)
    .toLowerCase()
    .replace(/[^a-zàèéìòù\s]/gi, "")
    .trim();
};

const parseIngredientEntry = (rawEntry, scaleFactor = 1) => {
  const text = cleanTypos(rawEntry);
  if (!text) return null;

  const lower = text.toLowerCase();
  const profileHit = findFoodProfile(lower);

  const weightMatch = text.match(
    /(\d+(?:[.,]\d+)?)\s*(kg|g|gr|grammi|ml|l)\b/i
  );
  const countMatch = !weightMatch
    ? text.match(
        /(?:^|\s)(\d+(?:[.,]\d+)?)\s*(?:uov[ao]|biscott[oi]|barrett[ae]|fett[ae]|gallette?|pz|pezzi?)?\b/i
      )
    : null;

  let grams = null;
  let hasExplicitWeight = false;

  if (weightMatch) {
    const val = parseFloat(weightMatch[1].replace(",", "."));
    const unit = (weightMatch[2] || "").toLowerCase();
    if (!Number.isNaN(val) && val > 0) {
      hasExplicitWeight = true;
      grams = unit === "kg" || unit === "l" ? val * 1000 : val;
    }
  } else if (countMatch) {
    const countVal = parseFloat(countMatch[1].replace(",", "."));
    if (!Number.isNaN(countVal) && countVal > 0) {
      hasExplicitWeight = true;
      const unitMass = profileHit?.unitGrams || profileHit?.defaultGrams || 50;
      grams = countVal * unitMass;
    }
  }

  let cleanedName = text
    .replace(/^\d+(?:[.,]\d+)?\s*(kg|g|gr|grammi|ml|l)?\s*/i, "")
    .replace(/\s*\d+(?:[.,]\d+)?\s*(kg|g|gr|grammi|ml|l)\b/i, " ")
    .replace(/\s+\d+(?:[.,]\d+)?\s*$/i, "")
    .trim();

  cleanedName = formatIngredientLabel(cleanedName || text);

  if (grams === null) {
    grams = profileHit ? profileHit.defaultGrams : 100;
  }

  let finalGrams = grams * (hasExplicitWeight ? 1 : scaleFactor);
  if (profileHit) {
    const minG = hasExplicitWeight
      ? Math.min(finalGrams, profileHit.minGrams)
      : profileHit.minGrams;
    const maxG = hasExplicitWeight
      ? Math.max(finalGrams, profileHit.maxGrams * 1.5)
      : profileHit.maxGrams;
    finalGrams = Math.max(minG, Math.min(maxG, finalGrams));
  } else if (!hasExplicitWeight) {
    finalGrams = Math.max(20, Math.min(200, finalGrams));
  }

  const roundedGrams = Math.round(finalGrams);
  const formattedItem = `${roundedGrams} g ${cleanedName}`;

  const per100 = profileHit || { p: 8, c: 18, f: 4 };
  const factor = roundedGrams / 100;
  const protein = round1(per100.p * factor);
  const carbs = round1(per100.c * factor);
  const fats = round1(per100.f * factor);
  const calories = calcKcalFromMacros(protein, carbs, fats);

  return {
    raw: text,
    name: cleanedName,
    foodKey: canonicalFoodKey(cleanedName),
    grams: roundedGrams,
    hasExplicitQty: hasExplicitWeight,
    formattedItem,
    calories,
    protein,
    carbs,
    fats,
  };
};

const computeMealFromItems = (items = [], scaleFactor = 1) => {
  const parsed = items
    .map((it) => parseIngredientEntry(it, scaleFactor))
    .filter(Boolean);

  const totals = parsed.reduce(
    (acc, p) => {
      acc.protein = round1(acc.protein + p.protein);
      acc.carbs = round1(acc.carbs + p.carbs);
      acc.fats = round1(acc.fats + p.fats);
      return acc;
    },
    { protein: 0, carbs: 0, fats: 0 }
  );

  const calories = calcKcalFromMacros(totals.protein, totals.carbs, totals.fats);

  return {
    parsed,
    formattedItems: parsed.map((p) => p.formattedItem),
    calories,
    ...totals,
  };
};

const normalizeMealTotals = (meal = {}) => {
  if (!meal || meal.libero) return meal;

  const cleanTitle = meal.title ? cleanTypos(meal.title) : meal.title;
  const cleanRecipe = meal.recipe ? cleanTypos(meal.recipe) : meal.recipe;
  const cleanItems = Array.isArray(meal.items)
    ? meal.items.map((it) => {
        const parsed = parseIngredientEntry(it, 1);
        return parsed ? parsed.formattedItem : cleanTypos(it);
      })
    : meal.items;

  if (Array.isArray(cleanItems) && cleanItems.length > 0 && !meal.eatOut) {
    const calc = computeMealFromItems(cleanItems, 1);
    return {
      ...meal,
      title: cleanTitle,
      recipe: cleanRecipe,
      items: cleanItems,
      protein: calc.protein,
      carbs: calc.carbs,
      fats: calc.fats,
      calories: calc.calories,
    };
  }

  const protein = round1(meal.protein || 0);
  const carbs = round1(meal.carbs || 0);
  const fats = round1(meal.fats || 0);
  const calories =
    protein || carbs || fats
      ? calcKcalFromMacros(protein, carbs, fats)
      : Number(meal.calories) || 0;

  return {
    ...meal,
    title: cleanTitle,
    recipe: cleanRecipe,
    items: cleanItems,
    protein,
    carbs,
    fats,
    calories,
  };
};

const MEAL_TEMPLATES = {
  colazione: [
    {
      key: "colazione",
      title: "Porridge d'avena con whey e mela",
      items: [
        "70 g fiocchi d'avena",
        "250 ml latte scremato",
        "25 g whey isolate",
        "120 g mela",
      ],
      recipe:
        "Cuoci i fiocchi d'avena nel latte o acqua, unisci le whey a fine cottura e completa con la mela.",
    },
    {
      key: "colazione",
      title: "Pancake proteici con banana e miele",
      items: [
        "60 g fiocchi d'avena",
        "150 g albume",
        "50 g uovo intero",
        "100 g banana",
        "10 g miele",
      ],
      recipe:
        "Frulla avena, albume, uovo e metà banana, cuoci in padella antiaderente e servi con il resto.",
    },
    {
      key: "colazione",
      title: "Pane integrale con uova e yogurt greco",
      items: [
        "90 g pane integrale",
        "100 g uova",
        "150 g yogurt greco 0%",
        "150 g frutti di bosco",
      ],
      recipe:
        "Prepara le uova strapazzate o in camicia, servi sul pane tostato e accompagna con yogurt e frutta.",
    },
  ].map(normalizeMealTotals),
  spuntino_mattina: [
    {
      key: "spuntino_mattina",
      title: "Yogurt greco con frutta e mandorle",
      items: ["180 g yogurt greco 0%", "130 g mela", "12 g mandorle"],
      recipe: "Mescola lo yogurt con la frutta a pezzi e aggiungi la frutta secca.",
    },
    {
      key: "spuntino_mattina",
      title: "Gallette di riso con fesa di tacchino e frutto",
      items: ["40 g gallette di riso", "80 g fesa di tacchino", "120 g mela"],
      recipe: "Componi le gallette con la fesa e abbina il frutto.",
    },
  ].map(normalizeMealTotals),
  pranzo: [
    {
      key: "pranzo",
      title: "Riso basmati con petto di pollo e zucchine",
      items: [
        "110 g riso basmati",
        "180 g petto di pollo",
        "200 g zucchine",
        "12 g olio extravergine d'oliva",
      ],
      recipe:
        "Lessa il riso basmati, cuoci il pollo alla piastra con le zucchine e condisci con olio EVO a crudo.",
    },
    {
      key: "pranzo",
      title: "Pasta integrale con tonno, pomodorini e rucola",
      items: [
        "110 g pasta integrale",
        "140 g tonno",
        "180 g pomodori",
        "12 g olio extravergine d'oliva",
      ],
      recipe:
        "Cuoci la pasta al dente e condiscila con tonno, pomodorini, rucola e olio EVO.",
    },
    {
      key: "pranzo",
      title: "Patate al forno con carne magra e broccoli",
      items: [
        "320 g patate",
        "170 g manzo",
        "200 g broccoli",
        "12 g olio extravergine d'oliva",
      ],
      recipe:
        "Cuoci le patate e i broccoli, rosola la carne magra e unisci l'olio EVO.",
    },
  ].map(normalizeMealTotals),
  spuntino_pomeriggio: [
    {
      key: "spuntino_pomeriggio",
      title: "Banana, fiocchi di latte e frutta secca",
      items: ["150 g fiocchi di latte", "130 g banana", "10 g noci"],
      recipe: "Servi i fiocchi di latte con la banana a fette e la frutta secca.",
    },
    {
      key: "spuntino_pomeriggio",
      title: "Pane integrale con crema d'arachidi e frutto",
      items: ["50 g pane integrale", "15 g burro d'arachidi", "150 g mela"],
      recipe: "Spalma il burro d'arachidi sul pane e accompagna con la frutta.",
    },
  ].map(normalizeMealTotals),
  cena: [
    {
      key: "cena",
      title: "Salmone al forno con riso o patate e spinaci",
      items: [
        "160 g salmone",
        "70 g riso basmati",
        "200 g spinaci",
        "10 g olio extravergine d'oliva",
      ],
      recipe:
        "Cuoci il salmone al forno o in padella, ripassa gli spinaci e accompagna con riso o patate.",
    },
    {
      key: "cena",
      title: "Merluzzo o orata con legumi e verdure",
      items: [
        "200 g merluzzo",
        "140 g ceci",
        "200 g verdure miste",
        "12 g olio extravergine d'oliva",
      ],
      recipe:
        "Prepara il pesce con verdure e legumi e condisci con olio extravergine a crudo.",
    },
  ].map(normalizeMealTotals),
  spuntino_prenanna: [
    {
      key: "spuntino_prenanna",
      title: "Quark magro o yogurt greco con cacao",
      items: ["160 g quark", "5 g cacao", "8 g mandorle"],
      recipe:
        "Mescola il quark o lo yogurt con il cacao amaro e aggiungi le mandorle.",
    },
    {
      key: "spuntino_prenanna",
      title: "Ricotta magra con cannella e frutta secca",
      items: ["140 g ricotta", "10 g noci"],
      recipe:
        "Lavora la ricotta con un pizzico di cannella e unisci le noci tritate.",
    },
  ].map(normalizeMealTotals),
};

const createDayMeals = (dayIndex = 0, variantSeed = 0) => {
  const offset = dayIndex + variantSeed;
  const pickSlot = (slotKey) => {
    const pool = MEAL_TEMPLATES[slotKey] || [];
    if (!pool.length) return null;
    const item = pool[offset % pool.length];
    return normalizeMealTotals({ ...item, items: [...item.items] });
  };

  return [
    pickSlot("colazione"),
    pickSlot("spuntino_mattina"),
    pickSlot("pranzo"),
    pickSlot("spuntino_pomeriggio"),
    pickSlot("cena"),
    pickSlot("spuntino_prenanna"),
  ].filter(Boolean);
};

const DAYS_OF_WEEK = [
  "Lunedì",
  "Martedì",
  "Mercoledì",
  "Giovedì",
  "Venerdì",
  "Sabato",
  "Domenica",
];

const DAY_ALIASES = {
  0: ["lun", "lunedì", "lunedi", "mon", "monday", "0"],
  1: ["mar", "martedì", "martedi", "tue", "tuesday", "1"],
  2: ["mer", "mercoledì", "mercoledi", "wed", "wednesday", "2"],
  3: ["gio", "giovedì", "giovedi", "thu", "thursday", "3"],
  4: ["ven", "venerdì", "venerdi", "fri", "friday", "4"],
  5: ["sab", "sabato", "sat", "saturday", "5"],
  6: ["dom", "domenica", "sun", "sunday", "6"],
};

const extractSelectedDayIndices = (profile = {}) => {
  const matchedIndices = new Set();

  const candidateKeys = [
    "trainingDays",
    "workoutDays",
    "training_days",
    "workout_days",
    "selectedDays",
    "daysOfWeek",
    "giorniAllenamento",
    "giorni_allenamento",
    "allenamentoGiorni",
    "days",
  ];

  const inspectValue = (val) => {
    if (!val) return;
    if (Array.isArray(val)) {
      val.forEach((item) => {
        if (typeof item === "string" || typeof item === "number") {
          const norm = String(item).trim().toLowerCase();
          Object.entries(DAY_ALIASES).forEach(([idxStr, aliases]) => {
            if (
              aliases.includes(norm) ||
              aliases.some((a) => norm.startsWith(a) && a.length >= 3)
            ) {
              matchedIndices.add(Number(idxStr));
            }
          });
        } else if (item && typeof item === "object") {
          const active =
            item.active ??
            item.selected ??
            item.enabled ??
            item.checked ??
            item.isTraining;
          if (active === false) return;
          const label =
            item.day ?? item.label ?? item.name ?? item.key ?? item.id;
          if (label !== undefined) inspectValue(label);
        }
      });
    } else if (typeof val === "object") {
      Object.entries(val).forEach(([k, v]) => {
        const normKey = String(k).trim().toLowerCase();
        Object.entries(DAY_ALIASES).forEach(([idxStr, aliases]) => {
          if (aliases.includes(normKey) && Boolean(v)) {
            matchedIndices.add(Number(idxStr));
          }
        });
      });
    }
  };

  candidateKeys.forEach((key) => {
    if (key in profile) {
      inspectValue(profile[key]);
    }
  });

  if (matchedIndices.size === 0) {
    Object.entries(profile).forEach(([key, val]) => {
      const kLower = String(key).toLowerCase();
      if (
        kLower.includes("day") ||
        kLower.includes("giorn") ||
        kLower.includes("train") ||
        kLower.includes("work")
      ) {
        inspectValue(val);
      }
    });
  }

  return Array.from(matchedIndices).sort((a, b) => a - b);
};

const normalizeDayObj = (dayObj = {}) => {
  const meals = (dayObj.meals || []).map(normalizeMealTotals);
  const totalCalories = meals.reduce(
    (sum, m) => sum + (Number(m?.calories) || 0),
    0
  );
  return {
    ...dayObj,
    meals,
    totalCalories,
  };
};

const normalizePlanObj = (planObj = {}) => {
  const days = Array.isArray(planObj.days)
    ? planObj.days.map(normalizeDayObj)
    : [];
  const validTotals = days
    .map((d) => Number(d.totalCalories) || 0)
    .filter((tot) => tot > 0 && tot <= 5500);

  const avgDailyCalories =
    validTotals.length > 0
      ? Math.round(validTotals.reduce((sum, n) => sum + n, 0) / validTotals.length)
      : Number(planObj.dailyCalories) > 0 && Number(planObj.dailyCalories) <= 5500
        ? Number(planObj.dailyCalories)
        : 2350;

  return {
    ...planObj,
    dailyCalories: avgDailyCalories,
    days,
  };
};

const buildPlanFromProfile = (profile = {}, options = {}) => {
  let trainingIndices = extractSelectedDayIndices(profile);

  if (trainingIndices.length === 0) {
    const freq = String(profile?.trainingFrequency || "").toLowerCase();
    if (freq.includes("tutti") || freq.includes("7")) {
      trainingIndices = [0, 1, 2, 3, 4, 5, 6];
    } else if (freq.includes("5") || freq.includes("6")) {
      trainingIndices = [0, 1, 2, 4, 5];
    } else if (freq.includes("3") || freq.includes("4")) {
      trainingIndices = [0, 2, 4];
    } else if (freq.includes("1") || freq.includes("2")) {
      trainingIndices = [0, 3];
    }
  }

  const dietLabel =
    profile?.dietType || profile?.diet || profile?.goal || "Clean Bulk";
  const variantSeed = Number(options?.seed) || 0;

  const days = DAYS_OF_WEEK.map((dayName, idx) => {
    const isTraining = trainingIndices.includes(idx);
    const meals = createDayMeals(idx, variantSeed).map((m) => {
      if (!isTraining) {
        const adjCarbs = round1(Math.max(5, (m.carbs || 0) * 0.85));
        const adjProtein = round1(m.protein || 0);
        const adjFats = round1(m.fats || 0);
        return {
          ...m,
          carbs: adjCarbs,
          calories: calcKcalFromMacros(adjProtein, adjCarbs, adjFats),
        };
      }
      return m;
    });

    return normalizeDayObj({
      day: dayName,
      dayType: isTraining ? "allenamento" : "riposo",
      meals,
    });
  });

  const validTotals = days
    .map((d) => Number(d.totalCalories) || 0)
    .filter((tot) => tot > 0 && tot <= 5500);

  const avgDailyCalories =
    validTotals.length > 0
      ? Math.round(validTotals.reduce((sum, n) => sum + n, 0) / validTotals.length)
      : 2350;

  return {
    notes: `Piano settimanale basato sulla dieta (${dietLabel}) e sui giorni di attività.`,
    dailyCalories: avgDailyCalories,
    days,
  };
};

const defaultPlan = buildPlanFromProfile({}, { seed: 0 });

const updateMealInSavedPlan = async (ctx, day, mealKey, nextMeal) => {
  const savedPlan = readUserJson(ctx, "_plan");
  if (!savedPlan || !Array.isArray(savedPlan.days)) return null;

  const cleanMeal = normalizeMealTotals(nextMeal);
  const updatedDays = savedPlan.days.map((d) => {
    if (d.day !== day) return normalizeDayObj(d);
    const updatedMeals = (d.meals || []).map((m) =>
      m.key === mealKey ? cleanMeal : normalizeMealTotals(m)
    );
    return normalizeDayObj({
      ...d,
      meals: updatedMeals,
    });
  });

  const updatedPlan = normalizePlanObj({ ...savedPlan, days: updatedDays });
  writeUserJson(ctx, "_plan", updatedPlan);
  await pushCloudState(ctx, { plan: updatedPlan });
  return updatedPlan;
};

const shoppingPools = [
  [
    {
      reparto: "Carne e Pesce",
      items: [
        { name: "Petto di pollo", qty: "600 g" },
        { name: "Filetto di salmone", qty: "300 g" },
      ],
    },
    {
      reparto: "Latticini e Uova",
      items: [
        { name: "Yogurt greco 0%", qty: "4 confezioni" },
        { name: "Uova fresche", qty: "1 confezione" },
      ],
    },
    {
      reparto: "Dispensa e Cereali",
      items: [{ name: "Riso basmati", qty: "1 kg" }],
    },
  ],
  [
    {
      reparto: "Frutta e Verdura",
      items: [
        { name: "Zucchine fresche", qty: "500 g" },
        { name: "Spinaci", qty: "400 g" },
      ],
    },
    {
      reparto: "Carne e Pesce",
      items: [
        { name: "Fesa di tacchino", qty: "500 g" },
        { name: "Orata sfilettata", qty: "2 filetti" },
      ],
    },
    {
      reparto: "Dispensa e Cereali",
      items: [{ name: "Fiocchi d'avena", qty: "500 g" }],
    },
  ],
  [
    {
      reparto: "Latticini e Uova",
      items: [
        { name: "Fiocchi di latte", qty: "2 confezioni" },
        { name: "Parmigiano Reggiano", qty: "200 g" },
      ],
    },
    {
      reparto: "Dispensa e Cereali",
      items: [
        { name: "Pasta integrale", qty: "500 g" },
        { name: "Gallette di riso", qty: "1 confezione" },
      ],
    },
    {
      reparto: "Frutta e Verdura",
      items: [{ name: "Mele Golden", qty: "1 kg" }],
    },
  ],
];

let currentShoppingPoolIndex = 0;

const initialRecipes = [
  {
    id: "r1",
    title: "Tiramisù Fit allo Yogurt Greco",
    kcal: 320,
    protein: 28,
    carbs: 35,
    fats: 6,
    ingredients: [
      "150g yogurt greco 0%",
      "4 fette biscottate integrali",
      "Caffè amaro",
      "Cacao amaro in polvere",
    ],
    steps: [
      "Inzuppa le fette biscottate nel caffè.",
      "Alterna strati di fette e yogurt greco.",
      "Spolvera con cacao amaro in superficie.",
    ],
  },
  {
    id: "r2",
    title: "Pancake Proteico alla Banana",
    kcal: 350,
    protein: 30,
    carbs: 40,
    fats: 5,
    ingredients: [
      "1 banana matura",
      "30g whey protein gusto vaniglia",
      "50g albume d'uovo",
      "30g fiocchi d'avena triturati",
    ],
    steps: [
      "Frulla la banana con l'avena, le whey e l'albume.",
      "Cuoci il composto in una padella antiaderente ben calda.",
      "Gira a metà cottura e servi.",
    ],
  },
];

const extraRecipesPool = [
  {
    id: "r3",
    title: "Plumcake Fit Light allo Yogurt",
    kcal: 290,
    protein: 22,
    carbs: 42,
    fats: 4,
    ingredients: [
      "180g yogurt bianco 0%",
      "120g farina d'avena",
      "2 albumi",
      "1 bustina di lievito per dolci",
    ],
    steps: [
      "Mescola lo yogurt con gli albumi e la farina.",
      "Aggiungi il lievito e versa in uno stampo.",
      "Cuoci in forno statico a 180°C per 25 minuti.",
    ],
  },
  {
    id: "r4",
    title: "Porridge Freddo Overnight",
    kcal: 310,
    protein: 25,
    carbs: 45,
    fats: 5,
    ingredients: [
      "60g fiocchi d'avena",
      "150ml latte di mandorla",
      "15g burro d'arachidi",
      "Frutti di bosco q.b.",
    ],
    steps: [
      "Unisci l'avena e il latte in un barattolo.",
      "Lascia riposare in frigo tutta la notte.",
      "Guarnisci con burro d'arachidi e frutti di bosco.",
    ],
  },
];

export const api = {
  supabase,
  get: async (url) => {
    if (url.includes("/auth/me")) {
      const user = await getActiveSessionUser();
      if (!user) {
        throw new apiError("Non autenticato", 401);
      }
      return {
        data: {
          id: user.id,
          email: user.email,
          name:
            user.user_metadata?.name || user.email?.split("@")[0] || "Utente",
        },
      };
    }

    const ctx = await getStorageContexts();
    await pullCloudState(ctx);

    if (url.includes("/profile")) {
      const saved = readUserJson(ctx, "_profile");
      return { data: saved || defaultProfile };
    }

    if (url.includes("/plan")) {
      const saved = readUserJson(ctx, "_plan");
      return { data: normalizePlanObj(saved || defaultPlan) };
    }

    if (url.includes("/meals/eaten")) {
      const saved = readUserJson(ctx, "_eaten");
      return { data: { eaten: Array.isArray(saved) ? saved : [] } };
    }

    if (url.includes("/diary")) {
      const saved = readUserJson(ctx, "_diary");
      return { data: { entries: Array.isArray(saved) ? saved : [] } };
    }

    if (url.includes("/favorites")) {
      const saved = readUserJson(ctx, "_favs");
      return { data: { favorites: Array.isArray(saved) ? saved : [] } };
    }

    if (url.includes("/shopping-list") || url.includes("/shopping")) {
      const saved = readUserJson(ctx, "_shopping");
      return {
        data: {
          categories: Array.isArray(saved) ? saved : shoppingPools[0],
        },
      };
    }

    if (url.includes("/recipes")) {
      const saved = readUserJson(ctx, "_recipes");
      return {
        data: {
          recipes: Array.isArray(saved) ? saved : initialRecipes,
        },
      };
    }

    return { data: {} };
  },

  post: async (url, body = {}) => {
    if (url.includes("/auth/register") || url.includes("/auth/signup")) {
      const { name, email, password } = body;
      const cleanEmail = normalizeEmail(email);
      const cleanName = String(name || "").trim();
      if (!cleanEmail || !password) {
        throw new apiError("Inserisci email e password.", 400);
      }

      clearCorruptedSupabaseAuthKeys();

      const { data, error } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          data: {
            name: cleanName || cleanEmail.split("@")[0] || "Utente",
          },
        },
      });

      if (error || !data?.user) {
        throw new apiError(
          error?.message || "Registrazione non riuscita su Supabase.",
          400
        );
      }

      let activeSession = data.session || null;

      if (!activeSession) {
        const loginRes = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
        if (!loginRes.error && loginRes.data?.session) {
          activeSession = loginRes.data.session;
        }
      }

      const registeredUser = {
        id: data.user.id,
        email: data.user.email || cleanEmail,
        name:
          data.user.user_metadata?.name ||
          cleanName ||
          data.user.email?.split("@")[0] ||
          "Utente",
      };

      if (!activeSession) {
        setLocalSessionUser(registeredUser);
      } else {
        clearLocalSessionUser();
      }

      return {
        data: {
          user: registeredUser,
          session: activeSession,
        },
      };
    }

    if (url.includes("/auth/login")) {
      const { email, password } = body;
      const cleanEmail = normalizeEmail(email);
      if (!cleanEmail || !password) {
        throw new apiError("Inserisci email e password.", 400);
      }

      clearCorruptedSupabaseAuthKeys();

      const { data, error } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });

      if (error || !data?.user) {
        throw new apiError(
          error?.message ||
            "Accesso non riuscito: controlla email e password oppure registrati.",
          401
        );
      }

      const loggedUser = {
        id: data.user.id,
        email: data.user.email || cleanEmail,
        name:
          data.user.user_metadata?.name ||
          data.user.email?.split("@")[0] ||
          "Utente",
      };

      if (!data.session) {
        setLocalSessionUser(loggedUser);
      } else {
        clearLocalSessionUser();
      }

      return {
        data: {
          user: loggedUser,
          session: data.session || null,
        },
      };
    }

    if (url.includes("/auth/logout")) {
      clearGuestStorage();
      clearLocalSessionUser();
      try {
        await supabase.auth.signOut();
      } catch {}
      return { data: { success: true } };
    }

    const ctx = await getStorageContexts();

    if (url.includes("/profile")) {
      const existing = readUserJson(ctx, "_profile") || {};
      const updated = {
        ...defaultProfile,
        ...existing,
        ...body,
        completed: true,
        onboarding_completed: true,
      };
      writeUserJson(ctx, "_profile", updated);

      let nextPlan = readUserJson(ctx, "_plan");
      if (!nextPlan || body?.regeneratePlan === true) {
        nextPlan = buildPlanFromProfile(updated, { seed: 1 });
        writeUserJson(ctx, "_plan", nextPlan);
      } else {
        nextPlan = normalizePlanObj(nextPlan);
        writeUserJson(ctx, "_plan", nextPlan);
      }

      await pushCloudState(ctx, { profile: updated, plan: nextPlan });
      return { data: updated };
    }

    if (url.includes("/meals/eaten")) {
      const list = Array.isArray(readUserJson(ctx, "_eaten"))
        ? readUserJson(ctx, "_eaten")
        : [];
      const planDay = body?.planDay;
      const mealKey = body?.mealKey;
      const filtered = list.filter(
        (e) => !(e.planDay === planDay && e.mealKey === mealKey)
      );
      const updated = [
        ...filtered,
        {
          planDay,
          mealKey,
          meal: body?.meal ? normalizeMealTotals(body.meal) : null,
          eatenAt: new Date().toISOString(),
        },
      ];
      writeUserJson(ctx, "_eaten", updated);
      await pushCloudState(ctx, { eaten_meals: updated });
      return { data: { eaten: updated } };
    }

    if (url.includes("/plan/custom-meal")) {
      const {
        day,
        mealKey,
        ingredients = "",
        currentMeal = {},
        onlyThese = false,
      } = body;

      const rawSegments = String(ingredients)
        .split(/[,;\n+]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      if (rawSegments.length === 0) {
        return { data: { meal: normalizeMealTotals(currentMeal) } };
      }

      const finalCalc = computeMealFromItems(rawSegments, 1);
      const parsedInputNames = rawSegments
        .map((s) => parseIngredientEntry(s, 1)?.name)
        .filter(Boolean);

      const customMeal = normalizeMealTotals({
        ...currentMeal,
        key: mealKey || currentMeal.key,
        title: cleanTypos(`Pasto con ${parsedInputNames.join(", ")}`),
        items: finalCalc.formattedItems,
        calories: finalCalc.calories,
        protein: finalCalc.protein,
        carbs: finalCalc.carbs,
        fats: finalCalc.fats,
        recipe: cleanTypos(
          `Prepara il pasto usando: ${finalCalc.formattedItems.join(", ")}.`
        ),
        custom: true,
        added: [],
        note: onlyThese
          ? "Porzioni calcolate solo con i tuoi ingredienti"
          : "Pasto calcolato con i tuoi ingredienti",
      });

      await updateMealInSavedPlan(ctx, day, mealKey, customMeal);

      return { data: { meal: customMeal } };
    }

    if (url.includes("/plan/alternative")) {
      const { day, mealKey, currentMeal = {} } = body;
      const altPool = [
        {
          title: "Bowl di fiocchi d'avena, albume e mela",
          items: [
            "70 g fiocchi d'avena",
            "150 g albume",
            "120 g mela",
            "10 g mandorle",
          ],
          recipe:
            "Cuoci avena e albume in padella antiaderente e servi con mela e mandorle.",
        },
        {
          title: "Crepes proteiche con yogurt greco e frutti rossi",
          items: [
            "60 g farina d'avena",
            "120 g albume",
            "150 g yogurt greco 0%",
            "100 g frutti di bosco",
          ],
          recipe:
            "Prepara le crepes e farcisci con yogurt greco e frutti di bosco.",
        },
        {
          title: "Pane integrale tostato con uova e avocado",
          items: ["90 g pane integrale", "100 g uova", "60 g avocado"],
          recipe: "Tosta il pane e accompagna con uova e avocado a fette.",
        },
      ].map(normalizeMealTotals);

      const picked =
        altPool.find((a) => a.title !== currentMeal.title) || altPool[0];

      const alternativeMeal = normalizeMealTotals({
        ...currentMeal,
        ...picked,
        key: mealKey || currentMeal.key,
        custom: false,
      });

      if (day && mealKey) {
        await updateMealInSavedPlan(ctx, day, mealKey, alternativeMeal);
      }

      return {
        data: {
          alternative: alternativeMeal,
        },
      };
    }

    if (url.includes("/plan/rest-day")) {
      const { day } = body;
      const savedPlan = normalizePlanObj(
        readUserJson(ctx, "_plan") || buildPlanFromProfile({})
      );
      const updatedDays = (savedPlan.days || []).map((d) => {
        if (d.day !== day) return normalizeDayObj(d);
        const updatedMeals = (d.meals || []).map((m) => {
          const base = normalizeMealTotals(m);
          const newCarbs = round1(Math.max(3, (base.carbs || 0) * 0.75));
          const newProtein = round1(base.protein || 0);
          const newFats = round1(base.fats || 0);
          return {
            ...base,
            carbs: newCarbs,
            calories: calcKcalFromMacros(newProtein, newCarbs, newFats),
          };
        });
        return normalizeDayObj({
          ...d,
          dayType: "riposo",
          skippedTraining: true,
          meals: updatedMeals,
        });
      });
      const updatedPlan = normalizePlanObj({ ...savedPlan, days: updatedDays });
      writeUserJson(ctx, "_plan", updatedPlan);
      await pushCloudState(ctx, { plan: updatedPlan });
      return {
        data: {
          day: updatedDays.find((d) => d.day === day),
          note: "Giornata adattata a riposo.",
        },
      };
    }

    if (url.includes("/plan/eat-out")) {
      const { day, mealKey, description } = body;
      const savedPlan = normalizePlanObj(
        readUserJson(ctx, "_plan") || buildPlanFromProfile({})
      );
      const updatedDays = (savedPlan.days || []).map((d) => {
        if (d.day !== day) return normalizeDayObj(d);
        return normalizeDayObj({
          ...d,
          meals: (d.meals || []).map((m) =>
            m.key === mealKey
              ? {
                  ...m,
                  eatOut: true,
                  rebalanced: true,
                  title: cleanTypos(description) || "Pasto fuori casa",
                }
              : m
          ),
        });
      });
      const updatedPlan = normalizePlanObj({ ...savedPlan, days: updatedDays });
      writeUserJson(ctx, "_plan", updatedPlan);
      await pushCloudState(ctx, { plan: updatedPlan });
      return {
        data: {
          day: updatedDays.find((d) => d.day === day),
          note: "Pasto fuori casa registrato.",
        },
      };
    }

    if (url.includes("/plan/generate")) {
      const savedProfile = readUserJson(ctx, "_profile") || {};
      const mergedProfile = { ...defaultProfile, ...savedProfile };
      const existingPlan = readUserJson(ctx, "_plan");
      const nextSeed = ((Number(existingPlan?.seed) || 0) + 1) % 10;

      const generatedPlan = normalizePlanObj({
        ...buildPlanFromProfile(mergedProfile, { seed: nextSeed }),
        seed: nextSeed,
      });
      writeUserJson(ctx, "_plan", generatedPlan);
      await pushCloudState(ctx, { plan: generatedPlan });
      return { data: { status: "ready", plan: generatedPlan } };
    }

    if (url.includes("/plan")) {
      if (body?.plan && typeof body.plan === "object") {
        const cleanPlan = normalizePlanObj(body.plan);
        writeUserJson(ctx, "_plan", cleanPlan);
        await pushCloudState(ctx, { plan: cleanPlan });
        return { data: { status: "ready", plan: cleanPlan } };
      }
      if (body?.days) {
        const cleanPlan = normalizePlanObj(body);
        writeUserJson(ctx, "_plan", cleanPlan);
        await pushCloudState(ctx, { plan: cleanPlan });
        return { data: { status: "ready", plan: cleanPlan } };
      }
      const savedPlan = normalizePlanObj(
        readUserJson(ctx, "_plan") || defaultPlan
      );
      return { data: { status: "ready", plan: savedPlan } };
    }

    if (url.includes("/diary")) {
      const saved = readUserJson(ctx, "_diary") || [];
      const newEntry = {
        id: Date.now().toString(),
        createdAt: new Date().toISOString(),
        ...body,
      };
      const updated = [newEntry, ...(Array.isArray(saved) ? saved : [])];
      writeUserJson(ctx, "_diary", updated);
      return { data: newEntry };
    }

    if (url.includes("/favorites")) {
      const saved = readUserJson(ctx, "_favs") || [];
      const list = Array.isArray(saved) ? saved : [];
      const exists = list.some((item) => item.id === body.id);
      const updated = exists
        ? list.filter((item) => item.id !== body.id)
        : [...list, body];
      writeUserJson(ctx, "_favs", updated);
      return { data: { favorites: updated } };
    }

    if (url.includes("/shopping-list") || url.includes("/shopping")) {
      currentShoppingPoolIndex =
        (currentShoppingPoolIndex + 1) % shoppingPools.length;
      const categories =
        body?.categories || shoppingPools[currentShoppingPoolIndex];
      writeUserJson(ctx, "_shopping", categories);
      return { data: { categories } };
    }

    if (url.includes("/recipes/light")) {
      const saved = readUserJson(ctx, "_recipes") || initialRecipes;
      const list = Array.isArray(saved) ? saved : initialRecipes;
      const nextRecipe =
        extraRecipesPool.find((r) => !list.some((s) => s.id === r.id)) ||
        extraRecipesPool[0];
      const updated = list.some((s) => s.id === nextRecipe.id)
        ? list
        : [...list, nextRecipe];
      writeUserJson(ctx, "_recipes", updated);
      return { data: { recipes: updated } };
    }

    return { data: { success: true } };
  },

  put: async (url, body = {}) => {
    return api.post(url, body);
  },

  delete: async (url, config = {}) => {
    const ctx = await getStorageContexts();
    if (url.includes("/meals/eaten")) {
      const planDay = config?.params?.planDay;
      const mealKey = config?.params?.mealKey;
      const list = Array.isArray(readUserJson(ctx, "_eaten"))
        ? readUserJson(ctx, "_eaten")
        : [];
      const updated =
        planDay && mealKey
          ? list.filter(
              (e) => !(e.planDay === planDay && e.mealKey === mealKey)
            )
          : [];
      writeUserJson(ctx, "_eaten", updated);
      await pushCloudState(ctx, { eaten_meals: updated });
      return { data: { eaten: updated } };
    }
    if (url.includes("/diary")) {
      const id = url.split("/").pop();
      const saved = readUserJson(ctx, "_diary") || [];
      const list = Array.isArray(saved) ? saved : [];
      const updated = list.filter((item) => String(item.id) !== String(id));
      writeUserJson(ctx, "_diary", updated);
    }
    return { data: { success: true } };
  },
};

export default api;