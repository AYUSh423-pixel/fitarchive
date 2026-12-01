import type {
  AiConfig,
  DatabaseState,
  FoodItem,
  FoodLog,
  FoodUnit,
  MealPlanDay,
  MealSlot,
} from '@/types/nutrifit';
import { extractJsonFromAiResponse } from '@/lib/json-helper';
import { todayIsoDate } from '@/lib/db/local-store';

export interface ScannedCandidateItem {
  tempId: string;
  foodId?: string;
  name: string;
  quantity: number;
  unit: FoodUnit;
  weightGrams: number;
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  oilGheeGrams: number;
  confidence: 'high' | 'medium' | 'low';
  sharePct: number;
  cookingNotes?: string;
}

export interface PhotoScanResult {
  mode: string;
  dishTitle: string;
  cuisineLabel: string;
  items: ScannedCandidateItem[];
  clarifyingQuestions: string[];
  disclaimer: string;
}

// Vidhyantra custom API: POST /api/v1/chat/ → { model, reply }
// Response field is "reply" not choices[0].message.content
const VIDHYANTRA_HOST = 'vidhyantra.online';
const DEFAULT_VIDHYANTRA_KEY = 'vdk_eyAml9DSFSVzTIUOH5Pi47p_W7AShio5t1S5ZpbpKqA';
const DEFAULT_VIDHYANTRA_BASE_URL = 'https://www.vidhyantra.online/api/v1';

export function normalizeVidhyantraUrl(baseUrl?: string): string {
  let url = (baseUrl || DEFAULT_VIDHYANTRA_BASE_URL).trim();
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    url = `https://${url}`;
  }
  url = url.replace(/\/+$/, '');
  if (!url.includes('/api/v1')) {
    url = `${url}/api/v1`;
  }
  if (!url.endsWith('/chat')) {
    url = `${url}/chat/`;
  } else if (!url.endsWith('/chat/')) {
    url = `${url}/`;
  }
  return url;
}

export function isVidhyantra(baseUrl?: string, provider?: string, apiKey?: string): boolean {
  if (provider === 'custom' && (!baseUrl || baseUrl.includes('vidhyantra'))) return true;
  if (baseUrl && (baseUrl.toLowerCase().includes('vidhyantra.online') || baseUrl.toLowerCase().includes('vidhyantra'))) return true;
  if (apiKey && apiKey.startsWith('vdk_')) return true;
  return false;
}

function isVidhyantraUrl(baseUrl: string) {
  return isVidhyantra(baseUrl);
}

