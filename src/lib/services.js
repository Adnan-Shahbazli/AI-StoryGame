import { createClient } from '@supabase/supabase-js';
import { ART_STYLES } from '../data/presets';

const configuredSupabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();
let supabaseUrl = '';

try {
  const parsedUrl = new URL(configuredSupabaseUrl);
  if (parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:') {
    if (/\/rest\/v1\/?$/i.test(parsedUrl.pathname)) {
      parsedUrl.pathname = '/';
    }
    supabaseUrl = parsedUrl.toString().replace(/\/$/, '');
  }
} catch {
  supabaseUrl = '';
}

export const supabase =
  supabaseUrl && supabaseAnonKey
    ? createClient(supabaseUrl, supabaseAnonKey)
    : null;

/**
 * Безопасный парсер JSON на случай, если модель обернет ответ в markdown-блоки
 */
function parseModelJson(rawText) {
  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

/**
 * Генерация следующего хода через Google Gemini API со строгой JSON-схемой
 * и поддержкой выбранного языка (ru / en).
 */
export async function generateGameTurn({ apiKey, campaign, playerAction, lang = 'ru' }) {
  const { character, worldLore, vitals, stats, inventory, storyCards, chronicle, messages } = campaign;
  const isEn = lang === 'en';
  const targetLangName = isEn ? 'English' : 'Russian';

  // Слой 2 памяти: поиск активных Story Cards по тексту последних сообщений и текущего хода
  const recentText = `${messages.slice(-4).map((m) => m.text).join(' ')} ${playerAction}`.toLowerCase();
  const activeCards = (storyCards || []).filter((card) => {
    const triggers = (card.triggers || '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    return triggers.some((trig) => recentText.includes(trig));
  });

  const lorebookSection = activeCards.length
    ? `\nACTIVE LORE CARDS:\n${activeCards.map((c) => `- ${c.name}: ${c.entry}`).join('\n')}`
    : '';

  const systemInstruction = `You are an adaptive Game Master for an interactive text RPG. Write in vivid, immersive, literary ${targetLangName}.

CORE RULES:
1. Never control the player's decisions or speak for them. Describe world reactions, NPC behavior, environment, tactical combat, and consequences.
2. Strict realism & consequences: No plot armor. Wounds, hunger, exhaustion, consumables, and money truly matter.
3. HERO PROFILE: ${character.name} (${character.race}, age ${character.age}). ${character.background}. Traits: ${character.traits}.
4. WORLD & LORE: ${worldLore}
5. LONG-TERM MEMORY (Chronicle of past events): ${chronicle || 'Beginning of the story.'}${lorebookSection}

CURRENT HERO STATUS:
Rank: ${character.rank} | HP: ${vitals.hp}/${vitals.maxHp} | Stamina: ${vitals.stamina}/${vitals.maxStamina} | Condition/Hunger: ${vitals.hunger} | Wallet: ${vitals.gold}
Attributes: ${stats.map((s) => `${s.name}: ${s.value}/${s.max}`).join(', ')}
Inventory: ${inventory.map((i) => `${i.name} (x${i.qty})`).join(', ') || 'Empty'}

OUTPUT FORMAT:
Return STRICTLY valid JSON without markdown wrappers using this exact schema:
{
  "narration": "Scene text strictly in ${targetLangName} (2-4 atmospheric paragraphs with dialogue and consequences).",
  "choices": [
    "First action/dialogue option in ${targetLangName} (cautious or diplomatic)",
    "Second action/dialogue option in ${targetLangName} (tactical, clever, or bold)",
    "Third action/dialogue option in ${targetLangName} (risky or unconventional)"
  ],
  "vitalsUpdate": {
    "hp": 100,
    "stamina": 100,
    "hunger": "Current condition/hunger status in ${targetLangName}",
    "gold": "Updated wallet string",
    "rank": "Updated hero rank in ${targetLangName}"
  },
  "inventoryChanges": [
    { "action": "add", "name": "Item name in ${targetLangName}", "qty": 1, "desc": "Short description in ${targetLangName}" },
    { "action": "remove", "name": "Used/lost item name", "qty": 1 }
  ],
  "statChanges": [
    { "name": "Exact attribute name from the hero's attribute list", "delta": 1 }
  ],
  "shouldGenerateImage": false,
  "imagePrompt": "Detailed English visual prompt describing the exact current scene, characters, lighting, NO text or UI"
}

NOTES:
- Keep "narration", "choices", "hunger", "rank", and "inventoryChanges" strictly in ${targetLangName}, while keeping "imagePrompt" strictly in English.
- Leave "inventoryChanges" and "statChanges" as empty arrays [] if nothing changed. Update "gold" in "vitalsUpdate" whenever currency is spent or gained.
- Set "shouldGenerateImage": true ONLY on truly pivotal, dramatic, or visually striking moments (new location, major NPC encounter, intense battle), roughly once every 4-6 turns.`;

  // Слой 3 памяти: последние 12 сообщений для живого контекста диалога
  const historyContents = messages.slice(-12).map((m) => ({
    role: m.role === 'user' ? 'user' : 'model',
    parts: [{ text: m.text }],
  }));

  historyContents.push({
    role: 'user',
    parts: [{ text: playerAction }],
  });

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents: historyContents,
        generationConfig: {
          temperature: 0.85,
          responseMimeType: 'application/json',
        },
      }),
    }
  );

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(
      err?.error?.message ||
        (isEn ? `Gemini API Error (${response.status})` : `Ошибка Gemini API (${response.status})`)
    );
  }

  const data = await response.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error(isEn ? 'Empty response from AI model' : 'Пустой ответ от нейросети');
  }

  return parseModelJson(rawText);
}

