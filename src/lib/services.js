import { createClient } from '@supabase/supabase-js';
import { ART_STYLES, STORY_GENRES } from '../data/presets';
import { matchesTrigger, selectHistory } from './gameLogic';

const REQUEST_TIMEOUT_MS = 60000;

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

const GEMINI_INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const GAME_TURN_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    narration: { type: 'string' },
    choices: { type: 'array', items: { type: 'string' } },
    vitalsUpdate: {
      type: 'object',
      properties: {
        hp: { type: 'integer' },
        stamina: { type: 'integer' },
        hunger: { type: 'string' },
        gold: { type: 'string' },
        rank: { type: 'string' },
      },
      required: ['hp', 'stamina', 'hunger', 'gold', 'rank'],
    },
    inventoryChanges: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'remove'] },
          name: { type: 'string' },
          qty: { type: 'integer' },
          desc: { type: 'string' },
        },
        required: ['action', 'name', 'qty'],
      },
    },
    statChanges: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          delta: { type: 'integer' },
        },
        required: ['name', 'delta'],
      },
    },
    shouldGenerateImage: { type: 'boolean' },
    imagePrompt: { type: 'string' },
  },
  required: [
    'narration',
    'choices',
    'vitalsUpdate',
    'inventoryChanges',
    'statChanges',
    'shouldGenerateImage',
    'imagePrompt',
  ],
};