export async function callVidhyantraChat(
  messages: Array<{ role: string; content: string }>,
  apiKey: string,
  baseUrl: string,
  model: string,
  imageBase64?: string,
  mimeType?: string
): Promise<string | null> {
  const chatUrl = normalizeVidhyantraUrl(baseUrl);

  // Valid Vidhyantra models — default to 'sol' (GPT-6 flagship, most capable)
  const VALID_MODELS = ['sol', 'terra', 'chatgpt56', 'ultra', 'quick', 'code'];
  const vidhyantraModel = VALID_MODELS.includes(model) ? model : 'sol';

  // Vidhyantra API uses a single "message" string field (not OpenAI messages array)
  // Combine system context + multi-turn dialog into one cohesive prompt string
  const systemMsg = messages.find((m) => m.role === 'system');
  const dialogTurns = messages.filter((m) => m.role !== 'system');

  let formattedDialog = '';
  if (dialogTurns.length > 1) {
    formattedDialog = dialogTurns
      .map((t) => `${t.role === 'user' ? 'User' : 'Dietitian'}: ${t.content}`)
      .join('\n\n');
  } else if (dialogTurns.length === 1) {
    formattedDialog = dialogTurns[0]?.content || '';
  }

  const combined = systemMsg
    ? `${systemMsg.content}\n\n=== CONVERSATION ===\n${formattedDialog}`
    : formattedDialog;

  // Build request body with optional image
  const requestBody: Record<string, any> = {
    model: vidhyantraModel,
    message: combined,
  };

  if (imageBase64) {
    requestBody.image = `data:${mimeType || 'image/jpeg'};base64,${imageBase64}`;
    console.log('[Vidhyantra] Image attached to request, data URI length:', requestBody.image.length);
  } else {
    console.log('[Vidhyantra] WARNING: No image provided in request!');
  }

  console.log('[Vidhyantra] Sending request to:', chatUrl);
  console.log('[Vidhyantra] Request body keys:', Object.keys(requestBody));
  console.log('[Vidhyantra] Model:', vidhyantraModel);

  try {
    const sanitizedKey = (apiKey || DEFAULT_VIDHYANTRA_KEY).trim().replace(/^["']|["']$/g, '');

    const res = await fetch(chatUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${sanitizedKey}`,
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(15000),
    });

    console.log('[Vidhyantra] Response status:', res.status);

    if (!res.ok) {
      const errorText = await res.text();
      console.error('[Vidhyantra] API error:', res.status, errorText);
      const isDefault = !apiKey || apiKey === DEFAULT_VIDHYANTRA_KEY;
      const keyHint = isDefault 
        ? 'No AI_API_KEY received from Vercel environment (fell back to default key)'
        : `Key sent: ${sanitizedKey.slice(0, 6)}...${sanitizedKey.slice(-4)}`;
      try {
        const parsed = JSON.parse(errorText);
        if (parsed.error) {
          return `⚠️ Vidhyantra AI (${res.status}): ${parsed.error} [${keyHint}]`;
        }
      } catch {}
      return `⚠️ Vidhyantra AI (${res.status}): ${errorText.slice(0, 120)} [${keyHint}]`;
    }
    const data = await res.json();
    console.log('[Vidhyantra] Response data keys:', Object.keys(data));
    console.log('[Vidhyantra] Raw reply:', data?.reply?.substring(0, 500));
    return data?.reply || null;
  } catch (err) {
    console.error('[Vidhyantra] API fetch error:', err);
    return null;
  }
}

export function resolveAiCredentials(config?: AiConfig) {
  let baseUrl = config?.baseUrl || process.env.AI_BASE_URL || '';
  let model = config?.model || process.env.AI_MODEL || '';
  let provider = config?.provider || (process.env.AI_PROVIDER as any);
  let apiKey = config?.apiKey || process.env.AI_API_KEY || '';

  const isGeminiKey = (k?: string) => Boolean(k && (k.startsWith('AIza') || k.startsWith('AQ.')));

  // 1. If baseUrl points to Vidhyantra or provider is explicitly custom/Vidhyantra
  if (isVidhyantra(baseUrl, provider, apiKey)) {
    provider = 'custom';
    if (!baseUrl) baseUrl = DEFAULT_VIDHYANTRA_BASE_URL;
    if (!model) model = 'sol';

    // If apiKey is empty or was populated with a Gemini key, pick the Vidhyantra/OpenAI key!
    if (!apiKey || isGeminiKey(apiKey)) {
      if (process.env.OPENAI_API_KEY && !isGeminiKey(process.env.OPENAI_API_KEY)) {
        apiKey = process.env.OPENAI_API_KEY;
      } else if (process.env.AI_API_KEY && !isGeminiKey(process.env.AI_API_KEY)) {
        apiKey = process.env.AI_API_KEY;
      } else {
        apiKey = DEFAULT_VIDHYANTRA_KEY;
      }
    }
    return { provider, apiKey, model, baseUrl };
  }

  // 2. If provider is gemini or apiKey is explicitly a Gemini key
  if (provider === 'gemini' || isGeminiKey(apiKey) || (!apiKey && process.env.GEMINI_API_KEY && !process.env.OPENAI_API_KEY)) {
    provider = 'gemini';
    apiKey = apiKey || process.env.GEMINI_API_KEY || '';
    if (!model) model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    return { provider, apiKey, model, baseUrl: '' };
  }

  // 3. Fallback for other providers
  if (!apiKey) {
    if (process.env.OPENAI_API_KEY) {
      apiKey = process.env.OPENAI_API_KEY;
      provider = 'openai';
    } else if (process.env.GROQ_API_KEY) {
      apiKey = process.env.GROQ_API_KEY;
      provider = 'groq';
    } else if (process.env.GEMINI_API_KEY) {
      apiKey = process.env.GEMINI_API_KEY;
      provider = 'gemini';
    } else {
      apiKey = DEFAULT_VIDHYANTRA_KEY;
      provider = 'custom';
      baseUrl = DEFAULT_VIDHYANTRA_BASE_URL;
      model = 'sol';
    }
  }

  if (!baseUrl) {
    if (provider === 'custom') baseUrl = DEFAULT_VIDHYANTRA_BASE_URL;
    else if (provider === 'openai') baseUrl = 'https://api.openai.com/v1';
    else if (provider === 'groq') baseUrl = 'https://api.groq.com/openai/v1';
    else if (provider === 'openrouter') baseUrl = 'https://openrouter.ai/api/v1';
  }

  if (!model) {
    if (provider === 'custom') model = 'sol';
    else if (provider === 'gemini') model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    else if (provider === 'groq') model = 'llama-3.3-70b-versatile';
    else if (provider === 'openrouter') model = 'google/gemini-2.0-flash-001';
    else model = 'gpt-4o-mini';
  }

  return { provider, apiKey, model, baseUrl };
}

export async function analyzeFoodPhoto(
  base64Image: string,
  mimeType: string,
  foods: FoodItem[],
  hintText?: string,
  config?: AiConfig
): Promise<PhotoScanResult> {
  const isGeminiKey = (k?: string) => Boolean(k && (k.startsWith('AIza') || k.startsWith('AQ.')));

  // Resolve primary vision provider cleanly without misrouting Vidhyantra/OpenAI keys to Gemini
  const resolved = resolveAiCredentials(config);
  const envGeminiKey = process.env.GEMINI_API_KEY && isGeminiKey(process.env.GEMINI_API_KEY)
    ? process.env.GEMINI_API_KEY
    : '';

  // Build ordered list of vision-capable attempts (Gemini first if an actual Gemini key exists, then configured provider)
  const attempts: Array<{ provider: string; apiKey: string; model: string; baseUrl: string }> = [];

  if (base64Image && envGeminiKey) {
    attempts.push({
      provider: 'gemini',
      apiKey: envGeminiKey,
      model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      baseUrl: '',
    });
  } else if (base64Image && config?.provider === 'gemini' && isGeminiKey(config?.apiKey)) {
    attempts.push({
      provider: 'gemini',
      apiKey: config.apiKey,
      model: config.model || 'gemini-2.5-flash',
      baseUrl: '',
    });
  }

  if (
    resolved.apiKey &&
    (resolved.provider === 'gemini' ||
      resolved.provider === 'openai' ||
      resolved.provider === 'openrouter' ||
      isVidhyantra(resolved.baseUrl, resolved.provider, resolved.apiKey))
  ) {
    const alreadyAdded = attempts.some((a) => a.provider === resolved.provider && a.apiKey === resolved.apiKey);
    if (!alreadyAdded) {
      attempts.push(resolved);
    }
  }

  const prompt = `You are an expert pure-vegetarian Indian nutritionist AI specializing in homemade Indian cuisine, mixed thalis, street food, and everyday meals. Analyze this food photo${hintText ? ` (user hint: "${hintText}")` : ''}.

RULES:
- PURE VEGETARIAN ONLY — no eggs, no meat, no fish, no seafood. User is strictly vegetarian.
- Mixed Indian dishes (thalis, sabzi + dal + rice + roti) can look visually similar — look closely at textures, colors, and garnishes, and separate EVERY visible item (roti, dal, sabzi, rice, raita, salad, chutney).
- Use realistic Indian cooking method awareness:
  • Roti/phulka on tawa: 2–3g ghee each unless clearly dry
  • Dal/curry: 10–15g oil/ghee per bowl for tempering (tadka)
  • Sabzi (dry like bhindi/aloo gobi): 8–12g oil per bowl; Sabzi (gravy): 12–18g oil per bowl
  • Poha/upma/fried rice/pulao: 6–12g oil/ghee per bowl
  • Fried items / street food / junk food (samosa, puri, pizza, burger, fries): 12–25g oil/fat
  • Salad/raita/kachumber: 0–2g oil only
- If the user hint specifies an item, treat it as definitely present and accurately portioned.
- Output STRICT valid JSON only — no markdown, no preamble, no commentary.

Respond ONLY in this exact JSON shape:
{
  "dishTitle": "short descriptive title",
  "cuisineLabel": "e.g. Homemade Gujarati Thali / North Indian Dinner / South Indian Breakfast / Street Food",
  "cookingMethod": "tawa-cooked|pressure-cooked|deep-fried|air-fried|raw|grilled|steamed|stir-fried",
  "items": [
    {
      "name": "Food Name in English",
      "quantity": 1,
      "unit": "bowl|piece|g|cup|tbsp|tsp|serving|slice",
      "weightGrams": 150,
      "calories": 200,
      "proteinG": 10,
      "carbsG": 25,
      "fatG": 6,
      "oilGheeGrams": 8,
      "confidence": "high|medium|low",
      "sharePct": 35,
      "cookingNotes": "e.g. tawa-fried with 2g ghee, home-style tadka"
    }
  ],
  "clarifyingQuestions": ["Ask about any ambiguous mixed sabzi/dal or extra ghee/butter"],
  "disclaimer": "Estimates for home-cooked/street portions. Confirm items & ghee/oil amounts."
}`;

  for (const attempt of attempts) {
    const { provider, apiKey, model, baseUrl } = attempt;
    try {
      let jsonText: string | null = null;

      if (provider === 'gemini') {
        const parts: Array<Record<string, unknown>> = [{ text: prompt }];
        if (base64Image) {
          parts.push({ inlineData: { mimeType: mimeType || 'image/jpeg', data: base64Image } });
        }
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts }],
              generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
            }),
            signal: AbortSignal.timeout(20000),
          }
        );

        if (res.ok) {
          const data = await res.json();
          jsonText = data?.candidates?.[0]?.content?.parts?.[0]?.text || null;
        }
      } else if (isVidhyantra(baseUrl, provider, apiKey)) {
        const analysisPrompt = hintText
          ? `${prompt}\n\nThe user described their meal as: "${hintText}".\nIdentify all food items present, estimate weights and portions for typical Indian household/restaurant serving sizes, and calculate macros including realistic oil/ghee. Return ONLY the JSON described above.`
          : prompt;

        jsonText = await callVidhyantraChat(
          [{ role: 'user', content: analysisPrompt }],
          apiKey,
          baseUrl,
          model,
          base64Image || undefined,
          mimeType
        );
      } else {
        const targetUrl = `${(baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')}/chat/completions`;
        const contentPayload: unknown = base64Image
          ? [
              { type: 'text', text: prompt },
              {
                type: 'image_url',
                image_url: { url: `data:${mimeType || 'image/jpeg'};base64,${base64Image}` },
              },
            ]
          : prompt;

        const res = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            ...(provider === 'openrouter' ? { 'HTTP-Referer': 'https://nutrifit.app', 'X-Title': 'NutriFit AI' } : {}),
          },
          body: JSON.stringify({
            model: model || 'gpt-4o-mini',
            messages: [{ role: 'user', content: contentPayload }],
            response_format: { type: 'json_object' },
            temperature: 0.2,
          }),
          signal: AbortSignal.timeout(20000),
        });

        if (res.ok) {
          const data = await res.json();
          jsonText = data?.choices?.[0]?.message?.content || null;
        }
      }

      if (jsonText) {
        const parsed = extractJsonFromAiResponse(jsonText);
        if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
          const items: ScannedCandidateItem[] = parsed.items.map((it: ScannedCandidateItem, idx: number) => ({
            ...it,
            tempId: `scan-${Date.now()}-${idx}`,
          }));
          return {
            mode: provider,
            dishTitle: parsed.dishTitle || 'Scanned Indian Meal',
            cuisineLabel: parsed.cuisineLabel || 'Homemade Indian • Estimated',
            items,
            clarifyingQuestions: parsed.clarifyingQuestions || [
              'Was extra ghee or butter added on top of the roti/dal?',
            ],
            disclaimer:
              'Photo-based nutrition values are AI estimates. Please confirm or edit mixed items before saving.',
          };
        }
      }
    } catch (err) {
      console.warn(`[analyzeFoodPhoto] Attempt with ${provider} failed:`, err);
    }
  }

  // Labelled local fallback based on hintText or standard balanced veg thali
  const lower = (hintText || '').toLowerCase();
  if (lower) {
    const parsed = parseNaturalLanguageFood(hintText || '', foods);
    if (parsed.items.length > 0) {
      const totalCal = parsed.items.reduce((s, i) => s + i.calories, 0) || 1;
      return {
        mode: 'local_estimate',
        dishTitle: parsed.items.map((i) => i.name.split('(')[0].trim()).slice(0, 2).join(' & '),
        cuisineLabel: 'Local Estimate Mode (Add GEMINI_API_KEY for live vision)',
        items: parsed.items.map((it, idx) => ({
          tempId: `scan-local-${idx}`,
          foodId: it.foodId,
          name: it.name,
          quantity: it.quantity,
          unit: it.unit,
          weightGrams: it.weightGrams,
          calories: it.calories,
          proteinG: it.proteinG,
          carbsG: it.carbsG,
          fatG: it.fatG,
          oilGheeGrams: it.oilGheeGrams,
          confidence: 'medium',
          sharePct: Math.round((it.calories / totalCal) * 100),
        })),
        clarifyingQuestions: parsed.clarifyingQuestions,
        disclaimer:
          'Running in Local Estimate Mode (no GEMINI_API_KEY configured). Please confirm or edit each item and ghee/oil quantity before saving.',
      };
    }
  }

  // Default recognizable Indian veg thali candidate set for user confirmation
  return {
    mode: 'local_estimate',
    dishTitle: 'Paneer & Jeera Rice Thali',
    cuisineLabel: 'Local Estimate Mode • Confirm & Edit Items',
    items: [
      {
        tempId: 'scan-1',
        foodId: 'food-grilled-paneer-tikka',
        name: 'Paneer Curry / Grilled Paneer',
        quantity: 1,
        unit: 'bowl',
        weightGrams: 150,
        calories: 255,
        proteinG: 19,
        carbsG: 8,
        fatG: 16,
        oilGheeGrams: 5,
        confidence: 'medium',
        sharePct: 35,
      },
      {
        tempId: 'scan-2',
        foodId: 'food-jeera-rice',
        name: 'Jeera Basmati Rice',
        quantity: 1,
        unit: 'bowl',
        weightGrams: 140,
        calories: 185,
        proteinG: 3.8,
        carbsG: 38,
        fatG: 2.5,
        oilGheeGrams: 2.5,
        confidence: 'medium',
        sharePct: 28,
      },
      {
        tempId: 'scan-3',
        foodId: 'food-kachumber',
        name: 'Greens & Kachumber Salad',
        quantity: 1,
        unit: 'bowl',
        weightGrams: 100,
        calories: 40,
        proteinG: 1.5,
        carbsG: 7.5,
        fatG: 0.3,
        oilGheeGrams: 0,
        confidence: 'high',
        sharePct: 22,
      },
      {
        tempId: 'scan-4',
        foodId: 'food-ghee',
        name: 'Cooking Oil / Ghee Estimate',
        quantity: 1,
        unit: 'tsp',
        weightGrams: 5,
        calories: 45,
        proteinG: 0,
        carbsG: 0,
        fatG: 5,
        oilGheeGrams: 5,
        confidence: 'low',
        sharePct: 15,
      },
    ],
    clarifyingQuestions: [
      'Local Estimate Mode is active (configure GEMINI_API_KEY in .env.local for live photo vision). Do these items match your plate?',
      'How much ghee or cooking oil was used? (1 tsp adds ~45 kcal)',
      'Is your bowl small (~150g) or large (~250g)?',
    ],
    disclaimer:
      'Photo-based estimates are never exact. Unconfirmed estimates are never saved automatically—edit and tap Confirm & Log.',
  };
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  half: 0.5,
  quarter: 0.25,
};

