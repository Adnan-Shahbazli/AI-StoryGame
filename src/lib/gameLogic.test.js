import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAiTurn, matchesTrigger, selectHistory } from './gameLogic.js';

const campaign = () => ({
  character: { rank: 'r' },
  vitals: { hp: 50, maxHp: 100, stamina: 50, maxStamina: 100, hunger: 'ok', gold: '1' },
  stats: [{ name: 'Сила', value: 9, max: 10 }],
  inventory: [{ id: 'i1', name: 'Меч', qty: 1 }],
});

test('здоровье, выносливость и статы остаются в границах', () => {
  const next = applyAiTurn(campaign(), {
    vitalsUpdate: { hp: 999, stamina: -50 },
    statChanges: [{ name: 'сила', delta: 5 }],
  });
  assert.deepEqual([next.vitals.hp, next.vitals.stamina, next.stats[0].value], [100, 0, 10]);
});

test('инвентарь: добавление и удаление', () => {
  const next = applyAiTurn(campaign(), {
    inventoryChanges: [{ action: 'add', name: 'Ключ', qty: 2 }, { action: 'remove', name: 'меч' }],
  });
  assert.deepEqual(next.inventory.map((item) => [item.name, item.qty]), [['Ключ', 2]]);
});

test('триггер лора не срабатывает внутри другого слова', () => {
  assert.equal(matchesTrigger('тот, который ушёл', 'кот'), false);
  assert.equal(matchesTrigger('скот', 'кот'), false);
  assert.equal(matchesTrigger('гладит кота', 'кот'), true);
});

test('в запрос попадает всё, чего ещё нет в летописи', () => {
  const messages = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? 'user' : 'ai', text: String(i) }));
  assert.equal(selectHistory(messages, 0).length, 40);
  assert.equal(selectHistory(messages, 38).length, 12);
});