/**
 * Сжатие старых сообщений в долгосрочную хронологию на выбранном языке
 */
export async function summarizeChronicle({ apiKey, oldChronicle, messagesToCompress, lang = 'ru' }) {
  const isEn = lang === 'en';
  const targetLangName = isEn ? 'English' : 'Russian';

  const transcript = messagesToCompress
    .map((m) => `${m.role === 'user' ? (isEn ? 'Player' : 'Игрок') : (isEn ? 'GM' : 'Мастер')}: ${m.text}`)
    .join('\n\n');

  const prompt = `Update the adventure chronicle by merging the existing chronicle with the new events.
Preserve ALL crucial facts: met NPCs and their attitude toward the hero, active/completed quests, key discoveries, injuries, world secrets, and major decisions. Write concisely and factually in ${targetLangName} (under 350 words).

EXISTING CHRONICLE:
${oldChronicle || (isEn ? 'None' : 'Нет')}

NEW EVENTS:
${transcript}`;

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3 },
      }),
    }
  );

  if (!response.ok) return oldChronicle;
  const data = await response.json();
  return data?.candidates?.[0]?.content?.parts?.[0]?.text || oldChronicle;
}

/**
 * Generate a scene illustration using the user's own Cloudflare credentials.
 */
export async function generateSceneImage({ accountId, apiToken, scenePrompt, artStyleId, lang = 'ru' }) {
  const isEn = lang === 'en';
  const styleObj = ART_STYLES.find((s) => s.id === artStyleId) || ART_STYLES[0];
  if (!accountId?.trim() || !apiToken?.trim()) {
    throw new Error(isEn ? 'Add your Cloudflare Account ID and API Token in settings' : 'Добавьте Cloudflare Account ID и API Token в настройках');
  }

  const fixedPrompt = `${styleObj.prompt}. Scene: `;
  const ending = '. No speech bubbles, no text, no watermarks.';
  const fullPrompt = `${fixedPrompt}${String(scenePrompt || '').slice(0, Math.max(0, 2048 - fixedPrompt.length - ending.length))}${ending}`;
  const response = await fetch('/api/generate-image', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ accountId, apiToken, prompt: fullPrompt, lang }),
  });
  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(result?.error || (isEn ? 'Failed to generate scene image' : 'Не удалось сгенерировать изображение'));
  }
  if (!result?.image) {
    throw new Error(isEn ? 'Image service returned no image' : 'Сервис не вернул изображение');
  }

  return `data:image/jpeg;base64,${result.image}`;
}

export async function generateSpeechAudio({ apiKey, text, voice = 'Sulafat', lang = 'ru' }) {
  const isEn = lang === 'en';
  if (!apiKey?.trim()) {
    throw new Error(isEn ? 'Add your Gemini API key first' : 'Сначала добавьте Gemini API Key');
  }

  const style = isEn
    ? 'Speak naturally and expressively as a warm fantasy audiobook narrator. Use clear pronunciation, varied intonation, gentle pauses, and a relaxed pace. Avoid a monotone, robotic delivery.'
    : 'Говори естественно и выразительно, как тёплый рассказчик фэнтези-аудиокниги. Чёткое произношение, живая интонация, мягкие паузы и спокойный темп. Не говори монотонно.';
  const response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      model: 'gemini-3.8-flash-tts',
      input: [{
        type: 'user_input',
        content: [{
          type: 'text',
          text,
          annotations: [{ type: 'speech_metadata', style }],
        }],
      }],
      response_format: { type: 'audio' },
      generation_config: { speech_config: [{ voice }] },
    }),
  });
  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      result?.error?.message ||
        (isEn ? `Gemini voice error (${response.status})` : `Ошибка ИИ-озвучки Gemini (${response.status})`)
    );
  }

  const audioParts = result?.steps
    ?.filter((step) => step.type === 'model_output')
    .flatMap((step) => step.content || [])
    .filter((part) => part.type === 'audio' && part.data);
  const audioBase64 = result?.output_audio?.data || audioParts?.[audioParts.length - 1]?.data;
  if (!audioBase64) {
    throw new Error(isEn ? 'Gemini returned no audio' : 'Gemini не вернул аудио');
  }

  return `data:audio/wav;base64,${audioBase64}`;
}