export function parseNaturalLanguageFood(
  transcript: string,
  foods: FoodItem[]
): {
  items: Array<{
    foodId?: string;
    name: string;
    quantity: number;
    unit: FoodUnit;
    weightGrams: number;
    calories: number;
    proteinG: number;
    carbsG: number;
    fatG: number;
    oilGheeGrams: number;
  }>;
  clarifyingQuestions: string[];
} {
  const cleaned = transcript.toLowerCase().trim();
  const segments = cleaned
    .split(/,|\band\b|\bwith\b|\bplus\b/i)
    .map((s) => s.trim())
    .filter(Boolean);

  const keywordMap: Array<{ keywords: string[]; foodId: string; ambiguousHint?: string }> = [
    { keywords: ['roti', 'rotis', 'chapati', 'chapatis', 'phulka', 'rotli'], foodId: 'food-phulka-roti', ambiguousHint: 'Did your rotis have ghee on them?' },
    { keywords: ['paratha', 'parathas'], foodId: 'food-plain-paratha', ambiguousHint: 'Was it plain paratha or stuffed aloo paratha?' },
    { keywords: ['thepla', 'theplas'], foodId: 'food-methi-thepla' },
    { keywords: ['moong dal', 'yellow dal'], foodId: 'food-moong-dal' },
    { keywords: ['toor dal', 'gujarati dal'], foodId: 'food-gujarati-dal' },
    { keywords: ['dal', 'lentil'], foodId: 'food-moong-dal', ambiguousHint: 'Which dal did you have (Moong, Toor, or Masoor)?' },
    { keywords: ['paneer tikka'], foodId: 'food-grilled-paneer-tikka' },
    { keywords: ['palak paneer'], foodId: 'food-palak-paneer' },
    { keywords: ['paneer'], foodId: 'food-paneer-raw', ambiguousHint: 'Was the paneer raw/grilled or cooked in a creamy gravy?' },
    { keywords: ['soya', 'soybean', 'meal maker'], foodId: 'food-soya-curry' },
    { keywords: ['jeera rice'], foodId: 'food-jeera-rice' },
    { keywords: ['fried rice'], foodId: 'food-veg-fried-rice' },
    { keywords: ['pulao', 'pulav'], foodId: 'food-veg-pulao' },
    { keywords: ['biryani'], foodId: 'food-veg-biryani' },
    { keywords: ['curd rice', 'dahi chawal'], foodId: 'food-curd-rice' },
    { keywords: ['lemon rice'], foodId: 'food-lemon-rice' },
    { keywords: ['brown rice'], foodId: 'food-brown-rice' },
    { keywords: ['rice', 'chawal', 'bhat'], foodId: 'food-steamed-rice' },
    { keywords: ['bhindi', 'okra', 'ladyfinger'], foodId: 'food-bhindi-masala' },
    { keywords: ['aloo gobi', 'gobi'], foodId: 'food-aloo-gobi' },
    { keywords: ['baingan', 'bharta', 'eggplant'], foodId: 'food-baingan-bharta' },
    { keywords: ['mix veg', 'mixed veg', 'sabzi', 'subzi'], foodId: 'food-mix-veg-sabzi', ambiguousHint: 'Which vegetable sabzi did you have?' },
    { keywords: ['lauki', 'dudhi', 'bottle gourd'], foodId: 'food-lauki-sabzi' },
    { keywords: ['methi aloo', 'aloo methi'], foodId: 'food-methi-aloo' },
    { keywords: ['cabbage', 'patta gobi'], foodId: 'food-cabbage-peas' },
    { keywords: ['mushroom'], foodId: 'food-mushroom-matar' },
    { keywords: ['poha'], foodId: 'food-poha' },
    { keywords: ['upma'], foodId: 'food-upma' },
    { keywords: ['khichdi'], foodId: 'food-moong-khichdi' },
    { keywords: ['rajma'], foodId: 'food-rajma' },
    { keywords: ['chole bhature', 'bhature'], foodId: 'food-chole-bhature' },
    { keywords: ['chole', 'chana'], foodId: 'food-chole' },
    { keywords: ['curd', 'dahi', 'yogurt'], foodId: 'food-curd-dahi' },
    { keywords: ['greek yogurt', 'hung curd'], foodId: 'food-greek-yogurt' },
    { keywords: ['milk', 'doodh'], foodId: 'food-milk-toned' },
    { keywords: ['chaas', 'buttermilk'], foodId: 'food-chaas' },
    { keywords: ['besan chilla', 'chilla'], foodId: 'food-besan-chilla' },
    { keywords: ['moong chilla', 'moong dal chilla'], foodId: 'food-moong-chilla' },
    { keywords: ['dhokla'], foodId: 'food-dhokla' },
    { keywords: ['idli'], foodId: 'food-idli' },
    { keywords: ['masala dosa'], foodId: 'food-masala-dosa' },
    { keywords: ['uttapam'], foodId: 'food-uttapam' },
    { keywords: ['dosa'], foodId: 'food-plain-dosa' },
    { keywords: ['pizza'], foodId: 'food-veg-pizza' },
    { keywords: ['burger'], foodId: 'food-veg-burger' },
    { keywords: ['fries', 'french fries'], foodId: 'food-french-fries' },
    { keywords: ['samosa'], foodId: 'food-samosa' },
    { keywords: ['vada pav'], foodId: 'food-vada-pav' },
    { keywords: ['pav bhaji'], foodId: 'food-pav-bhaji' },
    { keywords: ['pani puri', 'golgappa'], foodId: 'food-pani-puri' },
    { keywords: ['momo', 'momos'], foodId: 'food-veg-momos' },
    { keywords: ['maggi', 'noodles'], foodId: 'food-maggi-noodles' },
    { keywords: ['gulab jamun'], foodId: 'food-gulab-jamun' },
    { keywords: ['ice cream'], foodId: 'food-ice-cream' },
    { keywords: ['chips', 'lays'], foodId: 'food-potato-chips' },
    { keywords: ['cold drink', 'coke', 'pepsi', 'cola', 'soda'], foodId: 'food-cold-drink' },
    { keywords: ['banana'], foodId: 'food-banana' },
    { keywords: ['apple'], foodId: 'food-apple' },
    { keywords: ['salad', 'kachumber'], foodId: 'food-kachumber' },
    { keywords: ['whey', 'protein shake'], foodId: 'food-whey-protein' },
    { keywords: ['ghee'], foodId: 'food-ghee' },
    { keywords: ['makhana'], foodId: 'food-roasted-makhana' },
    { keywords: ['chai', 'tea'], foodId: 'food-masala-chai' },
  ];

  const items: ReturnType<typeof parseNaturalLanguageFood>['items'] = [];
  const clarifyingQuestions: string[] = [];

  for (const seg of segments) {
    const matchEntry = keywordMap.find((m) => m.keywords.some((kw) => seg.includes(kw)));
    if (!matchEntry) continue;
    const food = foods.find((f) => f.id === matchEntry.foodId);
    if (!food) continue;

    // Extract numeric quantity
    let qty = 1;
    let unit: FoodUnit = food.servingUnit;
    const numMatch = seg.match(/(\d+(\.\d+)?)/);
    if (numMatch) {
      qty = parseFloat(numMatch[1]);
    } else {
      for (const [word, val] of Object.entries(NUMBER_WORDS)) {
        if (new RegExp(`\\b${word}\\b`).test(seg)) {
          qty = val;
          break;
        }
      }
    }

    // Check if grams/ml specified
    let multiplier = qty / (food.servingSize || 1);
    if (/\b(g|gm|gms|gram|grams)\b/.test(seg)) {
      unit = 'g';
      multiplier = qty / food.weightGrams;
    } else if (/\b(ml|millilitre|millilitres)\b/.test(seg)) {
      unit = 'ml';
      multiplier = qty / food.weightGrams;
    } else if (/\b(bowl|katori)\b/.test(seg)) {
      unit = 'bowl';
      multiplier = food.servingUnit === 'bowl' ? qty : (qty * 150) / food.weightGrams;
    } else if (/\bcup\b/.test(seg)) {
      unit = 'cup';
      multiplier = food.servingUnit === 'cup' ? qty : (qty * 200) / food.weightGrams;
    } else if (/\b(tbsp|tablespoon)\b/.test(seg)) {
      unit = 'tbsp';
      multiplier = (qty * 15) / food.weightGrams;
    } else if (/\b(tsp|teaspoon)\b/.test(seg)) {
      unit = 'tsp';
      multiplier = (qty * 5) / food.weightGrams;
    }

    items.push({
      foodId: food.id,
      name: food.name,
      quantity: qty,
      unit,
      weightGrams: Math.round(food.weightGrams * multiplier),
      calories: Math.round(food.calories * multiplier),
      proteinG: Number((food.proteinG * multiplier).toFixed(1)),
      carbsG: Number((food.carbsG * multiplier).toFixed(1)),
      fatG: Number((food.fatG * multiplier).toFixed(1)),
      oilGheeGrams: Number((food.oilOrGheeIncludedG * multiplier).toFixed(1)),
    });

    if (matchEntry.ambiguousHint && !clarifyingQuestions.includes(matchEntry.ambiguousHint)) {
      clarifyingQuestions.push(matchEntry.ambiguousHint);
    }
  }

  if (items.length === 0) {
    clarifyingQuestions.push(
      'I could not match specific foods from that phrase. Try something like "2 rotis, 1 bowl moong dal, and 100g paneer".'
    );
  }

  return { items, clarifyingQuestions };
}

