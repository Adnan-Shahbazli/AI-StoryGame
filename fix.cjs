const fs = require('fs');

const code = `import React, { useState, useEffect, useRef } from 'react';
import {
  Shield, Backpack, BookOpen, Sparkles, Volume2, VolumeX,
  Image as ImageIcon, Send, Plus, Trash2, Settings, LogOut,
  Cloud, RefreshCw, Brain, Menu, X
} from 'lucide-react';
import { supabase, generateGameTurn, summarizeChronicle, generateSceneImage } from './lib/services';
import { UI_THEMES, ART_STYLES } from './data/presets';

const DEFAULT_STATS = [
  { name: 'Сила', value: 5, max: 10 },
  { name: 'Выносливость', value: 5, max: 10 },
  { name: 'Скорость', value: 5, max: 10 },
  { name: 'Реакция', value: 5, max: 10 },
  { name: 'Интеллект', value: 5, max: 10 },
  { name: 'Логика', value: 5, max: 10 },
  { name: 'Харизма', value: 5, max: 10 },
  { name: 'Воля', value: 5, max: 10 },
  { name: 'Выживание', value: 5, max: 10 },
  { name: 'Ближний бой', value: 5, max: 10 },
  { name: 'Дальний бой', value: 5, max: 10 },
  { name: 'Техника / Магия', value: 5, max: 10 },
];

export default function App() {
  const [session, setSession] = useState(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');

  const [apiKey, setApiKey] = useState(() => localStorage.getItem('gemini_api_key') || '');
  const [keyInput, setKeyInput] = useState('');
  const [themeId, setThemeId] = useState(() => localStorage.getItem('ui_theme') || 'aether');
  const [syncStatus, setSyncStatus] = useState('saved');

  const [screen, setScreen] = useState('hub');
  const [campaigns, setCampaigns] = useState([]);
  const [activeCampaignId, setActiveCampaignId] = useState(null);

  const [customInput, setCustomInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatingImgId, setGeneratingImgId] = useState(null);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [sideTab, setSideTab] = useState('stats');

  const [autoSpeak, setAutoSpeak] = useState(false);
  const [speakingId, setSpeakingId] = useState(null);
  const [voices, setVoices] = useState([]);
  const [selectedVoiceURI, setSelectedVoiceURI] = useState('');

  const [newStory, setNewStory] = useState({
    title: '',
    artStyle: 'anime',
    worldLore: '',
    openingText: '',
    charName: '',
    charAge: 16,
    charRace: '',
    charBackground: '',
    charTraits: '',
    gold: '',
    inventoryText: '',
    stats: DEFAULT_STATS.map((s) => ({ ...s })),
  });

  const [newCard, setNewCard] = useState({ name: '', triggers: '', entry: '' });
  const [newItem, setNewItem] = useState({ name: '', qty: 1, desc: '' });

  const chatEndRef = useRef(null);
  const theme = UI_THEMES[themeId] || UI_THEMES.aether;
  const activeCampaign = campaigns.find((c) => c.id === activeCampaignId);

  useEffect(() => {
    const loadVoices = () => {
      const list = window.speechSynthesis?.getVoices() || [];
      setVoices(list);
      const ruVoice = list.find((v) => v.lang.toLowerCase().includes('ru'));
      if (ruVoice && !selectedVoiceURI) setSelectedVoiceURI(ruVoice.voiceURI);
    };
    loadVoices();
    window.speechSynthesis?.addEventListener('voiceschanged', loadVoices);
    return () => window.speechSynthesis?.removeEventListener('voiceschanged', loadVoices);
  }, [selectedVoiceURI]);

  useEffect(() => {
    if (!supabase) {
      setOfflineMode(true);
      loadLocalData();
      return;
    }
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      if (data.session) loadCloudData(data.session.user.id);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
      if (newSession) loadCloudData(newSession.user.id);
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeCampaign?.messages?.length, isGenerating]);

  async function loadCloudData(userId) {
    setSyncStatus('syncing');
    try {
      const { data: settings } = await supabase
        .from('user_settings')
        .select('*')
        .eq('user_id', userId)
        .single();

      if (settings) {
        if (settings.gemini_api_key) {
          setApiKey(settings.gemini_api_key);
          localStorage.setItem('gemini_api_key', settings.gemini_api_key);
        }
        if (settings.ui_theme) {
          setThemeId(settings.ui_theme);
          localStorage.setItem('ui_theme', settings.ui_theme);
        }
      }

      const { data: rows } = await supabase
        .from('campaigns')
        .select('*')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false });

      if (rows) {
        setCampaigns(rows.map((r) => ({ ...r.data, id: r.id, title: r.title })));
      }
      setSyncStatus('saved');
    } catch {
      setSyncStatus('error');
    }
  }

  function loadLocalData() {
    const saved = localStorage.getItem('local_campaigns');
    if (saved) setCampaigns(JSON.parse(saved));
  }

  async function saveSettings(newKey = apiKey, newTheme = themeId) {
    localStorage.setItem('gemini_api_key', newKey);
    localStorage.setItem('ui_theme', newTheme);
    if (supabase && session?.user) {
      setSyncStatus('syncing');
      const { error } = await supabase.from('user_settings').upsert({
        user_id: session.user.id,
        gemini_api_key: newKey,
        ui_theme: newTheme,
        updated_at: new Date().toISOString(),
      });
      setSyncStatus(error ? 'error' : 'saved');
    }
  }

  async function persistCampaign(updatedCampaign) {
    setCampaigns((prev) => {
      const exists = prev.some((c) => c.id === updatedCampaign.id);
      const next = exists
        ? prev.map((c) => (c.id === updatedCampaign.id ? updatedCampaign : c))
        : [updatedCampaign, ...prev];
      localStorage.setItem('local_campaigns', JSON.stringify(next));
      return next;
    });

    if (supabase && session?.user) {
      setSyncStatus('syncing');
      const { error } = await supabase.from('campaigns').upsert({
        id: updatedCampaign.id,
        user_id: session.user.id,
        title: updatedCampaign.title,
        data: updatedCampaign,
        updated_at: new Date().toISOString(),
      });
      setSyncStatus(error ? 'error' : 'saved');
    }
  }

  async function deleteCampaign(id) {
    setCampaigns((prev) => {
      const next = prev.filter((c) => c.id !== id);
      localStorage.setItem('local_campaigns', JSON.stringify(next));
      return next;
    });
    if (supabase && session?.user) {
      await supabase.from('campaigns').delete().eq('id', id);
    }
  }

  async function handleAuth(type) {
    if (!supabase) return;
    setAuthLoading(true);
    setAuthError('');
    const fn = type === 'login'
      ? supabase.auth.signInWithPassword({ email: authEmail, password: authPassword })
      : supabase.auth.signUp({ email: authEmail, password: authPassword });

    const { error } = await fn;
    if (error) setAuthError(error.message);
    setAuthLoading(false);
  }

  function toggleSpeak(msgId, text) {
    if (!window.speechSynthesis) return;
    if (speakingId === msgId) {
      window.speechSynthesis.cancel();
      setSpeakingId(null);
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    const voice = voices.find((v) => v.voiceURI === selectedVoiceURI);
    if (voice) utter.voice = voice;
    utter.lang = 'ru-RU';
    utter.rate = 1.05;
    utter.onend = () => setSpeakingId(null);
    setSpeakingId(msgId);
    window.speechSynthesis.speak(utter);
  }

  async function handleCreateCustomStory(e) {
    e.preventDefault();
    const invList = newStory.inventoryText
      .split(',')
      .map((s, idx) => ({ id: 'item-' + idx, name: s.trim(), qty: 1, desc: 'Стартовое снаряжение' }))
      .filter((i) => i.name);

    const newCamp = {
      id: crypto.randomUUID(),
      title: newStory.title.trim(),
      artStyle: newStory.artStyle,
      worldLore: newStory.worldLore.trim(),
      character: {
        name: newStory.charName.trim(),
        age: Number(newStory.charAge) || 18,
        race: newStory.charRace.trim() || 'Человек',
        background: newStory.charBackground.trim(),
        traits: newStory.charTraits.trim(),
        rank: 'Без ранга',
      },
      vitals: {
        hp: 100,
        maxHp: 100,
        stamina: 100,
        maxStamina: 100,
        hunger: 'Норма',
        gold: newStory.gold.trim() || '0',
      },
      stats: newStory.stats,
      inventory: invList,
      storyCards: [],
      chronicle: newStory.charName.trim() + ' начинает свою историю.',
      messages: [
        {
          id: 'msg-0',
          role: 'ai',
          text: newStory.openingText.trim(),
          choices: [
            'Осмотреться по сторонам и оценить обстановку',
            'Поговорить с тем, кто находится рядом',
            'Проверить снаряжение и сделать первый шаг',
          ],
          imageUrl: null,
          imagePrompt: newStory.openingText.trim().slice(0, 250),
        },
      ],
    };

    await persistCampaign(newCamp);
    setActiveCampaignId(newCamp.id);
    setScreen('play');
  }

  async function handlePlayerTurn(actionText) {
    if (!actionText.trim() || isGenerating || !activeCampaign) return;
    setCustomInput('');
    setIsGenerating(true);

    const userMsg = {
      id: 'u-' + Date.now(),
      role: 'user',
      text: actionText.trim(),
    };

    let workingCamp = {
      ...activeCampaign,
      messages: [...activeCampaign.messages, userMsg],
    };
    setCampaigns((prev) => prev.map((c) => (c.id === workingCamp.id ? workingCamp : c)));

    try {
      const aiData = await generateGameTurn({
        apiKey,
        campaign: workingCamp,
        playerAction: actionText.trim(),
      });

      let updatedStats = [...workingCamp.stats];
      if (Array.isArray(aiData.statChanges)) {
        aiData.statChanges.forEach((sc) => {
          updatedStats = updatedStats.map((st) =>
            st.name.toLowerCase() === sc.name?.toLowerCase()
              ? { ...st, value: Math.max(0, Math.min(st.max, st.value + Number(sc.delta || 0))) }
              : st
          );
        });
      }

      let updatedInv = [...workingCamp.inventory];
      if (Array.isArray(aiData.inventoryChanges)) {
        aiData.inventoryChanges.forEach((ic) => {
          const idx = updatedInv.findIndex((item) => item.name.toLowerCase() === ic.name?.toLowerCase());
          if (ic.action === 'add') {
            if (idx >= 0) {
              updatedInv[idx] = { ...updatedInv[idx], qty: updatedInv[idx].qty + (ic.qty || 1) };
            } else {
              updatedInv.push({
                id: 'item-' + Date.now() + '-' + Math.random(),
                name: ic.name,
                qty: ic.qty || 1,
                desc: ic.desc || 'Получено в приключении',
              });
            }
          } else if (ic.action === 'remove' && idx >= 0) {
            const left = updatedInv[idx].qty - (ic.qty || 1);
            if (left <= 0) updatedInv.splice(idx, 1);
            else updatedInv[idx] = { ...updatedInv[idx], qty: left };
          }
        });
      }

      const aiMsgId = 'ai-' + Date.now();
      let generatedImageUrl = null;

      if (aiData.shouldGenerateImage && aiData.imagePrompt) {
        try {
          generatedImageUrl = await generateSceneImage({
            apiKey,
            scenePrompt: aiData.imagePrompt,
            artStyleId: workingCamp.artStyle,
          });
        } catch (imgErr) {
          console.warn('Авто-генерация фото пропущена:', imgErr.message);
        }
      }

      const aiMsg = {
        id: aiMsgId,
        role: 'ai',
        text: aiData.narration,
        choices: aiData.choices?.slice(0, 3) || [],
        imageUrl: generatedImageUrl,
        imagePrompt: aiData.imagePrompt || aiData.narration.slice(0, 200),
      };

      let updatedChronicle = workingCamp.chronicle;
      const allMsgs = [...workingCamp.messages, aiMsg];

      if (allMsgs.length > 14 && allMsgs.length % 12 === 0) {
        updatedChronicle = await summarizeChronicle({
          apiKey,
          oldChronicle: workingCamp.chronicle,
          messagesToCompress: allMsgs.slice(-14, -4),
        });
      }

      const finalCamp = {
        ...workingCamp,
        character: {
          ...workingCamp.character,
          rank: aiData.vitalsUpdate?.rank || workingCamp.character.rank,
        },
        vitals: {
          ...workingCamp.vitals,
          hp: aiData.vitalsUpdate?.hp ?? workingCamp.vitals.hp,
          stamina: aiData.vitalsUpdate?.stamina ?? workingCamp.vitals.stamina,
          hunger: aiData.vitalsUpdate?.hunger || workingCamp.vitals.hunger,
          gold: aiData.vitalsUpdate?.gold || workingCamp.vitals.gold,
        },
        stats: updatedStats,
        inventory: updatedInv,
        chronicle: updatedChronicle,
        messages: allMsgs,
      };

      await persistCampaign(finalCamp);

      if (autoSpeak) {
        toggleSpeak(aiMsgId, aiData.narration);
      }
    } catch (err) {
      alert('Ошибка ИИ: ' + err.message);
    } finally {
      setIsGenerating(false);
    }
  }

  async function handleManualImage(msg) {
    if (generatingImgId || !activeCampaign) return;
    setGeneratingImgId(msg.id);
    try {
      const url = await generateSceneImage({
        apiKey,
        scenePrompt: msg.imagePrompt || msg.text.slice(0, 250),
        artStyleId: activeCampaign.artStyle,
      });
      const updated = {
        ...activeCampaign,
        messages: activeCampaign.messages.map((m) => (m.id === msg.id ? { ...m, imageUrl: url } : m)),
      };
      await persistCampaign(updated);
    } catch (err) {
      alert('Ошибка генерации фото: ' + err.message);
    } finally {
      setGeneratingImgId(null);
    }
  }

  if (supabase && !session && !offlineMode) {
    return (
      <div className={'min-h-screen flex items-center justify-center p-4 ' + theme.bg + ' ' + theme.text}>
        <div className={'w-full max-w-md rounded-2xl border p-6 shadow-2xl space-y-5 ' + theme.panel}>
          <div className="text-center space-y-1">
            <div className="inline-flex p-3 rounded-xl bg-indigo-500/10 text-indigo-400 mb-2">
              <Sparkles className="w-7 h-7" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight">Aether Chronicles</h1>
            <p className={'text-sm ' + theme.muted}>
              Войди в аккаунт, чтобы твои истории, инвентарь и ИИ-ключ синхронизировались между ПК и телефоном.
            </p>
          </div>

          <div className="space-y-3">
            <input
              type="email"
              placeholder="Твой Email"
              value={authEmail}
              onChange={(e) => setAuthEmail(e.target.value)}
              className={'w-full px-3.5 py-2.5 rounded-xl border focus:outline-none ' + theme.card}
            />
            <input
              type="password"
              placeholder="Пароль"
              value={authPassword}
              onChange={(e) => setAuthPassword(e.target.value)}
              className={'w-full px-3.5 py-2.5 rounded-xl border focus:outline-none ' + theme.card}
            />
            {authError && <p className="text-xs text-rose-400">{authError}</p>}

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                disabled={authLoading}
                onClick={() => handleAuth('login')}
                className={'py-2.5 rounded-xl font-medium transition cursor-pointer ' + theme.accent}
              >
                Войти
              </button>
              <button
                disabled={authLoading}
                onClick={() => handleAuth('signup')}
                className={'py-2.5 rounded-xl border hover:opacity-90 transition cursor-pointer ' + theme.card}
              >
                Регистрация
              </button>
            </div>
          </div>

          <div className="pt-2 border-t border-white/10 text-center">
            <button
              onClick={() => {
                setOfflineMode(true);
                loadLocalData();
              }}
              className={'text-xs hover:underline cursor-pointer ' + theme.muted}
            >
              Продолжить локально без облака (только это устройство)
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!apiKey) {
    return (
      <div className={'min-h-screen flex items-center justify-center p-4 ' + theme.bg + ' ' + theme.text}>
        <div className={'w-full max-w-lg rounded-2xl border p-6 shadow-2xl space-y-5 ' + theme.panel}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Brain className="w-6 h-6 text-indigo-400" />
              <h1 className="text-xl font-bold">Подключение ИИ-движка</h1>
            </div>
            <select
              value={themeId}
              onChange={(e) => {
                setThemeId(e.target.value);
                saveSettings(apiKey, e.target.value);
              }}
              className={'text-xs px-2.5 py-1.5 rounded-lg border ' + theme.card}
            >
              {Object.values(UI_THEMES).map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </div>

          <p className={'text-sm leading-relaxed ' + theme.muted}>
            Вставь свой ключ <strong>Google Gemini API</strong> один раз - он автоматически сохранится и будет работать на всех твоих устройствах.
          </p>

          <input
            type="password"
            placeholder="AIzaSy..."
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            className={'w-full px-4 py-3 rounded-xl border focus:outline-none ' + theme.card}
          />

          <button
            onClick={() => {
              if (!keyInput.trim()) return;
              setApiKey(keyInput.trim());
              saveSettings(keyInput.trim(), themeId);
            }}
            className={'w-full py-3 rounded-xl font-semibold transition cursor-pointer ' + theme.accent}
          >
            Сохранить ключ и продолжить
          </button>
        </div>
      </div>
    );
  }

  const Header = () => (
    <header className={'sticky top-0 z-30 border-b backdrop-blur-md px-4 py-2.5 flex items-center justify-between ' + theme.panel}>
      <div className="flex items-center gap-3">
        <button
          onClick={() => setScreen('hub')}
          className="flex items-center gap-2 font-bold text-base sm:text-lg tracking-tight cursor-pointer"
        >
          <Sparkles className="w-5 h-5 text-indigo-400" />
          <span>Aether RPG</span>
        </button>
        {session && (
          <span className={'hidden sm:inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border ' + theme.badge}>
            <Cloud className="w-3 h-3" />
            {syncStatus === 'syncing' ? 'Синхронизация...' : 'Облако'}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2">
        <select
          value={themeId}
          onChange={(e) => {
            setThemeId(e.target.value);
            saveSettings(apiKey, e.target.value);
          }}
          title="Тема интерфейса"
          className={'text-xs px-2 py-1.5 rounded-lg border cursor-pointer ' + theme.card}
        >
          {Object.values(UI_THEMES).map((t) => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </select>

        <button
          onClick={() => {
            setKeyInput(apiKey);
            setApiKey('');
          }}
          title="Изменить API-ключ"
          className={'p-2 rounded-lg border hover:opacity-80 cursor-pointer ' + theme.card}
        >
          <Settings className="w-4 h-4" />
        </button>

        {session && (
          <button
            onClick={() => supabase.auth.signOut()}
            title="Выйти из аккаунта"
            className={'p-2 rounded-lg border hover:opacity-80 cursor-pointer ' + theme.card}
          >
            <LogOut className="w-4 h-4" />
          </button>
        )}

        {screen === 'play' && (
          <button
            onClick={() => setMobileDrawerOpen(true)}
            className={'lg:hidden p-2 rounded-lg border ' + theme.card}
          >
            <Menu className="w-4 h-4" />
          </button>
        )}
      </div>
    </header>
  );

  if (screen === 'hub') {
    return (
      <div className={'min-h-screen ' + theme.bg + ' ' + theme.text}>
        <Header />
        <main className="max-w-4xl mx-auto p-4 sm:p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-2xl font-bold">Твои истории</h2>
              <p className={'text-sm ' + theme.muted}>Создай новый мир с нуля или продолжай уже начатую кампанию.</p>
            </div>
            <button
              onClick={() => setScreen('creator')}
              className={'inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl font-medium cursor-pointer ' + theme.accent}
            >
              <Plus className="w-4 h-4" />
              Создать новую историю
            </button>
          </div>

          {campaigns.length === 0 ? (
            <div className={'rounded-2xl border border-dashed p-12 text-center space-y-3 ' + theme.card}>
              <p className={'text-sm ' + theme.muted}>
                В памяти пока пусто. Нажми «Создать новую историю», чтобы задать мир, персонажа, статы и стартовую сцену.
              </p>
              <button
                onClick={() => setScreen('creator')}
                className={'inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium cursor-pointer ' + theme.accent}
              >
                <Plus className="w-4 h-4" />
                Создать первую историю
              </button>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 gap-4">
              {campaigns.map((camp) => (
                <div
                  key={camp.id}
                  className={'rounded-2xl border p-5 flex flex-col justify-between gap-4 ' + theme.card}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-lg">{camp.title}</span>
                      <button
                        onClick={() => deleteCampaign(camp.id)}
                        className="text-rose-400 hover:text-rose-300 p-1 cursor-pointer"
                        title="Удалить историю"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <p className={'text-xs mt-1 ' + theme.muted}>
                      Герой: {camp.character.name} ({camp.character.rank}) | Ходов: {camp.messages.length}
                    </p>
                    <p className={'text-xs mt-3 line-clamp-3 leading-relaxed ' + theme.muted}>
                      {camp.messages[camp.messages.length - 1]?.text}
                    </p>
                  </div>
                  <button
                    onClick={() => {
                      setActiveCampaignId(camp.id);
                      setScreen('play');
                    }}
                    className={'w-full py-2.5 rounded-xl text-sm font-medium cursor-pointer ' + theme.accent}
                  >
                    Продолжить игру
                  </button>
                </div>
              ))}
            </div>
          )}
        </main>
      </div>
    );
  }

  if (screen === 'creator') {
    return (
      <div className={'min-h-screen ' + theme.bg + ' ' + theme.text}>
        <Header />
        <form onSubmit={handleCreateCustomStory} className="max-w-3xl mx-auto p-4 sm:p-6 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-2xl font-bold">Создание новой истории</h2>
            <button
              type="button"
              onClick={() => setScreen('hub')}
              className={'text-sm px-3 py-1.5 rounded-lg border cursor-pointer ' + theme.card}
            >
              Назад
            </button>
          </div>

          <div className={'rounded-2xl border p-5 space-y-4 ' + theme.panel}>
            <h3 className="font-semibold text-base">1. Мир, правила и визуальный стиль</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className={'block text-xs mb-1 ' + theme.muted}>Название истории *</label>
                <input
                  required
                  placeholder="Введи название..."
                  value={newStory.title}
                  onChange={(e) => setNewStory({ ...newStory, title: e.target.value })}
                  className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
                />
              </div>
              <div>
                <label className={'block text-xs mb-1 ' + theme.muted}>Стиль генерации иллюстраций</label>
                <select
                  value={newStory.artStyle}
                  onChange={(e) => setNewStory({ ...newStory, artStyle: e.target.value })}
                  className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
                >
                  {ART_STYLES.map((st) => (
                    <option key={st.id} value={st.id}>{st.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className={'block text-xs mb-1 ' + theme.muted}>Описание мира, лора и правил игры *</label>
              <textarea
                required
                rows={4}
                placeholder="Опиши сеттинг, расы, главную проблему мира, правила боя и атмосферы..."
                value={newStory.worldLore}
                onChange={(e) => setNewStory({ ...newStory, worldLore: e.target.value })}
                className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
              />
            </div>

            <div>
              <label className={'block text-xs mb-1 ' + theme.muted}>Стартовая сцена (первое сообщение Мастера) *</label>
              <textarea
                required
                rows={4}
                placeholder="Опиши, где начинается история и что происходит в первую секунду..."
                value={newStory.openingText}
                onChange={(e) => setNewStory({ ...newStory, openingText: e.target.value })}
                className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
              />
            </div>
          </div>

          <div className={'rounded-2xl border p-5 space-y-4 ' + theme.panel}>
            <h3 className="font-semibold text-base">2. Персонаж, инвентарь и статы</h3>
            <div className="grid sm:grid-cols-4 gap-3">
              <input
                required
                placeholder="Имя героя *"
                value={newStory.charName}
                onChange={(e) => setNewStory({ ...newStory, charName: e.target.value })}
                className={'px-3 py-2 rounded-xl border ' + theme.card}
              />
              <input
                type="number"
                placeholder="Возраст"
                value={newStory.charAge}
                onChange={(e) => setNewStory({ ...newStory, charAge: e.target.value })}
                className={'px-3 py-2 rounded-xl border ' + theme.card}
              />
              <input
                placeholder="Раса (Человек...)"
                value={newStory.charRace}
                onChange={(e) => setNewStory({ ...newStory, charRace: e.target.value })}
                className={'px-3 py-2 rounded-xl border ' + theme.card}
              />
              <input
                placeholder="Стартовые деньги"
                value={newStory.gold}
                onChange={(e) => setNewStory({ ...newStory, gold: e.target.value })}
                className={'px-3 py-2 rounded-xl border ' + theme.card}
              />
            </div>

            <textarea
              rows={2}
              placeholder="Предыстория, положение в стране и навыки героя..."
              value={newStory.charBackground}
              onChange={(e) => setNewStory({ ...newStory, charBackground: e.target.value })}
              className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
            />

            <input
              placeholder="Черты характера (добрый, аналитичный, упрямый...)"
              value={newStory.charTraits}
              onChange={(e) => setNewStory({ ...newStory, charTraits: e.target.value })}
              className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
            />

            <input
              placeholder="Стартовый инвентарь через запятую"
              value={newStory.inventoryText}
              onChange={(e) => setNewStory({ ...newStory, inventoryText: e.target.value })}
              className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
            />

            <div>
              <label className={'block text-xs mb-2 ' + theme.muted}>Начальные характеристики (от 1 до 10)</label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {newStory.stats.map((st, idx) => (
                  <div key={st.name} className={'flex items-center justify-between px-3 py-1.5 rounded-xl border text-xs ' + theme.card}>
                    <span>{st.name}</span>
                    <input
                      type="number"
                      min={0}
                      max={10}
                      value={st.value}
                      onChange={(e) => {
                        const val = Math.max(0, Math.min(10, Number(e.target.value) || 0));
                        const nextStats = newStory.stats.map((item, i) => (i === idx ? { ...item, value: val } : item));
                        setNewStory({ ...newStory, stats: nextStats });
                      }}
                      className="w-12 text-right bg-transparent font-bold text-indigo-400 focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>

          <button
            type="submit"
            className={'w-full py-3 rounded-xl font-semibold cursor-pointer ' + theme.accent}
          >
            Создать и начать игру
          </button>
        </form>
      </div>
    );
  }

  if (!activeCampaign) return null;

  const lastAiMsg = [...activeCampaign.messages].reverse().find((m) => m.role === 'ai');

  const SidePanelContent = () => (
    <div className="flex flex-col h-full">
      <div className="grid grid-cols-4 border-b border-white/10 text-xs font-medium">
        {[
          { id: 'stats', label: 'Статы', icon: Shield },
          { id: 'inv', label: 'Рюкзак', icon: Backpack },
          { id: 'lore', label: 'Лорбук', icon: BookOpen },
          { id: 'memory', label: 'Память', icon: Brain },
        ].map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              onClick={() => setSideTab(tab.id)}
              className={'py-2.5 flex flex-col items-center gap-1 border-b-2 transition cursor-pointer ' + (
                sideTab === tab.id ? 'border-indigo-500 text-indigo-400' : 'border-transparent ' + theme.muted
              )}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div className="p-4 overflow-y-auto flex-1 space-y-4 text-sm">
        {sideTab === 'stats' && (
          <>
            <div className={'rounded-xl border p-3 space-y-2 ' + theme.card}>
              <div className="flex justify-between items-center">
                <span className="font-bold text-base">{activeCampaign.character.name}</span>
                <span className={'text-xs px-2 py-0.5 rounded-full border ' + theme.badge}>
                  {activeCampaign.character.rank}
                </span>
              </div>
              <p className={'text-xs ' + theme.muted}>{activeCampaign.character.race}</p>

              <div className="space-y-1.5 pt-1">
                <div>
                  <div className="flex justify-between text-xs mb-0.5">
                    <span>Здоровье (HP)</span>
                    <span>{activeCampaign.vitals.hp}/{activeCampaign.vitals.maxHp}</span>
                  </div>
                  <div className="w-full h-2 bg-black/40 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-rose-500 transition-all"
                      style={{ width: (activeCampaign.vitals.hp / activeCampaign.vitals.maxHp) * 100 + '%' }}
                    />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between text-xs mb-0.5">
                    <span>Выносливость</span>
                    <span>{activeCampaign.vitals.stamina}/{activeCampaign.vitals.maxStamina}</span>
                  </div>
                  <div className="w-full h-2 bg-black/40 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 transition-all"
                      style={{ width: (activeCampaign.vitals.stamina / activeCampaign.vitals.maxStamina) * 100 + '%' }}
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-2 text-xs">
                <div className="p-2 rounded-lg bg-black/20">
                  <span className={theme.muted}>Кошелёк:</span>
                  <div className="font-semibold mt-0.5">{activeCampaign.vitals.gold}</div>
                </div>
                <div className="p-2 rounded-lg bg-black/20">
                  <span className={theme.muted}>Состояние:</span>
                  <div className="font-semibold mt-0.5">{activeCampaign.vitals.hunger}</div>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider opacity-70">Характеристики</div>
              <div className="grid grid-cols-2 gap-2">
                {activeCampaign.stats.map((st) => (
                  <div key={st.name} className={'px-2.5 py-1.5 rounded-lg border flex justify-between items-center text-xs ' + theme.card}>
                    <span>{st.name}</span>
                    <span className="font-bold text-indigo-400">{st.value}/{st.max}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className={'rounded-xl border p-3 space-y-2 text-xs ' + theme.card}>
              <div className="font-semibold">Озвучка ответов</div>
              <label className="flex items-center justify-between cursor-pointer">
                <span>Авто-озвучка новых реплик</span>
                <input
                  type="checkbox"
                  checked={autoSpeak}
                  onChange={(e) => setAutoSpeak(e.target.checked)}
                />
              </label>
              <select
                value={selectedVoiceURI}
                onChange={(e) => setSelectedVoiceURI(e.target.value)}
                className={'w-full px-2 py-1.5 rounded-lg border ' + theme.card}
              >
                {voices.map((v) => (
                  <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang})</option>
                ))}
              </select>
            </div>
          </>
        )}

        {sideTab === 'inv' && (
          <div className="space-y-3">
            <div className={'text-xs ' + theme.muted}>
              ИИ сам добавляет и убирает предметы по ходу сюжета, но ты можешь править рюкзак вручную.
            </div>
            <div className="space-y-2">
              {activeCampaign.inventory.map((item) => (
                <div key={item.id} className={'p-2.5 rounded-xl border flex justify-between items-