async function requestGeminiInteraction(apiKey, payload) {
  const response = await fetch(GEMINI_INTERACTIONS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({ store: false, ...payload }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

function isTemporaryGeminiFailure(status, message) {
  return [408, 429, 500, 502, 503, 504].includes(status) ||
    /currently experiencing high demand|try again later|overloaded|resource_exhausted|rate.?limit|temporar(?:y|ily) unavailable/i.test(message);
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function requestGeminiInteractionWithRetry(apiKey, payload, lang) {
  const maxRetries = 2;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    let result;
    try {
      result = await requestGeminiInteraction(apiKey, payload);
    } catch (error) {
      if (attempt < maxRetries && error instanceof TypeError) {
        await wait(800 * (2 ** attempt) + Math.random() * 400);
        continue;
      }
      if (error?.name === 'TimeoutError') {
        throw new Error(lang === 'en'
          ? 'Gemini did not answer in time. Please try again.'
          : 'Gemini не ответила вовремя. Попробуй ещё раз.');
      }
      throw error;
    }

    if (result.response.ok) return result;

    const message = result.data?.error?.message || '';
    if (isTemporaryGeminiFailure(result.response.status, message) && attempt < maxRetries) {
      await wait(800 * (2 ** attempt) + Math.random() * 400);
      continue;
    }

    if (isTemporaryGeminiFailure(result.response.status, message)) {
      throw new Error(lang === 'en'
        ? 'Gemini is temporarily overloaded. Please try again in a moment.'
        : 'Gemini временно перегружена. Попробуй отправить сообщение ещё раз чуть позже.');
    }

    throw new Error(message || (lang === 'en'
      ? `Gemini API Error (${result.response.status})`
      : `Ошибка Gemini API (${result.response.status})`));
  }
}

function getInteractionText(data) {
  const textParts = data?.steps
    ?.filter((step) => step.type === 'model_output')
    .flatMap((step) => step.content || [])
    .filter((part) => part.type === 'text' && part.text);
  return data?.output_text || textParts?.map((part) => part.text).join('') || '';
}

/**
 * Генерация следующего хода через Google Gemini API со строгой JSON-схемой
 * и поддержкой выбранного языка (ru / en).
 */
export async function generateGameTurn({ apiKey, campaign, playerAction, lang = 'ru' }) {
  const { character, worldLore, vitals, stats, inventory, storyCards, chronicle, messages } = campaign;
  const isEn = lang === 'en';
  const targetLangName = isEn ? 'English' : 'Russian';
  const genreId = STORY_GENRES.some((genre) => genre.id === campaign.genre) ? campaign.genre : 'custom';
  const genreProfile = STORY_GENRES.find((genre) => genre.id === genreId) || STORY_GENRES[0];
  const genreName = genreId === 'custom'
    ? campaign.genreDetails || (isEn ? 'user-defined genre' : 'пользовательский жанр')
    : genreProfile.label.en;

  // Слой 2 памяти: поиск активных Story Cards по тексту последних сообщений и текущего хода
  const recentText = `${messages.slice(-4).map((m) => m.text).join(' ')} ${playerAction}`.toLowerCase();
  const activeCards = (storyCards || []).filter((card) => {
    const triggers = (card.triggers || '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    return triggers.some((trig) => matchesTrigger(recentText, trig));
  });

  const lorebookSection = activeCards.length
    ? `\nACTIVE LORE CARDS:\n${activeCards.map((c) => `- ${c.name}: ${c.entry}`).join('\n')}`
    : '';

  const systemInstruction = `You are an adaptive Game Master for an interactive story in the ${genreName} genre/era. Write vivid, immersive ${targetLangName} and follow the user's world, tone, and established facts. This is not necessarily an RPG: do not impose fantasy, combat, quests, levels, or game mechanics unless the setting and events support them.

CORE RULES:
1. Never control the player's decisions or speak for them. Describe plausible world reactions, character behavior, environment, and consequences appropriate to this genre.
2. Keep cause and effect consistent with the genre and world lore. Do not invent injuries, hunger, combat, money changes, or other consequences without a story reason.
3. HERO PROFILE: ${character.name} (${character.race}, age ${character.age}). ${character.background}. Traits: ${character.traits}.
4. ATTRIBUTES MATTER: when an action is risky or uncertain, weigh the relevant attribute and the fate roll below. High attribute and high roll mean success; low ones mean failure or success at a cost. Never mention numbers or the roll in narration. If Condition reaches 0, narrate a serious defeat with lasting consequences.
4a. GENRE / ERA: ${genreName}. VISUAL AND WORLD GUIDANCE: ${genreProfile.visualPrompt}${campaign.genreDetails ? ` User details: ${campaign.genreDetails}` : ''}
5. WORLD & LORE: ${worldLore}
6. LONG-TERM MEMORY (Chronicle of past events): ${chronicle || 'Beginning of the story.'}${lorebookSection}

NARRATION STYLE:
- Continue directly from the latest scene and the player's exact action. Keep location, timeline, NPCs, injuries, inventory, and established facts consistent.
- Make the scene vivid with a few precise, relevant details the hero can sense or observe. Prefer concrete verbs and meaningful physical reactions over generic adjectives or filler.
- Let this turn move the situation forward through a plausible consequence, obstacle, discovery, or change in an NPC's behavior. Do not force a twist or new character when the scene does not call for one.
- Use natural dialogue with subtext and distinct NPC voices when appropriate; do not force dialogue into every turn.
- Vary sentence rhythm and paragraph openings. Avoid stock genre phrases, repeated summaries, recycled wording from recent turns, and vague suspense filler.
- Write 2-4 purposeful paragraphs, usually around 80-150 words when the scene allows; use less for a quick exchange or fast action.
- Address the hero in second person when natural, but describe only observable events. Never invent the player's thoughts, dialogue, intentions, or unchosen actions.

FATE ROLL FOR THIS ACTION: ${1 + Math.floor(Math.random() * 20)} of 20

CURRENT HERO STATUS:
Progress/role: ${character.rank} | Condition: ${vitals.hp}/${vitals.maxHp} | Energy: ${vitals.stamina}/${vitals.maxStamina} | Current status: ${vitals.hunger} | Resources: ${vitals.gold}
Attributes: ${stats.map((s) => `${s.name}: ${s.value}/${s.max}`).join(', ')}
Inventory: ${inventory.map((i) => `${i.name} (x${i.qty})`).join(', ') || 'Empty'}

CHOICE RULES:
- Provide exactly 3 distinct, immediately actionable choices that fit the current scene and narration.
- Write each as an action or line of dialogue the player can choose; do not narrate its result or guarantee success.
- Make the approaches meaningfully different and appropriate to the scene (for example: investigate, communicate, plan, or take a risk). Never force combat or an irrelevant game mechanic.
- Never offer actions that contradict the scene, repeat the player's just-completed action, require unavailable items, or merely paraphrase another choice.

OUTPUT FORMAT:
Return STRICTLY valid JSON without markdown wrappers using this exact schema:
{
  "narration": "Scene text strictly in ${targetLangName} (2-4 atmospheric paragraphs with dialogue and consequences).",
  "choices": [
    "A distinct plausible action in ${targetLangName}",
    "A different social, tactical, or investigative action in ${targetLangName}",
    "A distinct action with a different approach or risk in ${targetLangName}"
  ],
  "vitalsUpdate": {
    "hp": 100,
    "stamina": 100,
    "hunger": "Current condition or status appropriate to the setting in ${targetLangName}",
    "gold": "Updated currency or resource string",
    "rank": "Updated role, reputation, or progression label appropriate to the setting in ${targetLangName}"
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
- Treat the existing vitals and resources as generic story trackers, not mandatory RPG mechanics: update them only when the story justifies it, keep their values appropriate to the genre, and do not call them HP, hunger, gold, ranks, or levels in narration unless the setting uses those terms.
- Leave "inventoryChanges" and "statChanges" as empty arrays [] if nothing changed. Update "gold" in "vitalsUpdate" only when a currency or resource changes.
- Set "shouldGenerateImage": true ONLY on truly pivotal, dramatic, or visually striking moments (a major location reveal, encounter, or turning point), roughly once every 4-6 turns.`;

  const recentMessages = selectHistory(messages, campaign.chronicleSummaryThroughMessageCount);
  const lastMessage = recentMessages[recentMessages.length - 1];
  if (lastMessage?.role !== 'user' || lastMessage.text !== playerAction) {
    recentMessages.push({ role: 'user', text: playerAction });
  }
  const conversation = recentMessages
    .map((message) => `${message.role === 'user' ? 'Player' : 'Game Master'}: ${message.text}`)
    .join('\n\n');

  const { data } = await requestGeminiInteractionWithRetry(apiKey, {
    model: 'gemini-3.5-flash-lite',
    system_instruction: systemInstruction,
    input: conversation,
    generation_config: { temperature: 0.85 },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: GAME_TURN_RESPONSE_SCHEMA,
    },
  }, lang);

  const rawText = getInteractionText(data);
  if (!rawText) {
    throw new Error(isEn ? 'Empty response from AI model' : 'Пустой ответ от нейросети');
  }

  const gameTurn = parseModelJson(rawText);
  const choices = Array.isArray(gameTurn.choices)
    ? gameTurn.choices.map((choice) => (typeof choice === 'string' ? choice.trim() : ''))
    : [];
  const distinctChoices = new Set(choices.map((choice) => choice.toLocaleLowerCase().replace(/\s+/g, ' ')));
  if (choices.length !== 3 || choices.some((choice) => !choice) || distinctChoices.size !== 3) {
    throw new Error(
      isEn
        ? 'The AI did not return 3 distinct actions. Please try again.'
        : 'ИИ не вернул 3 разных варианта действий. Попробуй отправить ход ещё раз.'
    );
  }

  return { ...gameTurn, choices };
}

export async function generateOutOfCharacterReply({ apiKey, campaign, playerMessage, lang = 'ru' }) {
  const isEn = lang === 'en';
  const targetLangName = isEn ? 'English' : 'Russian';
  const contextMessages = campaign.messages
    .filter((message) => ['user', 'ai', 'ooc_user', 'ooc_ai'].includes(message.role));
  const lastContextMessage = contextMessages[contextMessages.length - 1];
  if (lastContextMessage?.role === 'ooc_user' && lastContextMessage.text === playerMessage) {
    contextMessages.pop();
  }
  const recentMessages = contextMessages
    .slice(-10)
    .map((message) => {
      const speaker = message.role === 'user' || message.role === 'ooc_user'
        ? (isEn ? 'Player' : 'Игрок')
        : (isEn ? 'Game Master' : 'Мастер игры');
      const context = message.role === 'ooc_user' || message.role === 'ooc_ai'
        ? (isEn ? ' (out of character)' : ' (вне игры)')
        : '';
      return `${speaker}${context}: ${message.text}`;
    })
    .join('\n\n');

  const { data } = await requestGeminiInteractionWithRetry(apiKey, {
    model: 'gemini-3.5-flash-lite',
    system_instruction: isEn
      ? `You are the Game Master for the player's story, but this is an OUT-OF-CHARACTER message addressed directly to you. Reply conversationally in ${targetLangName}. Do not continue or alter the fictional scene, do not treat this message as a player action, and do not change game state. Answer questions about the story, rules, choices, or clarify what the player means. Keep the reply helpful and concise.`
      : `Ты ведущий этой истории, но сейчас игрок пишет ТЕБЕ напрямую вне сюжета. Ответь естественно на ${targetLangName}, как собеседник и мастер игры. Не продолжай и не меняй сцену, не считай это действием персонажа и не меняй состояние игры. Ответь на вопрос об истории, правилах, вариантах действий или уточни, что игрок имеет в виду. Пиши понятно и по существу.`,
    input: `${isEn ? 'STORY CONTEXT' : 'КОНТЕКСТ ИСТОРИИ'}:\n${recentMessages || campaign.chronicle || (isEn ? 'The story has just begun.' : 'История только началась.')}\n\n${isEn ? 'OUT-OF-CHARACTER MESSAGE TO YOU' : 'СООБЩЕНИЕ ТЕБЕ ВНЕ СЮЖЕТА'}:\n${playerMessage}`,
    generation_config: { temperature: 0.6 },
  }, lang);

  const reply = getInteractionText(data).trim();
  if (!reply) {
    throw new Error(isEn ? 'Empty reply from the Game Master' : 'Мастер игры не прислал ответ');
  }
  return reply;
}

/**
 * Сжатие старых сообщений в долгосрочную хронологию на выбранном языке
 */
export async function summarizeChronicle({ apiKey, oldChronicle, messagesToCompress, lang = 'ru' }) {
  const isEn = lang === 'en';
  const targetLangName = isEn ? 'English' : 'Russian';

  const transcript = messagesToCompress
    .filter((message) => message.role === 'user' || message.role === 'ai')
    .map((m) => `${m.role === 'user' ? (isEn ? 'Player' : 'Игрок') : (isEn ? 'GM' : 'Мастер')}: ${m.text}`)
    .join('\n\n');

  const prompt = `Update the adventure chronicle by merging the existing chronicle with the new events.
Preserve ALL crucial facts: met NPCs and their attitude toward the hero, active/completed quests, key discoveries, injuries, world secrets, and major decisions. Write concisely and factually in ${targetLangName} (under 350 words).

EXISTING CHRONICLE:
${oldChronicle || (isEn ? 'None' : 'Нет')}

NEW EVENTS:
${transcript}`;

  const { response, data } = await requestGeminiInteraction(apiKey, {
    model: 'gemini-3.5-flash-lite',
    system_instruction: `You are a continuity editor. Preserve important facts and write only in ${targetLangName}.`,
    input: prompt,
    generation_config: { temperature: 0.3 },
  });

  if (!response.ok) {
    console.warn('Chronicle summarization failed:', data?.error?.message || response.status);
    return oldChronicle;
  }
  return getInteractionText(data) || oldChronicle;
}

/**
 * Generate a scene illustration using the user's own Cloudflare credentials.
 */
export async function generateSceneImage({ accountId, apiToken, scenePrompt, artStyleId, genreId = 'custom', genreDetails = '', lang = 'ru' }) {
  const isEn = lang === 'en';
  const styleObj = ART_STYLES.find((s) => s.id === artStyleId) || ART_STYLES[0];
  const genreProfile = STORY_GENRES.find((genre) => genre.id === genreId)
    || STORY_GENRES.find((genre) => genre.id === 'custom');
  if (!accountId?.trim() || !apiToken?.trim()) {
    throw new Error(isEn ? 'Add your Cloudflare Account ID and API Token in settings' : 'Добавьте Cloudflare Account ID и API Token в настройках');
  }

  const customContext = genreId === 'custom' && genreDetails.trim()
    ? ` User-defined genre and era: ${genreDetails.trim()}.`
    : '';
  const fixedPrompt = `${styleObj.prompt}. ${genreProfile.visualPrompt}.${customContext} Scene: `;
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
    ? 'Read every word of the transcript verbatim, from its very first word to the last; do not skip, paraphrase, or continue from the middle. Speak naturally and expressively as a warm fantasy audiobook narrator, with clear pronunciation, varied intonation, gentle pauses, and a relaxed pace.'
    : 'Прочитай весь текст дословно — от самого первого слова до последнего; ничего не пропускай, не пересказывай и не начинай с середины. Говори естественно и выразительно, как тёплый рассказчик фэнтези-аудиокниги: чётко произноси слова, меняй интонацию, делай мягкие паузы и говори спокойно.';
  const response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      store: false,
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
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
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