export interface DescribeClarifyingQuestion {
  id: string;
  question: string;
  options: string[];
}

export interface DescribeFoodResult {
  mode: string;
  dishTitle: string;
  items: ScannedCandidateItem[];
  clarifyingQuestions?: DescribeClarifyingQuestion[];
  digestionInfo: {
    digestionTime: string;
    heavinessLevel: 'Light' | 'Moderate' | 'Heavy / Junk';
    gutNotes: string;
  };
  recoveryPlan: {
    hydrationTip: string;
    nextMealTip: string;
    activityTip: string;
    balanceSummary: string;
  };
}

export async function describeAndAnalyzeFood(
  description: string,
  foods: FoodItem[],
  config?: AiConfig,
  clarifications?: string
): Promise<DescribeFoodResult> {
  const { provider, apiKey, model, baseUrl } = resolveAiCredentials(config);

  const prompt = `You are an expert Indian Pure-Vegetarian Nutritionist & Gut-Health Coach.
The user ate or wants to log this EXACT food description (it may be a branded fast food like Domino's Choco Lava Cake, a dessert, a homemade Indian dish, vegetable sabzi, rice variety, South Indian item like masala dosa, or street food):
"${description}"
${clarifications ? `\nUSER CLARIFICATIONS / ANSWERS FOR HIGHER ACCURACY:\n"${clarifications}"\nAdjust calories, oil/ghee, portion weights, and digestion time strictly based on these user answers!` : ''}

CRITICAL RULES:
- Analyze the EXACT food/brand/dish the user typed (even if there are minor typos like "domms day loki molten" -> Domino's Choco Lava Molten Cake). NEVER substitute it with an unrelated food like a burger or roti.
- Provide accurate nutrition breakdown (calories, proteinG, carbsG, fatG, oilGheeGrams, weightGrams, unit, quantity). Assume realistic serving sizes if quantity is not specified. Strictly pure-vegetarian (no eggs/meat/fish).
- Generate 2–3 short, helpful clarifyingQuestions with 2–3 clickable options each so the user can refine accuracy (e.g., portion size, oil/ghee/butter amount, restaurant vs homemade, or side chutney/cheese).
- Provide digestion analysis: how long it takes to digest (in hours, or days if heavy fried/junk/sugary food affects water retention/gut transit), heaviness level ("Light", "Moderate", or "Heavy / Junk"), and brief gut notes.
- Provide Maintenance / Recovery Plan ("what to do after eating this to stay on track"):
  - hydrationTip: exact water/jeera-water/chaas advice
  - nextMealTip: what to eat for the next meal to balance macros & hit protein
  - activityTip: step count or light walk recommendation
  - balanceSummary: encouraging 1-line reassurance

Output STRICT valid JSON only — no markdown, no extra text:
{
  "dishTitle": "Short meal title",
  "items": [
    {
      "name": "Food Item Name",
      "quantity": 1,
      "unit": "serving|bowl|piece|g|cup|slice",
      "weightGrams": 180,
      "calories": 350,
      "proteinG": 8.5,
      "carbsG": 52,
      "fatG": 12,
      "oilGheeGrams": 10,
      "confidence": "high|medium",
      "sharePct": 100,
      "cookingNotes": "brief prep/oil note"
    }
  ],
  "clarifyingQuestions": [
    {
      "id": "q1",
      "question": "How was it prepared / portion size?",
      "options": ["Light / Small", "Standard Home / Regular", "Rich / Extra Butter or Large"]
    }
  ],
  "digestionInfo": {
    "digestionTime": "e.g. 3–4 hours (or 12–24 hours for full sodium/oil clearance)",
    "heavinessLevel": "Light|Moderate|Heavy / Junk",
    "gutNotes": "Short explanation of fiber, oil, or fermentation impact"
  },
  "recoveryPlan": {
    "hydrationTip": "e.g. Drink 500 ml warm water or jeera water over the next 2 hours",
    "nextMealTip": "e.g. Keep your next meal light and protein-rich (150g grilled paneer or moong dal)",
    "activityTip": "e.g. Take a 20-minute walk (~2,000 steps) after eating to support digestion",
    "balanceSummary": "One meal never breaks progress—balance the rest of the day with protein and fiber."
  }
}`;

  if (apiKey) {
    try {
      let jsonText: string | null = null;

      if (provider === 'gemini') {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseMimeType: 'application/json', temperature: 0.25 },
            }),
            signal: AbortSignal.timeout(20000),
          }
        );
        if (res.ok) {
          const data = await res.json();
          jsonText = data?.candidates?.[0]?.content?.parts?.[0]?.text || null;
        }
      } else if (isVidhyantra(baseUrl, provider, apiKey)) {
        jsonText = await callVidhyantraChat(
          [{ role: 'user', content: prompt }],
          apiKey,
          baseUrl,
          model
        );
      } else {
        const targetUrl = `${(baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')}/chat/completions`;
        const res = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            ...(provider === 'openrouter' ? { 'HTTP-Referer': 'https://nutrifit.app', 'X-Title': 'NutriFit AI' } : {}),
          },
          body: JSON.stringify({
            model: model || 'gpt-4o-mini',
            messages: [{ role: 'user', content: prompt }],
            response_format: { type: 'json_object' },
            temperature: 0.25,
          }),
          signal: AbortSignal.timeout(20000),
        });
        if (res.ok) {
          const data = await res.json();
          jsonText = data?.choices?.[0]?.message?.content || null;
        }
      }

      if (jsonText) {
        const parsed = extractJsonFromAiResponse(jsonText);
        if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
          const items: ScannedCandidateItem[] = parsed.items.map((it: ScannedCandidateItem, idx: number) => ({
            ...it,
            tempId: `desc-${Date.now()}-${idx}`,
          }));
          return {
            mode: provider,
            dishTitle: parsed.dishTitle || description,
            items,
            clarifyingQuestions: Array.isArray(parsed.clarifyingQuestions)
              ? parsed.clarifyingQuestions
              : [
                  {
                    id: 'portion',
                    question: 'How big was the serving size?',
                    options: ['Small / Half', 'Standard / Regular', 'Large / Extra'],
                  },
                  {
                    id: 'oil',
                    question: 'How much oil, butter, or ghee was used?',
                    options: ['Minimal / Dry', 'Normal Home Style', 'Rich / Restaurant Butter'],
                  },
                ],
            digestionInfo: parsed.digestionInfo || {
              digestionTime: '3–5 hours',
              heavinessLevel: 'Moderate',
              gutNotes: 'Estimated based on standard Indian preparation.',
            },
            recoveryPlan: parsed.recoveryPlan || {
              hydrationTip: 'Drink 300–500 ml water over the next 2 hours.',
              nextMealTip: 'Prioritize lean veg protein (paneer, soya, or dal) in your next meal.',
              activityTip: 'A 15-minute walk after eating helps regulate blood sugar.',
              balanceSummary: 'Logged cleanly—stay consistent with your daily protein and water goals!',
            },
          };
        }
      }
    } catch (err) {
      console.warn('[describeAndAnalyzeFood] AI call failed, using smart local fallback:', err);
    }
  }

  // Smart Local Fallback
  const parsed = parseNaturalLanguageFood(description, foods);
  const lower = description.toLowerCase();
  const isDessert = /choco|lava|molten|cake|brownie|chocolate|gulab jamun|ice cream|pastry|sweet|mithai|cookie|donut|waffle/i.test(lower);
  const isJunk = isDessert || /pizza|burger|fries|samosa|vada pav|pav bhaji|chole bhature|maggi|momos|chips|cola|cold drink|fried|pasta|sandwich|manchurian|chowmein|noodles/i.test(lower);
  const isHeavy = isJunk || /biryani|paratha|dosa|paneer butter|dal makhani|pulao/i.test(lower);

  const fallbackItems: ScannedCandidateItem[] =
    parsed.items.length > 0 && !isDessert
      ? parsed.items.map((it, idx) => ({
          tempId: `desc-local-${idx}`,
          foodId: it.foodId,
          name: it.name,
          quantity: it.quantity,
          unit: it.unit,
          weightGrams: it.weightGrams,
          calories: it.calories,
          proteinG: it.proteinG,
          carbsG: it.carbsG,
          fatG: it.fatG,
          oilGheeGrams: it.oilGheeGrams,
          confidence: 'medium',
          sharePct: Math.round(100 / parsed.items.length),
        }))
      : [
          {
            tempId: 'desc-local-0',
            name: isDessert && /lava|molten/i.test(lower) ? 'Choco Lava Molten Cake (1 pc)' : description.trim().slice(0, 60),
            quantity: 1,
            unit: 'serving',
            weightGrams: isDessert ? 95 : 180,
            calories: isDessert ? 340 : isJunk ? 380 : isHeavy ? 310 : 210,
            proteinG: isDessert ? 5 : isJunk ? 8 : 7,
            carbsG: isDessert ? 44 : isJunk ? 46 : 32,
            fatG: isDessert ? 16 : isJunk ? 17 : 8,
            oilGheeGrams: isDessert ? 12 : isJunk ? 14 : 6,
            confidence: 'medium',
            sharePct: 100,
            cookingNotes: isDessert ? 'Rich chocolate dessert estimate' : 'Estimated serving',
          },
        ];

  return {
    mode: 'local_estimate',
    dishTitle: fallbackItems.map((i) => i.name.split('(')[0].trim()).slice(0, 2).join(' & '),
    items: fallbackItems,
    clarifyingQuestions: [
      {
        id: 'portion',
        question: 'How large was your portion?',
        options: ['Small / Half', 'Regular (1 serving)', 'Large / Double'],
      },
      {
        id: 'prep',
        question: isDessert ? 'Was it restaurant/packaged or homemade?' : 'How much oil/ghee/butter was used?',
        options: isDessert
          ? ['1 standard cup/piece', 'With extra ice cream/sauce', 'Homemade light']
          : ['Light home-style (1 tsp)', 'Medium (2 tsp)', 'Heavy / Restaurant style'],
      },
    ],
    digestionInfo: isJunk
      ? {
          digestionTime: '6–8 hours (1–2 days for full sodium & oil bloat clearance)',
          heavinessLevel: 'Heavy / Junk',
          gutNotes: 'Refined carbs, sodium, and cooking oil slow gastric emptying and can cause temporary water retention.',
        }
      : isHeavy
        ? {
            digestionTime: '4–6 hours',
            heavinessLevel: 'Moderate',
            gutNotes: 'Moderate fats and complex carbs provide steady energy; pair with fiber/curd for smoother digestion.',
          }
        : {
            digestionTime: '2.5–4 hours',
            heavinessLevel: 'Light',
            gutNotes: 'Light home-style vegetarian food digests smoothly without bloating.',
          },
    recoveryPlan: isJunk
      ? {
          hydrationTip: 'Drink 500 ml warm water or jeera/lemon water to flush excess sodium.',
          nextMealTip: 'Make your next meal light & high-protein: 150g grilled paneer/tofu or 1 bowl moong dal + kachumber salad.',
          activityTip: 'Walk 20–25 minutes (~2,000–2,500 steps) within an hour to blunt the glucose spike.',
          balanceSummary: 'One treat meal will not hurt your progress—just hit your protein and water targets for the rest of today!',
        }
      : {
          hydrationTip: 'Drink 1 glass of water or masala chaas 30 minutes after your meal.',
          nextMealTip: 'Add a protein anchor (paneer, soya chunks, hung curd, or whey) in your next meal.',
          activityTip: 'Take a relaxed 10–15 minute walk to aid digestion.',
          balanceSummary: 'Balanced choice! Keep tracking portions and oil/ghee for steady results.',
        },
  };
}

