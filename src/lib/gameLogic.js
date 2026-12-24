// Чистые функции игры: без React и браузера, поэтому их легко тестировать.
export const DEFAULT_CHRONICLE_INTERVAL = 6;
const MIN_HISTORY = 12;
const MAX_HISTORY = 60;

export function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

/** Все сообщения, ещё не попавшие в летопись, но не меньше 12 и не больше 60. */
export function selectHistory(messages, summarizedCount = 0) {
  const story = messages.filter((message) => message.role === 'user' || message.role === 'ai');
  const unsummarized = story.length - (Number(summarizedCount) || 0);
  return story.slice(-Math.min(MAX_HISTORY, Math.max(MIN_HISTORY, unsummarized)));
}

/** Триггер ищется с начала слова, допускается окончание до 3 букв: «кот» ≠ «который». */
export function matchesTrigger(text, trigger) {
  const escaped = trigger.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}\\p{L}{0,3}(?![\\p{L}\\p{N}])`, 'iu').test(text);
}

/** Применяет ответ ИИ к АКТУАЛЬНОМУ состоянию кампании. */
export function applyAiTurn(campaign, aiData, { lootDesc = '', makeId = () => `item-${Date.now()}-${Math.random()}` } = {}) {
  const stats = campaign.stats.map((stat) => {
    const delta = (Array.isArray(aiData.statChanges) ? aiData.statChanges : [])
      .filter((change) => change?.name?.toLowerCase() === stat.name.toLowerCase())
      .reduce((sum, change) => sum + (Number(change.delta) || 0), 0);
    return delta ? { ...stat, value: clamp(stat.value + delta, 0, stat.max, stat.value) } : stat;
  });

  const inventory = [...campaign.inventory];
  for (const change of Array.isArray(aiData.inventoryChanges) ? aiData.inventoryChanges : []) {
    const name = typeof change?.name === 'string' ? change.name.trim() : '';
    if (!name) continue;
    const qty = Math.max(1, Math.trunc(Number(change.qty)) || 1);
    const index = inventory.findIndex((item) => item.name.toLowerCase() === name.toLowerCase());
    if (change.action === 'add') {
      if (index >= 0) inventory[index] = { ...inventory[index], qty: inventory[index].qty + qty };
      else inventory.push({ id: makeId(), name, qty, desc: change.desc || lootDesc });
    } else if (change.action === 'remove' && index >= 0) {
      const left = inventory[index].qty - qty;
      if (left <= 0) inventory.splice(index, 1);
      else inventory[index] = { ...inventory[index], qty: left };
    }
  }

  const update = aiData.vitalsUpdate || {};
  const vitals = campaign.vitals;
  return {
    ...campaign,
    stats,
    inventory,
    character: { ...campaign.character, rank: update.rank || campaign.character.rank },
    vitals: {
      ...vitals,
      hp: clamp(update.hp, 0, vitals.maxHp, vitals.hp),
      stamina: clamp(update.stamina, 0, vitals.maxStamina, vitals.stamina),
      hunger: update.hunger || vitals.hunger,
      gold: update.gold || vitals.gold,
    },
  };
}