export async function runDietitianChat(
  userMessage: string,
  db: DatabaseState
): Promise<{ reply: string; mode: string }> {
  const today = todayIsoDate();
  const todayLogs = db.foodLogs.filter((l) => l.logDate === today);
  const consumed = todayLogs.reduce(
    (acc, l) => ({
      calories: acc.calories + l.calories,
      proteinG: acc.proteinG + l.proteinG,
      carbsG: acc.carbsG + l.carbsG,
      fatG: acc.fatG + l.fatG,
    }),
    { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 }
  );

  const target = db.nutritionTargets;
  const remCal = Math.round(target.caloriesKcal - consumed.calories);
  const remPro = Math.round(target.proteinG - consumed.proteinG);
  const todayWater = db.waterLogs
    .filter((w) => w.logDate === today)
    .reduce((s, w) => s + w.amountMl, 0);

  const { provider, apiKey, model, baseUrl } = resolveAiCredentials(db.aiConfig);

  if (apiKey) {
    try {
      // Build rich context strings
      const remCarbsG = Math.round(target.carbsG - consumed.carbsG);
      const remFatG = Math.round(target.fatG - consumed.fatG);
      const waterPct = Math.round((todayWater / Math.max(1, target.waterMl)) * 100);

      // Recent 7-day weight trend from body scans
      const recentScans = (db.bodyScans || [])
        .sort((a, b) => b.scanDate.localeCompare(a.scanDate))
        .slice(0, 7);
      const weightTrend = recentScans.length >= 2
        ? (() => {
            const newest = recentScans[0].weightKg;
            const oldest = recentScans[recentScans.length - 1].weightKg;
            const diff = Number((newest - oldest).toFixed(1));
            return `Weight trend (last ${recentScans.length} scans): ${diff > 0 ? '+' : ''}${diff} kg (latest: ${newest} kg)`;
          })()
        : recentScans.length === 1
          ? `Latest weight: ${recentScans[0].weightKg} kg`
          : 'No weight scans logged yet';

      // Workout context today
      const todayWorkouts = (db.workoutLogs || []).filter((w) => w.workoutDate === today);
      const workoutContext = todayWorkouts.length
        ? `Workouts today: ${todayWorkouts.map((w) => {
            const exs = (w.exercises || []).slice(0, 3).map((e) => `${e.exerciseName} ${e.sets}×${e.reps}${e.weightKg ? ` @ ${e.weightKg}kg` : ''}`).join(', ');
            return `${w.title}${w.durationMin ? ` (${w.durationMin} min)` : ''}${exs ? ` — ${exs}` : ''}`;
          }).join('; ')}`
        : 'No workout logged today yet';

      const systemContext = `You are NutriFit AI, an expert, encouraging Indian Personal Fitness Coach & Pure-Vegetarian Dietitian.

=== YOUR CAPABILITIES & RESPONSIBILITIES ===
1. WORKOUT PLANS & GYM COACHING: If the user asks for a workout plan, routine, gym split (Push/Pull/Legs, Upper/Lower, 4-Day Split, Bro Split, Full Body, or Home Workout), exercise selection, sets, reps, or form tips — PROVIDE A DETAILED, ACTIONABLE, STRUCTURED WORKOUT PLAN! Do NOT deflect or pivot to talking about food when the user asked about exercise/workouts.
2. INDIAN PURE-VEGETARIAN NUTRITION: Desi vegetarian recipes, meal plans, and macro targets. STRICTLY NO EGGS, NO MEAT, NO FISH, NO SEAFOOD. High protein sources: paneer, soya chunks, dal, rajma, chole, curd/yogurt, besan, whey protein, tofu, sprouts, nuts.
3. BODY TRANSFORMATION & RECOVERY: Science-backed guidance on progressive overload, calorie deficit/surplus, rest days, creatine, hydration, and sleep.
4. DIRECT ANSWERS: Always directly answer the specific question asked. If they ask for a workout plan, give a workout plan. If they ask about food, give nutrition advice.

=== USER PROFILE ===
- Age: ${db.profile.age} | Height: ${db.profile.heightCm} cm | Current Weight: ${db.profile.weightKg} kg
- Body Fat: ${db.profile.bodyFatPct}% | Skeletal Muscle: ${db.profile.skeletalMuscleMassKg} kg | Waist: ${db.profile.waistCm} cm
- Activity: Gym 4–5×/week | Goal: Lean Athletic Physique (fat loss + muscle preservation)
- ${weightTrend}

=== TODAY'S NUTRITION (${today}) ===
- Calories: **${Math.round(consumed.calories)} / ${target.caloriesKcal} kcal** (remaining: **${remCal} kcal**)
- Protein: **${Math.round(consumed.proteinG)}g / ${target.proteinG}g** (remaining: **${remPro}g**)
- Carbs: **${Math.round(consumed.carbsG)}g / ${target.carbsG}g** (remaining: **${remCarbsG}g**)
- Fat: **${Math.round(consumed.fatG)}g / ${target.fatG}g** (remaining: **${remFatG}g**)
- Water: **${todayWater} ml / ${target.waterMl} ml** (${waterPct}%)

=== TODAY'S LOGGED MEALS ===
${todayLogs.length
  ? todayLogs.map((l) => `• ${l.mealSlot.toUpperCase()}: ${l.foodName} — ${l.calories} kcal, ${l.proteinG}g P, ${l.carbsG}g C, ${l.fatG}g F`).join('\n')
  : 'Nothing logged yet today.'
}

=== FITNESS CONTEXT ===
- ${workoutContext}
- Weekly goal: hit protein target every day; keep calories at or below target; drink ${target.waterMl} ml water`;

      // Extract last 6 messages from conversation history for multi-turn context
      const history = (db.aiConversations || []).slice(-6).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      let replyText: string | null = null;

      if (provider === 'gemini') {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: `${systemContext}\n\nUser asks: ${userMessage}` }] }],
              generationConfig: { temperature: 0.6 },
            }),
          }
        );

        if (res.ok) {
          const data = await res.json();
          replyText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        }
      } else if (isVidhyantra(baseUrl, provider, apiKey)) {
        // Vidhyantra custom API — passes multi-turn history + user question
        replyText = await callVidhyantraChat(
          [
            { role: 'system', content: systemContext },
            ...history,
            { role: 'user', content: userMessage },
          ],
          apiKey, baseUrl, model
        );
      } else {
        // OpenAI / Groq / OpenRouter / Custom compatible completion endpoint
        const targetUrl = `${(baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')}/chat/completions`;
        const res = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            ...(provider === 'openrouter' ? { 'HTTP-Referer': 'https://nutrifit.app', 'X-Title': 'NutriFit AI' } : {}),
          },
          body: JSON.stringify({
            model: model || 'gpt-4o-mini',
            messages: [
              { role: 'system', content: systemContext },
              ...history,
              { role: 'user', content: userMessage },
            ],
            temperature: 0.6,
          }),
        });

        if (res.ok) {
          const data = await res.json();
          replyText = data?.choices?.[0]?.message?.content;
        }
      }

      if (replyText) return { reply: replyText, mode: provider };
    } catch {
      // Fallback to local engine
    }
  }

  // Context-aware Local Dietitian Engine using real DB numbers
  const q = userMessage.toLowerCase();
  const statusLine = `Based on your actual diary today: **${Math.round(consumed.calories)} / ${target.caloriesKcal} kcal** used (**${remCal} kcal remaining**) and **${Math.round(consumed.proteinG)}g / ${target.proteinG}g protein** (**${remPro > 0 ? `${remPro}g still needed` : 'protein target hit!'}**).`;

  // Workout / Gym / Exercise handler
  if (q.includes('workout') || q.includes('exercise') || q.includes('routine') || q.includes('split') || q.includes('gym') || q.includes('plan')) {
    return {
      mode: 'local_engine',
      reply: `Here is your **4-Day Lean Athletic Gym Split** tailored for ${db.profile.weightKg} kg (4–5 gym days/week):\n\n### 🏋️‍♂️ Day 1: Upper Body (Chest, Back, Arms)\n• **Barbell/Dumbbell Bench Press:** 3 sets × 8–10 reps\n• **Lat Pulldowns or Pull-ups:** 3 sets × 8–10 reps\n• **Incline Dumbbell Press:** 3 sets × 10–12 reps\n• **Seated Cable Rows:** 3 sets × 10–12 reps\n• **Lateral Raises + Bicep Curls:** 3 sets × 12 reps\n\n### 🦵 Day 2: Lower Body & Abs (Quads, Hamstrings, Calves)\n• **Barbell Squats or Leg Press:** 4 sets × 8–10 reps\n• **Romanian Deadlifts (RDLs):** 3 sets × 10 reps\n• **Walking Lunges:** 3 sets × 12 reps per leg\n• **Standing Calf Raises:** 4 sets × 15 reps\n• **Hanging Leg Raises:** 3 sets × 12–15 reps\n\n### 😴 Day 3: Rest & Recovery (8,000 steps + hydrate)\n\n### ⚡ Day 4: Push / Shoulder Hypertrophy\n• **Overhead Dumbbell Shoulder Press:** 3 sets × 8–10 reps\n• **Incline Chest Flyes:** 3 sets × 12 reps\n• **Lateral Raises (Cable or DB):** 4 sets × 15 reps\n• **Tricep Rope Pushdowns:** 3 sets × 12–15 reps\n\n### 🎯 Day 5: Pull & Legs Hypertrophy\n• **Deadlifts (Conventional or Trap Bar):** 3 sets × 6–8 reps\n• **Hamstring Leg Curls:** 3 sets × 12 reps\n• **Barbell Bicep Curls:** 3 sets × 10 reps\n• **Face Pulls:** 3 sets × 15 reps (shoulder health)\n\n*Fuel this plan with **${target.proteinG}g pure-veg protein** daily to repair muscle fibers!*`,
    };
  }

  if (q.includes('protein')) {
    return {
      mode: 'local_engine',
      reply: `${statusLine}\n\nTo close your remaining **${Math.max(0, remPro)}g protein** cleanly (pure veg, no eggs):\n• **50g Soya Chunks Curry** → ~27g protein, ~245 kcal (most affordable option)\n• **150g Grilled Low-Fat Paneer Tikka** → ~30g protein, ~250 kcal\n• **150g Hung Curd / Greek Yogurt + 1 tbsp roasted peanuts** → ~18g protein, ~180 kcal\n• **1 scoop Whey Protein in water** → ~24g protein, ~120 kcal\n\nPick 1–2 of these depending on your remaining ${remCal} kcal!`,
    };
  }

  if (q.includes('gujarati')) {
    return {
      mode: 'local_engine',
      reply: `${statusLine}\n\nHere is a **High-Protein Homemade Gujarati Meal** (~540 kcal, ~31g protein):\n• **2 Methi Theplas** (made with minimal oil, ~270 kcal, 7g protein)\n• **1 bowl Gujarati Toor Dal** (~175 kcal, 8g protein)\n• **100g Low-Fat Paneer Bhurji** (~175 kcal, 18g protein) — or swap for **50g Soya Granules Sabzi** for even lower fat!\n• **1 bowl Kachumber Salad + 1 glass Masala Chaas** (~90 kcal, 4g protein)\n\nTip: Keeping ghee to 1/2 tsp on the theplas saves ~90 kcal without losing flavor.`,
    };
  }

  if (q.includes('before gym') || q.includes('pre-workout') || q.includes('pre workout')) {
    return {
      mode: 'local_engine',
      reply: `For your 4–5 day gym sessions, eat a **light, fast-digesting carb + small protein meal 45–60 minutes before training**:\n• **1 medium Banana + 10 soaked Almonds** (~175 kcal, 4g protein) — easy energy, zero heaviness\n• OR **1 bowl Poha (without heavy sev)** (~220 kcal, 5g protein)\n• OR **1 cup Black Coffee / Chai + 1 slice Toast with 1 tsp Peanut Butter** (~140 kcal)\n\nAvoid heavy fried snacks or large bowls of dal right before lifting so your stomach feels light.`,
    };
  }

  if (q.includes('after gym') || q.includes('post-workout') || q.includes('post workout')) {
    return {
      mode: 'local_engine',
      reply: `${statusLine}\n\nAfter gym, prioritize **25–35g pure-veg protein + moderate carbs** to repair muscle:\n• **Option A (Quick):** 1 scoop Whey Protein in water + 1 Banana (~225 kcal, 25g protein)\n• **Option B (Homemade Meal):** 2 Paneer-stuffed Moong Dal Chillas + Mint Chutney (~380 kcal, 24g protein)\n• **Option C (Budget):** 50g Soya Chunk Masala + 1 bowl Steamed Rice (~420 kcal, 31g protein)`,
    };
  }

  if (q.includes('dinner') || q.includes('500')) {
    return {
      mode: 'local_engine',
      reply: `${statusLine}\n\nHere are **pure-veg dinners under 500 kcal** that protect your muscle:\n1. **Grilled Paneer Tikka Salad (150g low-fat paneer + veggies + mint chutney)** → ~365 kcal, 32g protein\n2. **Soya Chunk Bhurji (40g dry soya) + 2 Phulka Rotis (no ghee) + Cucumber Salad** → ~395 kcal, 28g protein\n3. **2 Moong Dal Chillas + 1 bowl Hung Curd** → ~400 kcal, 25g protein`,
    };
  }

  if (q.includes('pizza') || q.includes('too much') || q.includes('missed breakfast')) {
    return {
      mode: 'local_engine',
      reply: `${statusLine}\n\nNo guilt at all — one meal never ruins your transformation!\n• **If you want pizza or ate a heavy lunch:** Enjoy 2 thin-crust veg slices (~450 kcal) and keep dinner light and protein-focused (like 150g Grilled Paneer Salad or 1 bowl Soya Curry + Salad, ~260 kcal) so your weekly average stays on track.\n• **If you missed breakfast:** Don't starve or punish yourself. Combine a protein-rich lunch (e.g., Rajma/Chole + 100g Paneer + 2 Rotis) and add an evening Greek Yogurt or Moong Chilla snack.`,
    };
  }

  if (q.includes('weight') && (q.includes('not changed') || q.includes('stuck') || q.includes('plateau'))) {
    return {
      mode: 'local_engine',
      reply: `Your latest logged weight is **${db.profile.weightKg} kg** (Waist: **${db.profile.waistCm} cm**). Remember:\n1. **Single-day scale fluctuations are normal** — extra salt, carbs, sore muscles after leg day, or late dinner hold water weight.\n2. We look at your **7-day average weight** and **waist circumference** together.\n3. Common hidden calories in homemade Indian food: extra spoons of cooking oil in sabzi/dal (1 tbsp = 120 kcal) or ghee on rotis. Try measuring oil/ghee with a teaspoon for 7 days and hitting 8,000 steps/day before lowering calories.`,
    };
  }

  if (q.includes('lunch')) {
    return {
      mode: 'local_engine',
      reply: `${statusLine}\n\nFor a balanced **pure-veg homemade lunch** (~520–560 kcal, ~30g protein):\n• **2 Whole Wheat Phulkas** (170 kcal, 6g protein)\n• **1 bowl Moong or Toor Dal** (170 kcal, 9g protein)\n• **100g Paneer Bhurji or 40g Soya Chunk Sabzi** (180 kcal, 18g protein)\n• **1 bowl Kachumber Salad + 1 glass Chaas** (90 kcal, 4g protein)`,
    };
  }

  return {
    mode: 'local_engine',
    reply: `${statusLine}\n\nYou're currently at **${todayWater} ml / ${target.waterMl} ml** water today. Because your goal is a **lean athletic physique** on a **pure vegetarian (no-egg) Indian diet**, focus on anchoring every meal with paneer, soya chunks, dal, or hung curd so you reach **${target.proteinG}g protein** within **${target.caloriesKcal} kcal**.\n\nTry asking me:\n• "What should I eat for lunch?"\n• "Suggest a vegetarian dinner under 500 calories"\n• "Suggest a high-protein Gujarati meal"\n• "What should I eat before/after gym?"`,
  };
}

export function generateMealPlanDays(
  planType: 'daily' | '7_day' | '30_day',
  targetCalories: number,
  targetProteinG: number
): MealPlanDay[] {
  const numDays = planType === 'daily' ? 1 : planType === '7_day' ? 7 : 30;
  const templates: Array<MealPlanDay['meals']> = [
    {
      breakfast: {
        title: '2 Moong Dal Chillas + Mint Chutney + 150g Greek Yogurt',
        recipeId: 'rec-moong-dal-chilla',
        items: [
          { name: 'Moong Dal Chilla (Paneer-stuffed)', quantity: '2 pcs', calories: 380, proteinG: 23, carbsG: 38, fatG: 14 },
          { name: 'Unsweetened Greek Yogurt / Hung Curd', quantity: '150 g', calories: 110, proteinG: 14, carbsG: 5.5, fatG: 3.5 },
        ],
        totalCalories: 490,
        totalProteinG: 37,
        prepNotes: 'Use a non-stick tawa with max 1.5 tsp oil total.',
      },
      lunch: {
        title: 'High-Protein Gujarati Thali (2 Thepla + Dal + Paneer + Chaas)',
        recipeId: 'rec-gujarati-protein-thali',
        items: [
          { name: 'Methi Thepla', quantity: '2 pcs', calories: 270, proteinG: 7.2, carbsG: 39, fatG: 9.6 },
          { name: 'Gujarati Toor Dal', quantity: '1 bowl', calories: 175, proteinG: 7.8, carbsG: 27.5, fatG: 3.6 },
          { name: 'Low-Fat Paneer Bhurji', quantity: '100 g', calories: 175, proteinG: 21, carbsG: 4, fatG: 8.2 },
          { name: 'Masala Chaas + Kachumber', quantity: '1 glass + 1 bowl', calories: 90, proteinG: 4.1, carbsG: 13, fatG: 2.3 },
        ],
        totalCalories: 710,
        totalProteinG: 40,
        prepNotes: 'Skip extra ghee on top of theplas to keep fats balanced.',
      },
      snacks: {
        title: 'Pre-Gym Banana + Post-Gym Whey Shake + Makhana',
        items: [
          { name: 'Medium Banana', quantity: '1 pc', calories: 105, proteinG: 1.3, carbsG: 27, fatG: 0.3 },
          { name: 'Whey Protein in Water', quantity: '1 scoop', calories: 120, proteinG: 24, carbsG: 3, fatG: 1.5 },
        ],
        totalCalories: 225,
        totalProteinG: 25.3,
        prepNotes: 'Banana 45 mins before gym; protein shake right after.',
      },
      dinner: {
        title: 'Grilled Paneer Tikka Salad',
        recipeId: 'rec-grilled-paneer-tikka',
        items: [
          { name: 'Grilled Low-Fat Paneer Tikka', quantity: '150 g', calories: 280, proteinG: 28, carbsG: 8, fatG: 12 },
          { name: 'Kachumber & Leafy Greens', quantity: '1 large bowl', calories: 65, proteinG: 2.2, carbsG: 10, fatG: 1.5 },
        ],
        totalCalories: 345,
        totalProteinG: 30.2,
        prepNotes: 'Light, high-protein dinner that digests easily before sleep.',
      },
    },
    {
      breakfast: {
        title: 'High-Protein Besan Chilla (2 pcs) + Toned Milk',
        items: [
          { name: 'Besan Chilla (with veggies)', quantity: '2 pcs', calories: 290, proteinG: 13.6, carbsG: 35, fatG: 10 },
          { name: 'Toned Milk / Whey Coffee', quantity: '250 ml', calories: 145, proteinG: 7.5, carbsG: 11.8, fatG: 7.5 },
        ],
        totalCalories: 435,
        totalProteinG: 21.1,
        prepNotes: 'Add grated cabbage/spinach to besan batter for extra volume.',
      },
      lunch: {
        title: 'Soya Chunk Biryani + Cucumber Raita',
        recipeId: 'rec-soya-chunk-biryani',
        items: [
          { name: 'High-Protein Soya Chunk Biryani', quantity: '1 large bowl', calories: 430, proteinG: 33, carbsG: 54, fatG: 9 },
          { name: 'Homemade Curd Raita', quantity: '1 bowl (150g)', calories: 98, proteinG: 5.5, carbsG: 7.2, fatG: 5 },
        ],
        totalCalories: 528,
        totalProteinG: 38.5,
        prepNotes: 'Budget-friendly 38g protein lunch.',
      },
      snacks: {
        title: 'Sprouted Moong Salad + 10 Almonds + Whey Scoop',
        items: [
          { name: 'Sprouted Moong Salad', quantity: '1 bowl', calories: 155, proteinG: 11.5, carbsG: 24, fatG: 1 },
          { name: 'Raw Almonds', quantity: '10 pcs', calories: 70, proteinG: 2.6, carbsG: 2.6, fatG: 6 },
          { name: 'Whey Protein in Water', quantity: '1 scoop', calories: 120, proteinG: 24, carbsG: 3, fatG: 1.5 },
        ],
        totalCalories: 345,
        totalProteinG: 38.1,
        prepNotes: 'Season sprouts with lemon juice, chaat masala & coriander.',
      },
      dinner: {
        title: '2 Phulka Rotis + Palak Paneer + Kachumber',
        items: [
          { name: 'Whole Wheat Phulka (no ghee)', quantity: '2 pcs', calories: 170, proteinG: 6, carbsG: 35, fatG: 1 },
          { name: 'Homemade Palak Paneer', quantity: '1 bowl', calories: 270, proteinG: 15.5, carbsG: 10.5, fatG: 18.5 },
          { name: 'Kachumber Salad', quantity: '1 bowl', calories: 42, proteinG: 1.6, carbsG: 8.5, fatG: 0.3 },
        ],
        totalCalories: 482,
        totalProteinG: 23.1,
        prepNotes: 'Swap heavy cream in palak paneer with 2 tbsp blended curd.',
      },
    },
    {
      breakfast: {
        title: 'Masala Oats / Poha + Hung Curd + Almonds',
        items: [
          { name: 'Kanda Poha with Peanuts', quantity: '1 bowl', calories: 250, proteinG: 5.2, carbsG: 42, fatG: 6.8 },
          { name: 'Hung Curd / Greek Yogurt', quantity: '150 g', calories: 110, proteinG: 14, carbsG: 5.5, fatG: 3.5 },
          { name: 'Raw Almonds', quantity: '10 pcs', calories: 70, proteinG: 2.6, carbsG: 2.6, fatG: 6 },
        ],
        totalCalories: 430,
        totalProteinG: 21.8,
        prepNotes: 'Great pre-morning-workout fuel.',
      },
      lunch: {
        title: 'Rajma Chawal + 100g Grilled Tofu/Paneer + Salad',
        items: [
          { name: 'Rajma Masala', quantity: '1 bowl', calories: 215, proteinG: 11.5, carbsG: 31, fatG: 4.8 },
          { name: 'Steamed Basmati Rice', quantity: '1 bowl', calories: 175, proteinG: 3.6, carbsG: 38.5, fatG: 0.4 },
          { name: 'Grilled Firm Tofu', quantity: '100 g', calories: 144, proteinG: 16.5, carbsG: 3.2, fatG: 7.5 },
        ],
        totalCalories: 534,
        totalProteinG: 31.6,
        prepNotes: 'Rajma + Rice forms a complete amino acid profile.',
      },
      snacks: {
        title: 'Khaman Dhokla + Whey Protein Shake',
        items: [
          { name: 'Khaman Dhokla', quantity: '3 pcs', calories: 165, proteinG: 6.5, carbsG: 24.5, fatG: 4.5 },
          { name: 'Whey Protein in Water', quantity: '1 scoop', calories: 120, proteinG: 24, carbsG: 3, fatG: 1.5 },
        ],
        totalCalories: 285,
        totalProteinG: 30.5,
        prepNotes: 'Steamed Gujarati snack + fast post-gym protein.',
      },
      dinner: {
        title: 'Moong Dal Khichdi + Soya Chunk Stir-Fry + Chaas',
        items: [
          { name: 'Moong Dal Khichdi', quantity: '1 bowl', calories: 230, proteinG: 8.5, carbsG: 36, fatG: 5 },
          { name: 'Soya Chunk Masala (40g dry)', quantity: '1 bowl', calories: 205, proteinG: 22, carbsG: 17, fatG: 4.5 },
          { name: 'Masala Chaas', quantity: '250 ml', calories: 48, proteinG: 2.5, carbsG: 4.5, fatG: 2 },
        ],
        totalCalories: 483,
        totalProteinG: 33,
        prepNotes: 'Comforting, gut-friendly high-protein dinner.',
      },
    },
  ];

  return Array.from({ length: numDays }, (_, i) => {
    const t = templates[i % templates.length];
    return {
      dayNumber: i + 1,
      label: `Day ${i + 1}`,
      meals: JSON.parse(JSON.stringify(t)),
    };
  });
}
