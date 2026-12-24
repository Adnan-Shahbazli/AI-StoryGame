import React, { useState, useEffect, useRef } from 'react';
import {
  Shield, Backpack, BookOpen, Sparkles, Volume2, VolumeX,
  Image as ImageIcon, Send, Plus, Trash2, Settings, LogOut,
  Cloud, RefreshCw, Brain, Menu, X, Download, Upload, ArrowLeftRight
} from 'lucide-react';
import { supabase, generateGameTurn, generateOutOfCharacterReply, summarizeChronicle, generateSceneImage, generateSpeechAudio } from './lib/services';
import { UI_THEMES, ART_STYLES, STORY_GENRES, GEMINI_TTS_VOICES, getGenreStats, TRANSLATIONS } from './data/presets';
import { applyAiTurn, DEFAULT_CHRONICLE_INTERVAL } from './lib/gameLogic';

function makeDefaultStats(lang, genre = 'fantasy') {
  return getGenreStats(lang, genre);
}

function readImageCredentials(userId) {
  const scope = userId || 'offline';
  return {
    scope,
    accountId: localStorage.getItem(`cloudflare_account_id_${scope}`) || '',
    apiToken: localStorage.getItem(`cloudflare_api_token_${scope}`) || '',
  };
}

function positiveIntegerOrDefault(value, fallback = DEFAULT_CHRONICLE_INTERVAL) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function nonnegativeIntegerOrDefault(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function normalizeCampaign(campaign) {
  if (!campaign || typeof campaign !== 'object') return null;
  const character = campaign.character && typeof campaign.character === 'object' ? campaign.character : {};
  const vitals = campaign.vitals && typeof campaign.vitals === 'object' ? campaign.vitals : {};
  const historyMessages = Array.isArray(campaign.messages)
    ? campaign.messages.filter((message) => message && (message.role === 'user' || message.role === 'ai'))
    : [];
  const existingPlayerTurns = historyMessages.filter((message) => message.role === 'user').length;
  return {
    ...campaign,
    title: typeof campaign.title === 'string' ? campaign.title : '',
    genre: typeof campaign.genre === 'string' ? campaign.genre : 'custom',
    genreDetails: typeof campaign.genreDetails === 'string' ? campaign.genreDetails : '',
    // Старое значение по умолчанию (500) приводило к потере памяти — переносим один раз.
    chronicleInterval: campaign.memoryVersion !== 2 && Number(campaign.chronicleInterval) === 500
      ? DEFAULT_CHRONICLE_INTERVAL
      : positiveIntegerOrDefault(campaign.chronicleInterval),
    memoryVersion: 2,
    chronicleSummaryThroughMessageCount: nonnegativeIntegerOrDefault(
      campaign.chronicleSummaryThroughMessageCount,
      historyMessages.length
    ),
    chronicleLastSummaryTurn: nonnegativeIntegerOrDefault(campaign.chronicleLastSummaryTurn, existingPlayerTurns),
    chronicleLastAttemptTurn: nonnegativeIntegerOrDefault(campaign.chronicleLastAttemptTurn, existingPlayerTurns),
    character: {
      ...character,
      name: typeof character.name === 'string' ? character.name : '',
      rank: typeof character.rank === 'string' ? character.rank : '',
      race: typeof character.race === 'string' ? character.race : '',
    },
    vitals: {
      ...vitals,
      hp: Number.isFinite(Number(vitals.hp)) ? Number(vitals.hp) : 0,
      maxHp: Number.isFinite(Number(vitals.maxHp)) && Number(vitals.maxHp) > 0 ? Number(vitals.maxHp) : 100,
      stamina: Number.isFinite(Number(vitals.stamina)) ? Number(vitals.stamina) : 0,
      maxStamina: Number.isFinite(Number(vitals.maxStamina)) && Number(vitals.maxStamina) > 0 ? Number(vitals.maxStamina) : 100,
      hunger: typeof vitals.hunger === 'string' || typeof vitals.hunger === 'number' ? vitals.hunger : '',
      gold: typeof vitals.gold === 'string' || typeof vitals.gold === 'number' ? vitals.gold : '0',
    },
    stats: Array.isArray(campaign.stats)
      ? campaign.stats
        .filter((item) => item && typeof item === 'object' && typeof item.name === 'string')
        .map((item) => ({ ...item, value: Number(item.value) || 0, max: Number(item.max) || 10 }))
      : [],
    inventory: Array.isArray(campaign.inventory)
      ? campaign.inventory
        .filter((item) => item && typeof item === 'object')
        .map((item, index) => ({
          ...item,
          id: item.id ?? `item-restored-${index}`,
          name: typeof item.name === 'string' ? item.name : '',
          qty: Number(item.qty) || 1,
          desc: typeof item.desc === 'string' ? item.desc : '',
        }))
      : [],
    storyCards: Array.isArray(campaign.storyCards)
      ? campaign.storyCards
        .filter((item) => item && typeof item === 'object')
        .map((item, index) => ({
          ...item,
          id: item.id ?? `card-restored-${index}`,
          name: typeof item.name === 'string' ? item.name : '',
          triggers: typeof item.triggers === 'string' ? item.triggers : '',
          entry: typeof item.entry === 'string' ? item.entry : '',
        }))
      : [],
    messages: Array.isArray(campaign.messages)
      ? campaign.messages
        .filter((message) => message && typeof message === 'object')
        .map((message, index) => ({
          ...message,
          id: message.id ?? `message-restored-${index}`,
          role: ['user', 'ai', 'ooc_user', 'ooc_ai'].includes(message.role) ? message.role : 'ai',
          text: typeof message.text === 'string' ? message.text : String(message.text ?? ''),
          choices: Array.isArray(message.choices)
            ? message.choices.filter((choice) => typeof choice === 'string')
            : [],
          imageUrl: typeof message.imageUrl === 'string' ? message.imageUrl : null,
        }))
      : [],
    chronicle: typeof campaign.chronicle === 'string' ? campaign.chronicle : '',
  };
}

function isStorageQuotaError(error) {
  return error?.name === 'QuotaExceededError' ||
    error?.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    error?.code === 22 ||
    error?.code === 1014;
}

function campaignCacheKey(userId) {
  return userId ? `local_campaigns_${userId}` : 'local_campaigns';
}

function writeCampaignCache(campaigns, userId) {
  const key = campaignCacheKey(userId);
  const cachedCampaigns = campaigns.map((campaign) => {
    const messages = Array.isArray(campaign.messages)
      ? campaign.messages.map((message) => ({ ...message }))
      : [];
    return { ...campaign, messages };
  });
  const images = [];

  for (const campaign of cachedCampaigns.slice().reverse()) {
    for (const message of [...campaign.messages].reverse()) {
      if (typeof message.imageUrl === 'string' && message.imageUrl.startsWith('data:image/')) {
        images.push({ message, url: message.imageUrl });
        message.imageUrl = null;
      }
    }
  }

  const baseSerialized = JSON.stringify(cachedCampaigns);
  const maxCacheBytes = 3.5 * 1024 * 1024;
  let remainingBytes = Math.max(0, maxCacheBytes - baseSerialized.length * 2);
  let prunedImages = images.length;

  for (const image of images.slice().reverse()) {
    const imageBytes = image.url.length * 2;
    if (imageBytes <= remainingBytes) {
      image.message.imageUrl = image.url;
      remainingBytes -= imageBytes;
      prunedImages -= 1;
    }
  }

  const serialized = prunedImages === images.length ? baseSerialized : JSON.stringify(cachedCampaigns);
  try {
    localStorage.setItem(key, serialized);
    return { prunedImages, error: null };
  } catch (error) {
    if (!isStorageQuotaError(error)) return { prunedImages: 0, error };
  }

  try {
    localStorage.setItem(key, baseSerialized);
    return { prunedImages: images.length, error: null };
  } catch (error) {
    return { prunedImages, error };
  }
}

function renderNarration(text) {
  const paragraphs = String(text || '').trim().split(/\n\s*\n/).filter(Boolean);
  const dialoguePattern = /(«[^»]+»|“[^”]+”|"[^"]+")/g;
  const isDialogue = /^(?:«[^»]+»|“[^”]+”|"[^"]+")$/;
  const moodPatterns = [
    ['danger', /(?<!\p{L})(?:опасн|угроз|враг|напада|атак|кров(?!ат)|клинок|оруж|твар|чудовищ|монстр|засад|ранен|удар(?!ени)|взрыв|рёв|рев|скрежет|погон(?!ы)|преслед)|(?:^|[^a-z])(?:danger|threat|enemy|attack|blood|blade|weapon|beast|monster|ambush|wound|roar|explosion|chase|pursuit)(?:$|[^a-z])/iu],
    ['mystery', /(?<!\p{L})(?:неизвест|таин|загад|непонят|странн|безымян|необъясним|туман|шепот|шёпот|тень|аномал|невидим|пульсир|мрак)|(?:^|[^a-z])(?:myster(?:y|ious)|unknown|unexplained|unfamiliar|strange|shadow|whisper|fog|unseen|anomaly|unmarked)(?:$|[^a-z])/iu],
    ['ancient', /(?<!\p{L})(?:древн|старин|пергамент|свиток|рукопис|манускрипт|реликви|артефакт|надпис|иероглиф|руна|пожелт|выцветш|летопис)|(?:^|[^a-z])(?:ancient|antique|old|parchment|scroll|manuscript|relic|artifact|inscription|hieroglyph|rune|weathered|faded|tome)(?:$|[^a-z])/iu],
  ];
  const classifyMood = (sentence) => moodPatterns.find(([, pattern]) => pattern.test(sentence))?.[0];

  return paragraphs.map((paragraph, paragraphIndex) => (
    <p className="story-message__paragraph" key={paragraphIndex}>
      {(paragraph.match(/[^.!?…]+(?:[.!?…]+["»”']*\s*|$)|[.!?…]+/g) || [paragraph])
        .map((sentence, sentenceIndex) => {
          const parts = sentence.split(dialoguePattern).map((part, partIndex) => (
            isDialogue.test(part)
              ? <span className="story-message__dialogue" key={partIndex}>{part}</span>
              : part
          ));
          const mood = classifyMood(sentence);
          return mood
            ? <span className={`story-message__mood story-message__mood--${mood}`} key={sentenceIndex}>{parts}</span>
            : <span key={sentenceIndex}>{parts}</span>;
        })}
    </p>
  ));
}

function preloadNarrationAudio(audio, src, lang) {
  return new Promise((resolve, reject) => {
    let timeoutId;
    const cleanup = () => {
      clearTimeout(timeoutId);
      audio.removeEventListener('loadeddata', handleReady);
      audio.removeEventListener('canplay', handleReady);
      audio.removeEventListener('error', handleError);
      audio.removeEventListener('abort', handleAbort);
    };
    const handleReady = () => {
      cleanup();
      resolve();
    };
    const handleError = () => {
      cleanup();
      reject(new Error(lang === 'en' ? 'Audio could not be prepared' : 'Не удалось подготовить аудио'));
    };
    const handleAbort = () => {
      cleanup();
      reject(new Error(lang === 'en' ? 'Audio preparation was interrupted' : 'Подготовка аудио прервана'));
    };

    if (audio.readyState >= 2) {
      resolve();
      return;
    }

    audio.addEventListener('loadeddata', handleReady);
    audio.addEventListener('canplay', handleReady);
    audio.addEventListener('error', handleError);
    audio.addEventListener('abort', handleAbort);
    timeoutId = setTimeout(() => {
      cleanup();
      reject(new Error(lang === 'en' ? 'Audio preparation timed out' : 'Подготовка аудио заняла слишком много времени'));
    }, 20000);
    audio.src = src;
    audio.load();
    if (audio.readyState >= 2) handleReady();
  });
}

export default function App() {
  const [lang, setLang] = useState(() => localStorage.getItem('ui_lang') || 'ru');
  const t = TRANSLATIONS[lang] || TRANSLATIONS.ru;

  const [session, setSession] = useState(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authMessage, setAuthMessage] = useState('');

  const [apiKey, setApiKey] = useState(() => localStorage.getItem('gemini_api_key') || '');
  const [keyInput, setKeyInput] = useState('');
  const [imageCredentialDraft, setImageCredentialDraft] = useState(null);
  const [imageCredentialError, setImageCredentialError] = useState('');
  const [themeId, setThemeId] = useState(() => localStorage.getItem('ui_theme') || 'aether');
  const [sidebarPositionOverride, setSidebarPositionOverride] = useState(() => {
    const saved = localStorage.getItem('sidebar_position');
    return saved === 'left' || saved === 'right' ? saved : '';
  });
  const [syncStatus, setSyncStatus] = useState('saved');
  const [syncError, setSyncError] = useState('');
  const [storageWarning, setStorageWarning] = useState('');

  const [screen, setScreen] = useState('hub');
  const [campaigns, setCampaigns] = useState([]);
  const campaignsRef = useRef(campaigns);
  const [activeCampaignId, setActiveCampaignId] = useState(null);

  const [customInput, setCustomInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [isOocMode, setIsOocMode] = useState(false);
  const [generatingImgId, setGeneratingImgId] = useState(null);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [sideTab, setSideTab] = useState('stats');

  const [autoSpeak, setAutoSpeak] = useState(false);
  const [speakingId, setSpeakingId] = useState(null);
  const [ttsLoadingId, setTtsLoadingId] = useState(null);
  const [selectedTtsVoice, setSelectedTtsVoice] = useState(() => {
    const savedVoice = localStorage.getItem('gemini_tts_voice');
    return GEMINI_TTS_VOICES.some((voice) => voice.id === savedVoice) ? savedVoice : 'Sulafat';
  });
  const [ttsError, setTtsError] = useState('');
  const [voices, setVoices] = useState([]);
  const [selectedVoiceURI, setSelectedVoiceURI] = useState('');
  const imageCredentialScope = session?.user?.id || 'offline';
  const storedImageCredentials = readImageCredentials(imageCredentialScope);
  const activeImageCredentials = imageCredentialDraft?.scope === imageCredentialScope
    ? imageCredentialDraft
    : storedImageCredentials;
  const cloudflareAccountId = activeImageCredentials.accountId;
  const cloudflareApiToken = activeImageCredentials.apiToken;

  const [newStory, setNewStory] = useState(() => ({
    title: '',
    genre: 'fantasy',
    genreDetails: '',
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
    stats: makeDefaultStats(localStorage.getItem('ui_lang') || 'ru'),
  }));

  const [newCard, setNewCard] = useState({ name: '', triggers: '', entry: '' });
  const [newItem, setNewItem] = useState({ name: '', qty: 1, desc: '' });

  const chatEndRef = useRef(null);
  const templateFileInputRef = useRef(null);
  const campaignFileInputRef = useRef(null);
  const speechAudioRef = useRef(null);
  const speechRequestRef = useRef(0);
  const speechAudioCacheRef = useRef(new Map());
  const chronicleSaveRef = useRef(null);
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [templateError, setTemplateError] = useState('');
  const [campaignTransferError, setCampaignTransferError] = useState('');
  const theme = UI_THEMES[themeId] || UI_THEMES.aether;
  const sidebarPosition = sidebarPositionOverride || (
    ['grimoire', 'terminal', 'amethyst'].includes(themeId) ? 'left' : 'right'
  );
  const activeCampaign = normalizeCampaign(campaigns.find((c) => c.id === activeCampaignId));
  const [chronicleIntervalDraft, setChronicleIntervalDraft] = useState(null);
  const chronicleIntervalValue = chronicleIntervalDraft && activeCampaign
    && chronicleIntervalDraft.campaignId === activeCampaign.id
    ? chronicleIntervalDraft.value
    : String(activeCampaign?.chronicleInterval ?? DEFAULT_CHRONICLE_INTERVAL);

  function updateCampaigns(nextOrUpdater) {
    const next = typeof nextOrUpdater === 'function'
      ? nextOrUpdater(campaignsRef.current)
      : nextOrUpdater;
    campaignsRef.current = next;
    setCampaigns(next);
    return next;
  }

  function toggleSidebarPosition() {
    const nextPosition = sidebarPosition === 'left' ? 'right' : 'left';
    setSidebarPositionOverride(nextPosition);
    localStorage.setItem('sidebar_position', nextPosition);
  }

  function switchLanguage(nextLang) {
    setLang(nextLang);
    localStorage.setItem('ui_lang', nextLang);
    setNewStory((prev) => ({
      ...prev,
      stats: makeDefaultStats(nextLang, prev.genre),
    }));
  }

  useEffect(() => {
    const loadVoices = () => {
      const list = window.speechSynthesis?.getVoices() || [];
      setVoices(list);
      const targetPrefix = lang === 'en' ? 'en' : 'ru';
      const matched = list.find((v) => v.lang.toLowerCase().startsWith(targetPrefix));
      if (matched) setSelectedVoiceURI(matched.voiceURI);
    };
    loadVoices();
    window.speechSynthesis?.addEventListener('voiceschanged', loadVoices);
    return () => window.speechSynthesis?.removeEventListener('voiceschanged', loadVoices);
  }, [lang]);

  useEffect(() => () => {
    speechRequestRef.current += 1;
    speechAudioRef.current?.pause();
    window.speechSynthesis?.cancel();
  }, []);

  useEffect(() => {
    if (!supabase) return;
    let loadedUserId = null;
    const loadOnce = (userId) => {
      if (loadedUserId === userId) return;
      loadedUserId = userId;
      // Supabase не рекомендует вызывать свои методы прямо внутри onAuthStateChange.
      setTimeout(() => loadCloudData(userId), 0);
    };
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      if (data.session) loadOnce(data.session.user.id);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((event, newSession) => {
      setSession(newSession);
      if (newSession) loadOnce(newSession.user.id);
      if (event === 'SIGNED_OUT') {
        loadedUserId = null;
        localStorage.removeItem('gemini_api_key');
        setApiKey('');
        setKeyInput('');
        updateCampaigns([]);
        setActiveCampaignId(null);
        setOfflineMode(false);
        setScreen('hub');
      }
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeCampaign?.messages?.length, isGenerating]);

  async function loadCloudData(userId) {
    setSyncStatus('syncing');
    setSyncError('');
    try {
      const { data: settings, error: settingsError } = await supabase
        .from('user_settings')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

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

      const { data: rows, error: campaignsError } = await supabase
        .from('campaigns')
        .select('*')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false });

      if (campaignsError) throw campaignsError;
      if (rows) {
        updateCampaigns(rows
          .map((row) => normalizeCampaign({ ...row.data, id: row.id, title: row.title }))
          .filter(Boolean));
      }
      if (settingsError) {
        setSyncStatus('error');
        setSyncError(settingsError.message);
      } else {
        setSyncStatus('saved');
      }
    } catch (error) {
      loadLocalData(userId);
      setSyncStatus('error');
      setSyncError(error instanceof Error ? error.message : t.syncUnexpectedError);
    }
  }

  function loadLocalData(userId) {
    try {
      const saved = localStorage.getItem(campaignCacheKey(userId));
      const loaded = saved ? JSON.parse(saved) : [];
      if (!Array.isArray(loaded)) throw new Error('Invalid local campaign data');
      updateCampaigns(loaded.map(normalizeCampaign).filter(Boolean));
    } catch (error) {
      setStorageWarning(lang === 'en'
        ? 'Saved local stories could not be read. Your cloud copy, if any, is unchanged.'
        : 'Не удалось прочитать локально сохранённые истории. Облачные копии, если они есть, не затронуты.');
      console.error('Unable to load local campaigns:', error);
    }
  }

  async function saveSettings(newKey = apiKey, newTheme = themeId) {
    localStorage.setItem('gemini_api_key', newKey);
    localStorage.setItem('ui_theme', newTheme);
    if (supabase && session?.user) {
      setSyncStatus('syncing');
      setSyncError('');
      try {
        const { error } = await supabase.from('user_settings').upsert({
          user_id: session.user.id,
          gemini_api_key: newKey,
          ui_theme: newTheme,
          updated_at: new Date().toISOString(),
        });
        if (error) throw error;
        setSyncStatus('saved');
      } catch (error) {
        setSyncStatus('error');
        setSyncError(error instanceof Error ? error.message : t.syncUnexpectedError);
      }
    }
  }

  function saveImageCredentials() {
    const accountId = cloudflareAccountId.trim();
    const apiToken = cloudflareApiToken.trim();
    if (Boolean(accountId) !== Boolean(apiToken)) {
      setImageCredentialError(t.imageCredentialsPairRequired);
      return false;
    }

    const userId = session?.user?.id || 'offline';
    const accountIdKey = `cloudflare_account_id_${userId}`;
    const apiTokenKey = `cloudflare_api_token_${userId}`;
    if (accountId && apiToken) {
      localStorage.setItem(accountIdKey, accountId);
      localStorage.setItem(apiTokenKey, apiToken);
    } else {
      localStorage.removeItem(accountIdKey);
      localStorage.removeItem(apiTokenKey);
    }
    setImageCredentialDraft({ scope: userId, accountId, apiToken });
    setImageCredentialError('');
    return true;
  }

  function updateImageCredential(field, value) {
    setImageCredentialDraft((previous) => {
      const current = previous?.scope === imageCredentialScope
        ? previous
        : { ...readImageCredentials(imageCredentialScope) };
      return { ...current, [field]: value };
    });
  }

  async function persistCampaign(updatedCampaign) {
    const next = updateCampaigns((previous) => previous.some((campaign) => campaign.id === updatedCampaign.id)
      ? previous.map((campaign) => campaign.id === updatedCampaign.id ? updatedCampaign : campaign)
      : [updatedCampaign, ...previous]);
    const cacheResult = writeCampaignCache(next, session?.user?.id);
    if (cacheResult.error) {
      setStorageWarning(lang === 'en'
        ? 'Could not save this change on this device. Free up browser storage or sign in to sync your stories.'
        : 'Не удалось сохранить изменение на этом устройстве. Освободите место в браузере или войдите в аккаунт для синхронизации.');
      console.error('Unable to save local campaigns:', cacheResult.error);
    } else if (cacheResult.prunedImages > 0) {
      setStorageWarning(lang === 'en'
        ? `Browser storage was full. ${cacheResult.prunedImages} older image(s) were removed from the local backup; story text and progress were saved.`
        : `В хранилище браузера закончилось место. Из локальной копии удалено старых изображений: ${cacheResult.prunedImages}; текст истории и прогресс сохранены.`);
    } else {
      setStorageWarning('');
    }

    if (supabase && session?.user) {
      setSyncStatus('syncing');
      setSyncError('');
      try {
        const { error } = await supabase.from('campaigns').upsert({
          id: updatedCampaign.id,
          user_id: session.user.id,
          title: updatedCampaign.title,
          data: updatedCampaign,
          updated_at: new Date().toISOString(),
        });
        if (error) throw error;
        setSyncStatus('saved');
      } catch (error) {
        setSyncStatus('error');
        setSyncError(error instanceof Error ? error.message : t.syncUnexpectedError);
      }
    }
  }

  function latestCampaign(id) {
    return normalizeCampaign(campaignsRef.current.find((campaign) => campaign.id === id));
  }

  // Сохраняет изменение поверх свежего состояния; удалённую историю не воскрешает.
  async function patchCampaign(id, change) {
    const latest = latestCampaign(id);
    if (latest) await persistCampaign(change(latest));
  }

  function editChronicle(id, chronicle) {
    updateCampaigns((previous) => previous.map((campaign) => (
      campaign.id === id ? { ...campaign, chronicle } : campaign
    )));
    clearTimeout(chronicleSaveRef.current);
    chronicleSaveRef.current = setTimeout(() => patchCampaign(id, (latest) => latest), 700);
  }

  async function autoSummarize(campaign) {
    const storyMessages = campaign.messages
      .filter((message) => message.role === 'user' || message.role === 'ai');
    const turns = storyMessages.filter((message) => message.role === 'user').length;
    const lastAttempt = Math.min(nonnegativeIntegerOrDefault(campaign.chronicleLastAttemptTurn), turns);
    const summarized = Math.min(
      nonnegativeIntegerOrDefault(campaign.chronicleSummaryThroughMessageCount),
      storyMessages.length
    );
    const pending = storyMessages.slice(summarized);
    if (!pending.length || turns - lastAttempt < positiveIntegerOrDefault(campaign.chronicleInterval)) return;

    await patchCampaign(campaign.id, (latest) => ({ ...latest, chronicleLastAttemptTurn: turns }));
    try {
      const summary = await summarizeChronicle({
        apiKey,
        oldChronicle: campaign.chronicle,
        messagesToCompress: pending,
        lang,
      });
      if (summary === campaign.chronicle) return;
      await patchCampaign(campaign.id, (latest) => (
        // Ручную правку летописи не перезаписываем.
        latest.chronicle !== campaign.chronicle ? latest : {
          ...latest,
          chronicle: summary,
          chronicleSummaryThroughMessageCount: storyMessages.length,
          chronicleLastSummaryTurn: turns,
        }
      ));
    } catch (error) {
      console.warn('Automatic chronicle update failed:', error);
    }
  }

  async function refreshChronicle(campaign) {
    if (isSummarizing) return;
    setIsSummarizing(true);
    try {
      const storyMessages = campaign.messages
        .filter((message) => message.role === 'user' || message.role === 'ai');
      const summarizedCount = Math.min(
        nonnegativeIntegerOrDefault(campaign.chronicleSummaryThroughMessageCount),
        storyMessages.length
      );
      const pending = storyMessages.slice(summarizedCount);
      const summary = await summarizeChronicle({
        apiKey,
        oldChronicle: campaign.chronicle,
        messagesToCompress: pending.length ? pending : storyMessages.slice(-12),
        lang,
      });
      if (summary !== campaign.chronicle) {
        const turns = storyMessages.filter((message) => message.role === 'user').length;
        await patchCampaign(campaign.id, (latest) => ({
          ...latest,
          chronicle: summary,
          chronicleSummaryThroughMessageCount: storyMessages.length,
          chronicleLastSummaryTurn: turns,
          chronicleLastAttemptTurn: turns,
        }));
      }
    } catch (error) {
      alert('AI Error: ' + error.message);
    } finally {
      setIsSummarizing(false);
    }
  }

  async function deleteCampaign(id) {
    const title = campaignsRef.current.find((campaign) => campaign.id === id)?.title || '';
    const question = lang === 'en'
      ? `Delete the story "${title}"? This cannot be undone.`
      : `Удалить историю «${title}»? Это нельзя отменить.`;
    if (!window.confirm(question)) return;
    const next = updateCampaigns((previous) => previous.filter((campaign) => campaign.id !== id));
    const cacheResult = writeCampaignCache(next, session?.user?.id);
    if (cacheResult.error) {
      setStorageWarning(lang === 'en'
        ? 'The story was removed from the current view, but the local backup could not be updated.'
        : 'История убрана с экрана, но локальную копию не удалось обновить.');
      console.error('Unable to update local campaigns after delete:', cacheResult.error);
    } else if (cacheResult.prunedImages > 0) {
      setStorageWarning(lang === 'en'
        ? `Browser storage was full. ${cacheResult.prunedImages} older image(s) were removed from the local backup; story text and progress were saved.`
        : `В хранилище браузера закончилось место. Из локальной копии удалено старых изображений: ${cacheResult.prunedImages}; текст истории и прогресс сохранены.`);
    } else {
      setStorageWarning('');
    }
    if (supabase && session?.user) {
      const { error } = await supabase.from('campaigns').delete().eq('id', id);
      if (error) {
        setSyncStatus('error');
        setSyncError(error.message);
      }
    }
  }

  async function handleAuth(type) {
    if (!supabase) {
      setAuthError(t.supabaseConfigMissing);
      return;
    }
    setAuthLoading(true);
    setAuthError('');
    setAuthMessage('');
    try {
      const { data, error } = type === 'login'
        ? await supabase.auth.signInWithPassword({ email: authEmail, password: authPassword })
        : await supabase.auth.signUp({ email: authEmail, password: authPassword });

      if (error) {
        setAuthError(error.message);
      } else if (type === 'signup' && !data.session) {
        setAuthMessage(t.authCheckEmail);
      }
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : t.authUnexpectedError);
    } finally {
      setAuthLoading(false);
    }
  }

  function fallbackToSystemVoice(requestId, msgId, text, error, failedAudio = null) {
    if (requestId !== speechRequestRef.current) return;
    if (failedAudio && speechAudioRef.current !== failedAudio) return;

    speechAudioRef.current?.pause();
    speechAudioRef.current = null;
    setTtsLoadingId(null);
    const detail = error instanceof Error ? error.message : '';
    setTtsError(`${t.ttsFallbackNotice}${detail ? ` ${detail}` : ''}`);

    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      setTtsError(`${t.ttsFallbackNotice} ${t.ttsNoSystemVoice}${detail ? ` ${detail}` : ''}`);
      setSpeakingId(null);
      return;
    }

    const utter = new SpeechSynthesisUtterance(text);
    const voice = voices.find((v) => v.voiceURI === selectedVoiceURI) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(lang === 'en' ? 'en' : 'ru'));
    if (voice) utter.voice = voice;
    utter.lang = lang === 'en' ? 'en-US' : 'ru-RU';
    utter.rate = 1;
    utter.onend = () => {
      if (requestId === speechRequestRef.current) setSpeakingId(null);
    };
    utter.onerror = () => {
      if (requestId === speechRequestRef.current) setSpeakingId(null);
    };
    window.speechSynthesis.speak(utter);
  }

  async function toggleSpeak(msgId, text) {
    if (speakingId === msgId) {
      speechRequestRef.current += 1;
      speechAudioRef.current?.pause();
      speechAudioRef.current = null;
      window.speechSynthesis?.cancel();
      setTtsLoadingId(null);
      setSpeakingId(null);
      return;
    }

    const requestId = speechRequestRef.current + 1;
    speechRequestRef.current = requestId;
    speechAudioRef.current?.pause();
    speechAudioRef.current = null;
    window.speechSynthesis?.cancel();
    setTtsError('');
    setSpeakingId(msgId);
    setTtsLoadingId(msgId);

    const cacheKey = `${lang}:${selectedTtsVoice}:${text}`;
    let playbackAudio = null;
    try {
      let audioUrl = speechAudioCacheRef.current.get(cacheKey);
      if (!audioUrl) {
        audioUrl = await generateSpeechAudio({ apiKey, text, voice: selectedTtsVoice, lang });
        if (requestId !== speechRequestRef.current) return;
        speechAudioCacheRef.current.set(cacheKey, audioUrl);
        if (speechAudioCacheRef.current.size > 8) {
          const oldestKey = speechAudioCacheRef.current.keys().next().value;
          speechAudioCacheRef.current.delete(oldestKey);
        }
      }
      if (requestId !== speechRequestRef.current) return;

      playbackAudio = new Audio();
      playbackAudio.preload = 'auto';
      speechAudioRef.current = playbackAudio;
      playbackAudio.onended = () => {
        if (requestId === speechRequestRef.current) {
          speechAudioRef.current = null;
          setSpeakingId(null);
        }
      };
      playbackAudio.onerror = () => fallbackToSystemVoice(
        requestId,
        msgId,
        text,
        new Error(lang === 'en' ? 'Audio playback failed' : 'Не удалось воспроизвести аудио'),
        playbackAudio
      );
      await preloadNarrationAudio(playbackAudio, audioUrl, lang);
      if (requestId !== speechRequestRef.current) return;
      playbackAudio.currentTime = 0;
      setTtsLoadingId(null);
      await playbackAudio.play();
    } catch (error) {
      fallbackToSystemVoice(requestId, msgId, text, error, playbackAudio);
    }
  }

  async function handleCreateCustomStory(e) {
    e.preventDefault();
    const invList = newStory.inventoryText
      .split(',')
      .map((s, idx) => ({ id: 'item-' + idx, name: s.trim(), qty: 1, desc: t.startItemDesc }))
      .filter((i) => i.name);

    const newCamp = {
      id: crypto.randomUUID(),
      lang,
      title: newStory.title.trim(),
      genre: newStory.genre,
      genreDetails: newStory.genreDetails.trim(),
      artStyle: newStory.artStyle,
      worldLore: newStory.worldLore.trim(),
      character: {
        name: newStory.charName.trim(),
        age: Number(newStory.charAge) || 18,
        race: newStory.charRace.trim() || t.defaultRace,
        background: newStory.charBackground.trim(),
        traits: newStory.charTraits.trim(),
        rank: t.defaultRank,
      },
      vitals: {
        hp: 100,
        maxHp: 100,
        stamina: 100,
        maxStamina: 100,
        hunger: t.defaultHunger,
        gold: newStory.gold.trim() || '0',
      },
      stats: newStory.stats,
      inventory: invList,
      storyCards: [],
      chronicle: newStory.charName.trim() + ' ' + t.chronicleStart,
      chronicleInterval: DEFAULT_CHRONICLE_INTERVAL,
      memoryVersion: 2,
      chronicleSummaryThroughMessageCount: 0,
      chronicleLastSummaryTurn: 0,
      chronicleLastAttemptTurn: 0,
      messages: [
        {
          id: 'msg-0',
          role: 'ai',
          text: newStory.openingText.trim(),
          choices: t.defaultChoices,
          imageUrl: null,
          imagePrompt: newStory.openingText.trim().slice(0, 250),
        },
      ],
    };

    await persistCampaign(newCamp);
    setActiveCampaignId(newCamp.id);
    setScreen('play');
  }

  function exportStoryTemplate() {
    const template = {
      format: 'ai-storygame-template',
      version: 1,
      story: newStory,
    };
    const blob = new Blob([JSON.stringify(template, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeTitle = newStory.title.trim().replace(/[<>:"/\\|?*]/g, '-');
    link.href = url;
    link.download = `${safeTitle || 'story-template'}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function exportCampaign(campaign) {
    try {
      const bundle = {
        format: 'ai-storygame-campaign',
        version: 1,
        exportedAt: new Date().toISOString(),
        campaign,
      };
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const safeTitle = campaign.title.trim().replace(/[<>:"/\\|?*]/g, '-');
      link.href = url;
      link.download = `${safeTitle || 'story'}-campaign.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setCampaignTransferError('');
    } catch (error) {
      setCampaignTransferError(t.campaignExportError);
      console.error('Unable to export campaign:', error);
    }
  }

  async function importCampaign(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    if (file.size > 100 * 1024 * 1024) {
      setCampaignTransferError(t.campaignTooLarge);
      return;
    }

    try {
      const imported = JSON.parse(await file.text());
      const source = imported?.campaign;
      const validRoles = ['user', 'ai', 'ooc_user', 'ooc_ai'];
      const validCampaign = imported?.format === 'ai-storygame-campaign'
        && imported.version === 1
        && source
        && typeof source.title === 'string'
        && typeof source.worldLore === 'string'
        && source.character
        && typeof source.character === 'object'
        && typeof source.character.name === 'string'
        && Array.isArray(source.messages)
        && source.messages.length > 0
        && source.messages.length <= 20000
        && source.messages.every((message) => (
          message
          && typeof message === 'object'
          && validRoles.includes(message.role)
          && typeof message.text === 'string'
          && (message.choices === undefined || (
            Array.isArray(message.choices)
            && message.choices.every((choice) => typeof choice === 'string')
          ))
          && (message.imageUrl === undefined || message.imageUrl === null || typeof message.imageUrl === 'string')
        ))
        && Array.isArray(source.stats)
        && source.stats.length > 0
        && source.stats.length <= 30
        && source.stats.every((stat) => (
          stat
          && typeof stat.name === 'string'
          && Number.isFinite(Number(stat.value))
          && Number.isFinite(Number(stat.max))
          && Number(stat.value) >= 0
          && Number(stat.max) > 0
          && Number(stat.value) <= Number(stat.max)
        ))
        && Array.isArray(source.inventory)
        && source.inventory.length <= 1000
        && source.inventory.every((item) => item && typeof item.name === 'string')
        && Array.isArray(source.storyCards)
        && source.storyCards.length <= 1000
        && source.storyCards.every((card) => (
          card
          && typeof card.name === 'string'
          && typeof card.triggers === 'string'
          && typeof card.entry === 'string'
        ))
        && ART_STYLES.some((style) => style.id === source.artStyle)
        && (source.genre === undefined || STORY_GENRES.some((genre) => genre.id === source.genre))
        && (source.genreDetails === undefined || typeof source.genreDetails === 'string');

      if (!validCampaign) throw new Error('invalid-campaign-export');

      const restored = normalizeCampaign({
        ...source,
        id: crypto.randomUUID(),
      });
      await persistCampaign(restored);
      setActiveCampaignId(restored.id);
      setCampaignTransferError('');
      setScreen('play');
    } catch (error) {
      setCampaignTransferError(t.campaignImportError);
      console.error('Unable to import campaign:', error);
    }
  }

  async function importStoryTemplate(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    try {
      if (file.size > 1024 * 1024) throw new Error('template-too-large');
      const imported = JSON.parse(await file.text());
      const story = imported?.story;
      const textFields = [
        'title', 'worldLore', 'openingText', 'charName', 'charRace',
        'charBackground', 'charTraits', 'gold', 'inventoryText',
      ];
      const validStats = Array.isArray(story?.stats)
        && story.stats.length > 0
        && story.stats.length <= 30
        && story.stats.every((stat) => (
          stat
          && typeof stat.name === 'string'
          && Number.isFinite(stat.value)
          && Number.isFinite(stat.max)
          && stat.value >= 0
          && stat.max > 0
          && stat.value <= stat.max
        ));
      const validStory = imported?.format === 'ai-storygame-template'
        && imported.version === 1
        && story
        && textFields.every((field) => typeof story[field] === 'string')
        && Number.isFinite(Number(story.charAge))
        && ART_STYLES.some((style) => style.id === story.artStyle)
        && (story.genre === undefined || STORY_GENRES.some((genre) => genre.id === story.genre))
        && (story.genreDetails === undefined || typeof story.genreDetails === 'string')
        && validStats;

      if (!validStory) throw new Error('invalid-template');

      setNewStory({
        ...story,
        genre: story.genre || 'fantasy',
        genreDetails: story.genreDetails || '',
        charAge: Number(story.charAge),
        stats: story.stats.map((stat) => ({ ...stat })),
      });
      setTemplateError('');
      setScreen('creator');
    } catch {
      setTemplateError(file.size > 1024 * 1024 ? t.templateTooLarge : t.templateImportError);
    }
  }

  async function handlePlayerTurn(actionText) {
    if (!actionText.trim() || isGenerating || !activeCampaign) return;
    setCustomInput('');
    setIsGenerating(true);

    const normalizedAction = actionText.trim();
    const lastMessage = activeCampaign.messages[activeCampaign.messages.length - 1];
    const isRetryingSameAction = lastMessage?.role === 'user' && lastMessage.text === normalizedAction;
    let workingCamp = isRetryingSameAction
      ? activeCampaign
      : {
          ...activeCampaign,
          messages: [
            ...activeCampaign.messages,
            { id: 'user-' + Date.now(), role: 'user', text: normalizedAction },
          ],
        };
    updateCampaigns((prev) => prev.map((c) => (c.id === workingCamp.id ? workingCamp : c)));

    try {
      const aiData = await generateGameTurn({
        apiKey,
        campaign: workingCamp,
        playerAction: actionText.trim(),
        lang,
      });

      const aiMsgId = 'ai-' + Date.now();
      let generatedImageUrl = null;

      if (cloudflareAccountId && cloudflareApiToken && aiData.shouldGenerateImage && aiData.imagePrompt) {
        try {
          generatedImageUrl = await generateSceneImage({
            accountId: cloudflareAccountId,
            apiToken: cloudflareApiToken,
            scenePrompt: aiData.imagePrompt,
            artStyleId: workingCamp.artStyle,
            genreId: workingCamp.genre,
            genreDetails: workingCamp.genreDetails,
            lang,
          });
        } catch (imgErr) {
          console.warn('Auto image skipped:', imgErr.message);
        }
      }

      const aiMsg = {
        id: aiMsgId,
        role: 'ai',
        text: aiData.narration,
        choices: aiData.choices || [],
        imageUrl: generatedImageUrl,
        imagePrompt: aiData.imagePrompt || aiData.narration.slice(0, 200),
      };

      // Пока ИИ думал, игрок мог изменить или удалить историю.
      const latest = latestCampaign(workingCamp.id);
      if (!latest) return;
      const userMessage = workingCamp.messages[workingCamp.messages.length - 1];
      const baseMessages = latest.messages.some((message) => message.id === userMessage.id)
        ? latest.messages
        : [...latest.messages, userMessage];
      const finalCamp = {
        ...applyAiTurn(latest, aiData, { lootDesc: t.lootItemDesc }),
        messages: [...baseMessages, aiMsg],
      };

      await persistCampaign(finalCamp);
      // Летопись обновляется в фоне и не задерживает ответ игроку.
      void autoSummarize(finalCamp);

      if (autoSpeak) {
        toggleSpeak(aiMsgId, aiData.narration);
      }
    } catch (err) {
      await patchCampaign(workingCamp.id, (latest) => latest);
      setCustomInput(normalizedAction);
      alert('AI Error: ' + err.message);
    } finally {
      setIsGenerating(false);
    }
  }

  async function handleOutOfCharacterMessage(messageText) {
    const text = messageText.trim();
    if (!text || isGenerating || !activeCampaign) return;
    setCustomInput('');
    setIsGenerating(true);

    const lastMessage = activeCampaign.messages[activeCampaign.messages.length - 1];
    const isRetryingSameMessage = lastMessage?.role === 'ooc_user' && lastMessage.text === text;
    const workingCamp = isRetryingSameMessage
      ? activeCampaign
      : {
          ...activeCampaign,
          messages: [
            ...activeCampaign.messages,
            { id: 'ooc-user-' + Date.now(), role: 'ooc_user', text },
          ],
        };
    updateCampaigns((previous) => previous.map((campaign) => (
      campaign.id === workingCamp.id ? workingCamp : campaign
    )));

    try {
      const reply = await generateOutOfCharacterReply({
        apiKey,
        campaign: workingCamp,
        playerMessage: text,
        lang,
      });
      await patchCampaign(workingCamp.id, (latest) => ({
        ...latest,
        messages: [
          ...latest.messages,
          { id: 'ooc-ai-' + Date.now(), role: 'ooc_ai', text: reply },
        ],
      }));
    } catch (error) {
      await patchCampaign(workingCamp.id, (latest) => latest);
      setCustomInput(text);
      alert('AI Error: ' + error.message);
    } finally {
      setIsGenerating(false);
    }
  }

  async function handleManualImage(msg) {
    if (generatingImgId || !activeCampaign) return;
    if (!cloudflareAccountId || !cloudflareApiToken) {
      alert(t.imageCredentialsRequired);
      return;
    }
    setGeneratingImgId(msg.id);
    try {
      const url = await generateSceneImage({
        accountId: cloudflareAccountId,
        apiToken: cloudflareApiToken,
        scenePrompt: msg.imagePrompt || msg.text.slice(0, 250),
        artStyleId: activeCampaign.artStyle,
        genreId: activeCampaign.genre,
        genreDetails: activeCampaign.genreDetails,
        lang,
      });
      await patchCampaign(activeCampaign.id, (latest) => ({
        ...latest,
        messages: latest.messages.map((m) => (m.id === msg.id ? { ...m, imageUrl: url } : m)),
      }));
    } catch (err) {
      alert('Image Error: ' + err.message);
    } finally {
      setGeneratingImgId(null);
    }
  }

  const renderLangSwitch = () => (
    <button
      type="button"
      onClick={() => switchLanguage(lang === 'ru' ? 'en' : 'ru')}
      className={'text-xs font-bold px-2.5 py-1.5 rounded-lg border cursor-pointer ' + theme.card}
      title="Switch language / Сменить язык"
    >
      {lang === 'ru' ? 'EN' : 'RU'}
    </button>
  );

  if (!session && !offlineMode) {
    return (
      <div className={'min-h-screen flex items-center justify-center p-4 ' + theme.bg + ' ' + theme.text + ' ' + theme.hudClass}>
        <div className={'w-full max-w-md rounded-2xl border p-6 shadow-2xl space-y-5 ' + theme.panel}>
          <div className="flex justify-end">
            {renderLangSwitch()}
          </div>
          <div className="text-center space-y-1">
            <div className="inline-flex p-3 rounded-xl bg-indigo-500/10 text-indigo-400 mb-2">
              <Sparkles className="w-7 h-7" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight">AI StoryGame</h1>
            <p className={'text-sm ' + theme.muted}>{t.authDesc}</p>
          </div>

          <div className="space-y-3">
            <input
              type="email"
              placeholder={t.emailPlaceholder}
              value={authEmail}
              onChange={(e) => setAuthEmail(e.target.value)}
              disabled={!supabase || authLoading}
              className={'w-full px-3.5 py-2.5 rounded-xl border focus:outline-none ' + theme.card}
            />
            <input
              type="password"
              placeholder={t.passPlaceholder}
              value={authPassword}
              onChange={(e) => setAuthPassword(e.target.value)}
              disabled={!supabase || authLoading}
              className={'w-full px-3.5 py-2.5 rounded-xl border focus:outline-none ' + theme.card}
            />
            {authError && <p className="text-xs text-rose-400">{authError}</p>}
            {authMessage && <p className="text-xs text-emerald-400">{authMessage}</p>}

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                disabled={!supabase || authLoading}
                onClick={() => handleAuth('login')}
                className={'py-2.5 rounded-xl font-medium transition cursor-pointer ' + theme.accent}
              >
                {t.loginBtn}
              </button>
              <button
                disabled={!supabase || authLoading}
                onClick={() => handleAuth('signup')}
                className={'py-2.5 rounded-xl border hover:opacity-90 transition cursor-pointer ' + theme.card}
              >
                {t.signupBtn}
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
              {t.offlineBtn}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!apiKey) {
    return (
      <div className={'min-h-screen flex items-center justify-center p-4 ' + theme.bg + ' ' + theme.text + ' ' + theme.hudClass}>
        <div className={'w-full max-w-lg rounded-2xl border p-6 shadow-2xl space-y-5 ' + theme.panel}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Brain className="w-6 h-6 text-indigo-400" />
              <h1 className="text-xl font-bold">{t.apiTitle}</h1>
            </div>
            <div className="flex items-center gap-2">
              {renderLangSwitch()}
              <select
                value={themeId}
                onChange={(e) => {
                  setThemeId(e.target.value);
                  saveSettings(apiKey, e.target.value);
                }}
                className={'text-xs px-2.5 py-1.5 rounded-lg border ' + theme.card}
              >
                {Object.values(UI_THEMES).map((th) => (
                  <option key={th.id} value={th.id}>{th.name}</option>
                ))}
              </select>
            </div>
          </div>

          <p className={'text-sm leading-relaxed ' + theme.muted}>{t.apiDesc}</p>
          <p className={'text-xs leading-relaxed ' + theme.muted}>{t.imageSetupNote}</p>

          <input
            type="password"
            placeholder="AIzaSy..."
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            className={'w-full px-4 py-3 rounded-xl border focus:outline-none ' + theme.card}
          />
          <a
            href="https://aistudio.google.com/app/apikey"
            target="_blank"
            rel="noreferrer"
            className="inline-block text-xs text-indigo-300 hover:underline"
          >
            {t.geminiKeyLink}
          </a>

          <div className="space-y-2 border-t border-white/10 pt-4">
            <p className={'text-sm font-semibold ' + theme.text}>{t.imageCredentialsTitle}</p>
            <details open className={'rounded-xl border p-3 ' + theme.card}>
              <summary className="cursor-pointer text-xs font-semibold">{t.imageSetupGuideTitle}</summary>
              <ol className={'mt-2 list-decimal space-y-1.5 pl-4 text-xs leading-relaxed ' + theme.muted}>
                <li>{t.imageSetupStepAccountId}</li>
                <li>{t.imageSetupStepName}</li>
                <li>{t.imageSetupStepPermission}</li>
                <li>{t.imageSetupStepAccount}</li>
                <li>{t.imageSetupStepExpiration}</li>
                <li>{t.imageSetupStepCopy}</li>
              </ol>
            </details>
            <label className={'block text-xs ' + theme.muted} htmlFor="cloudflare-account-id">{t.cloudflareAccountIdLabel}</label>
            <input
              id="cloudflare-account-id"
              type="text"
              autoComplete="off"
              placeholder={t.cloudflareAccountIdPlaceholder}
              value={cloudflareAccountId}
              onChange={(e) => updateImageCredential('accountId', e.target.value)}
              className={'w-full px-4 py-3 rounded-xl border focus:outline-none ' + theme.card}
            />
            <a
              href="https://dash.cloudflare.com/?to=/:account/home"
              target="_blank"
              rel="noreferrer"
              className="inline-block text-xs text-indigo-300 hover:underline"
            >
              {t.cloudflareAccountIdLink}
            </a>
            <label className={'block text-xs ' + theme.muted} htmlFor="cloudflare-api-token">{t.cloudflareApiTokenLabel}</label>
            <input
              id="cloudflare-api-token"
              type="password"
              autoComplete="new-password"
              placeholder={t.cloudflareApiTokenPlaceholder}
              value={cloudflareApiToken}
              onChange={(e) => updateImageCredential('apiToken', e.target.value)}
              className={'w-full px-4 py-3 rounded-xl border focus:outline-none ' + theme.card}
            />
            <a
              href="https://dash.cloudflare.com/profile/api-tokens"
              target="_blank"
              rel="noreferrer"
              className="inline-block text-xs text-indigo-300 hover:underline"
            >
              {t.cloudflareTokenLink}
            </a>
            <p className={'text-xs leading-relaxed ' + theme.muted}>{t.imageCredentialsPrivacy}</p>
            {imageCredentialError && <p className="text-xs text-rose-300">{imageCredentialError}</p>}
          </div>

          <button
            onClick={() => {
              if (!keyInput.trim()) return;
              if (!saveImageCredentials()) return;
              setApiKey(keyInput.trim());
              saveSettings(keyInput.trim(), themeId);
            }}
            className={'w-full py-3 rounded-xl font-semibold transition cursor-pointer ' + theme.accent}
          >
            {t.saveKeyBtn}
          </button>
        </div>
      </div>
    );
  }

  const renderHeader = () => (
    <>
    <header className={'app-header sticky top-0 z-30 border-b backdrop-blur-md px-4 py-2.5 flex items-center justify-between ' + theme.panel}>
      <div className="flex items-center gap-3">
        <button
          onClick={() => setScreen('hub')}
          className="flex items-center gap-2 font-bold text-base sm:text-lg tracking-tight cursor-pointer"
        >
          <Sparkles className="w-5 h-5 text-indigo-400" />
          <span>AI StoryGame</span>
        </button>
        {session && (
          <span
            title={syncError || undefined}
            className={(syncStatus === 'error'
              ? 'inline-flex text-rose-300 border-rose-500/30 bg-rose-500/10'
              : 'hidden sm:inline-flex ' + theme.badge) + ' items-center gap-1 text-xs px-2 py-0.5 rounded-full border'}
          >
            <Cloud className="w-3 h-3" />
            {syncStatus === 'syncing' ? t.syncing : syncStatus === 'error' ? t.syncErrorLabel : t.cloud}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2">
        {renderLangSwitch()}

        <select
          value={themeId}
          onChange={(e) => {
            setThemeId(e.target.value);
            saveSettings(apiKey, e.target.value);
          }}
          title={t.themeTitle}
          className={'text-xs px-2 py-1.5 rounded-lg border cursor-pointer ' + theme.card}
        >
          {Object.values(UI_THEMES).map((th) => (
            <option key={th.id} value={th.id}>{th.name}</option>
          ))}
        </select>

        <button
          onClick={() => {
            setKeyInput(apiKey);
            setApiKey('');
          }}
          title={t.keyTitle}
          className={'p-2 rounded-lg border hover:opacity-80 cursor-pointer ' + theme.card}
        >
          <Settings className="w-4 h-4" />
        </button>

        {session && (
          <button
            onClick={() => supabase.auth.signOut()}
            title={t.logoutTitle}
            className={'p-2 rounded-lg border hover:opacity-80 cursor-pointer ' + theme.card}
          >
            <LogOut className="w-4 h-4" />
          </button>
        )}

        {screen === 'play' && (
          <button
            onClick={toggleSidebarPosition}
            title={sidebarPosition === 'left' ? t.moveSidebarRight : t.moveSidebarLeft}
            aria-label={sidebarPosition === 'left' ? t.moveSidebarRight : t.moveSidebarLeft}
            className={'hidden lg:inline-flex p-2 rounded-lg border hover:opacity-80 cursor-pointer ' + theme.card}
          >
            <ArrowLeftRight className="w-4 h-4" />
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
    {storageWarning && (
      <div role="alert" className="mx-4 mt-3 flex items-start justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
        <span>{storageWarning}</span>
        <button
          type="button"
          onClick={() => setStorageWarning('')}
          aria-label={lang === 'en' ? 'Dismiss storage warning' : 'Закрыть предупреждение хранилища'}
          title={lang === 'en' ? 'Dismiss' : 'Закрыть'}
          className="shrink-0 rounded p-0.5 text-amber-200/80 hover:bg-amber-200/10 hover:text-amber-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    )}
    </>
  );

  if (screen === 'hub') {
    return (
      <div className={'min-h-screen ' + theme.bg + ' ' + theme.text + ' ' + theme.hudClass}>
        {renderHeader()}
        {session && syncError && (
          <div role="alert" className="mx-4 mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {t.syncErrorDetail}: {syncError}
          </div>
        )}
        <main className="max-w-4xl mx-auto p-4 sm:p-6 space-y-6">
          <input
            ref={templateFileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={importStoryTemplate}
          />
          <input
            ref={campaignFileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={importCampaign}
          />
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-2xl font-bold">{t.hubTitle}</h2>
              <p className={'text-sm ' + theme.muted}>{t.hubDesc}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => campaignFileInputRef.current?.click()}
                className={'inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl font-medium cursor-pointer border ' + theme.card}
              >
                <Upload className="w-4 h-4" />
                {t.importCampaignBtn}
              </button>
              <button
                onClick={() => templateFileInputRef.current?.click()}
                className={'inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl font-medium cursor-pointer border ' + theme.card}
              >
                <Upload className="w-4 h-4" />
                {t.importTemplateBtn}
              </button>
              <button
                onClick={() => {
                  setTemplateError('');
                  setScreen('creator');
                }}
                className={'inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl font-medium cursor-pointer ' + theme.accent}
              >
                <Plus className="w-4 h-4" />
                {t.newStoryBtn}
              </button>
            </div>
          </div>
          {templateError && <p className="text-sm text-rose-400">{templateError}</p>}
          {campaignTransferError && <p role="alert" className="text-sm text-rose-400">{campaignTransferError}</p>}

          {campaigns.length === 0 ? (
            <div className={'rounded-2xl border border-dashed p-12 text-center space-y-3 ' + theme.card}>
              <p className={'text-sm ' + theme.muted}>{t.emptyHub}</p>
              <button
                onClick={() => setScreen('creator')}
                className={'inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium cursor-pointer ' + theme.accent}
              >
                <Plus className="w-4 h-4" />
                {t.firstStoryBtn}
              </button>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 gap-4">
              {campaigns.map((camp) => (
                <div
                  key={camp.id}
                  className={'story-list-card rounded-2xl border p-5 flex flex-col justify-between gap-4 ' + theme.card}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-lg">{camp.title}</span>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => exportCampaign(camp)}
                          className={'p-1 cursor-pointer ' + theme.muted}
                          title={t.exportCampaignBtn}
                          aria-label={t.exportCampaignBtn}
                        >
                          <Download className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => deleteCampaign(camp.id)}
                          className="text-rose-400 hover:text-rose-300 p-1 cursor-pointer"
                          title={t.deleteTitle}
                          aria-label={t.deleteTitle}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                    <p className={'text-xs mt-1 ' + theme.muted}>
                      {t.heroLabel}: {camp.character.name} ({camp.character.rank}) | {t.turnsLabel}: {camp.messages.length}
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
                    {t.continueBtn}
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
      <div className={'min-h-screen ' + theme.bg + ' ' + theme.text + ' ' + theme.hudClass}>
        {renderHeader()}
        {session && syncError && (
          <div role="alert" className="mx-auto mt-3 w-full max-w-3xl rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {t.syncErrorDetail}: {syncError}
          </div>
        )}
        <form onSubmit={handleCreateCustomStory} className="max-w-3xl mx-auto p-4 sm:p-6 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-2xl font-bold">{t.creatorTitle}</h2>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={exportStoryTemplate}
                className={'inline-flex items-center gap-2 text-sm px-3 py-1.5 rounded-lg border cursor-pointer ' + theme.card}
              >
                <Download className="w-4 h-4" />
                {t.exportTemplateBtn}
              </button>
              <button
                type="button"
                onClick={() => setScreen('hub')}
                className={'text-sm px-3 py-1.5 rounded-lg border cursor-pointer ' + theme.card}
              >
                {t.backBtn}
              </button>
            </div>
          </div>

          <div className={'creator-panel rounded-2xl border p-5 space-y-4 ' + theme.panel}>
            <h3 className="font-semibold text-base">{t.sec1Title}</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className={'block text-xs mb-1 ' + theme.muted}>{t.storyNameLabel}</label>
                <input
                  required
                  placeholder={t.storyNamePh}
                  value={newStory.title}
                  onChange={(e) => setNewStory({ ...newStory, title: e.target.value })}
                  className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
                />
              </div>
              <div>
                <label className={'block text-xs mb-1 ' + theme.muted}>{lang === 'en' ? 'Story genre / era' : 'Жанр / эпоха истории'}</label>
                <select
                  value={newStory.genre}
                  onChange={(e) => {
                    const genre = STORY_GENRES.find((item) => item.id === e.target.value) || STORY_GENRES[0];
                    setNewStory({
                      ...newStory,
                      genre: genre.id,
                      artStyle: genre.artStyle,
                      stats: makeDefaultStats(lang, genre.id),
                    });
                  }}
                  className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
                >
                  {STORY_GENRES.map((genre) => (
                    <option key={genre.id} value={genre.id}>{genre.label[lang] || genre.label.ru}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={'block text-xs mb-1 ' + theme.muted}>{t.artStyleLabel}</label>
                <select
                  value={newStory.artStyle}
                  onChange={(e) => setNewStory({ ...newStory, artStyle: e.target.value })}
                  className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
                >
                  {ART_STYLES.map((st) => (
                    <option key={st.id} value={st.id}>{st.label[lang] || st.label.ru}</option>
                  ))}
                </select>
              </div>
            </div>

            {newStory.genre === 'custom' && (
              <div>
                <label className={'block text-xs mb-1 ' + theme.muted}>{lang === 'en' ? 'Describe the genre and era' : 'Опиши жанр и эпоху'}</label>
                <input
                  required
                  value={newStory.genreDetails}
                  onChange={(e) => setNewStory({ ...newStory, genreDetails: e.target.value })}
                  placeholder={lang === 'en' ? 'For example: a contemporary detective thriller' : 'Например: современный детективный триллер'}
                  className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
                />
              </div>
            )}

            <div>
              <label className={'block text-xs mb-1 ' + theme.muted}>{t.loreLabel}</label>
              <textarea
                required
                rows={4}
                placeholder={t.lorePh}
                value={newStory.worldLore}
                onChange={(e) => setNewStory({ ...newStory, worldLore: e.target.value })}
                className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
              />
            </div>

            <div>
              <label className={'block text-xs mb-1 ' + theme.muted}>{t.openingLabel}</label>
              <textarea
                required
                rows={4}
                placeholder={t.openingPh}
                value={newStory.openingText}
                onChange={(e) => setNewStory({ ...newStory, openingText: e.target.value })}
                className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
              />
            </div>
          </div>

          <div className={'creator-panel rounded-2xl border p-5 space-y-4 ' + theme.panel}>
            <h3 className="font-semibold text-base">{t.sec2Title}</h3>
            <div className="grid sm:grid-cols-4 gap-3">
              <input
                required
                placeholder={t.charNamePh}
                value={newStory.charName}
                onChange={(e) => setNewStory({ ...newStory, charName: e.target.value })}
                className={'px-3 py-2 rounded-xl border ' + theme.card}
              />
              <input
                type="number"
                placeholder={t.charAgePh}
                value={newStory.charAge}
                onChange={(e) => setNewStory({ ...newStory, charAge: e.target.value })}
                className={'px-3 py-2 rounded-xl border ' + theme.card}
              />
              <input
                placeholder={t.charRacePh}
                value={newStory.charRace}
                onChange={(e) => setNewStory({ ...newStory, charRace: e.target.value })}
                className={'px-3 py-2 rounded-xl border ' + theme.card}
              />
              <input
                placeholder={t.goldPh}
                value={newStory.gold}
                onChange={(e) => setNewStory({ ...newStory, gold: e.target.value })}
                className={'px-3 py-2 rounded-xl border ' + theme.card}
              />
            </div>

            <textarea
              rows={2}
              placeholder={t.bgPh}
              value={newStory.charBackground}
              onChange={(e) => setNewStory({ ...newStory, charBackground: e.target.value })}
              className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
            />

            <input
              placeholder={t.traitsPh}
              value={newStory.charTraits}
              onChange={(e) => setNewStory({ ...newStory, charTraits: e.target.value })}
              className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
            />

            <input
              placeholder={t.invPh}
              value={newStory.inventoryText}
              onChange={(e) => setNewStory({ ...newStory, inventoryText: e.target.value })}
              className={'w-full px-3 py-2 rounded-xl border ' + theme.card}
            />

            <div>
              <label className={'block text-xs mb-2 ' + theme.muted}>{t.statsLabel}</label>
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
            {t.startGameBtn}
          </button>
        </form>
      </div>
    );
  }

  if (!activeCampaign) {
    return (
      <div className={'min-h-screen ' + theme.bg + ' ' + theme.text + ' ' + theme.hudClass}>
        {renderHeader()}
        <main className="max-w-3xl mx-auto p-6">
          <div role="alert" className={'rounded-xl border p-5 space-y-3 ' + theme.card}>
            <p>{lang === 'en'
              ? 'This story could not be loaded. Your saved data has not been deleted.'
              : 'Не удалось открыть эту историю. Сохранённые данные не удалены.'}</p>
            <button
              onClick={() => setScreen('hub')}
              className={'px-4 py-2 rounded-lg cursor-pointer ' + theme.accent}
            >
              {t.backBtn}
            </button>
          </div>
        </main>
      </div>
    );
  }

  const lastAiMsg = [...activeCampaign.messages].reverse().find((m) => m.role === 'ai');

  const renderSidePanel = () => (
    <div className="flex flex-col h-full">
      <div className="grid grid-cols-4 border-b border-white/10 text-xs font-medium">
        {[
          { id: 'stats', label: t.tabStats, icon: Shield },
          { id: 'inv', label: t.tabInv, icon: Backpack },
          { id: 'lore', label: t.tabLore, icon: BookOpen },
          { id: 'memory', label: t.tabMemory, icon: Brain },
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
            <div className={'hero-status-panel rounded-xl border p-3 space-y-2 ' + theme.card}>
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
                    <span>{t.hpLabel}</span>
                    <span>{activeCampaign.vitals.hp}/{activeCampaign.vitals.maxHp}</span>
                  </div>
                  <div className="hud-resource-track w-full h-2 bg-black/40 rounded-full overflow-hidden">
                    <div
                      className="hud-resource-fill hud-resource-fill--health h-full bg-rose-500 transition-all"
                      style={{ width: (activeCampaign.vitals.hp / activeCampaign.vitals.maxHp) * 100 + '%' }}
                    />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between text-xs mb-0.5">
                    <span>{t.staminaLabel}</span>
                    <span>{activeCampaign.vitals.stamina}/{activeCampaign.vitals.maxStamina}</span>
                  </div>
                  <div className="hud-resource-track w-full h-2 bg-black/40 rounded-full overflow-hidden">
                    <div
                      className="hud-resource-fill hud-resource-fill--stamina h-full bg-emerald-500 transition-all"
                      style={{ width: (activeCampaign.vitals.stamina / activeCampaign.vitals.maxStamina) * 100 + '%' }}
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-2 text-xs">
                <div className="p-2 rounded-lg bg-black/20">
                  <span className={theme.muted}>{t.walletLabel}</span>
                  <div className="font-semibold mt-0.5">{activeCampaign.vitals.gold}</div>
                </div>
                <div className="p-2 rounded-lg bg-black/20">
                  <span className={theme.muted}>{t.statusLabel}</span>
                  <div className="font-semibold mt-0.5">{activeCampaign.vitals.hunger}</div>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider opacity-70">{t.charsHeader}</div>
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
              <div className="font-semibold">{t.ttsHeader}</div>
              <label className="flex items-center justify-between cursor-pointer">
                <span>{t.autoTts}</span>
                <input
                  type="checkbox"
                  checked={autoSpeak}
                  onChange={(e) => setAutoSpeak(e.target.checked)}
                />
              </label>
              <select
                value={selectedTtsVoice}
                onChange={(e) => {
                  setSelectedTtsVoice(e.target.value);
                  localStorage.setItem('gemini_tts_voice', e.target.value);
                }}
                className={'w-full px-2 py-1.5 rounded-lg border ' + theme.card}
              >
                {GEMINI_TTS_VOICES.map((voice) => (
                  <option key={voice.id} value={voice.id}>{voice.id} — {voice.tone[lang] || voice.tone.ru}</option>
                ))}
              </select>
              <p className={'leading-relaxed ' + theme.muted}>{t.ttsFreeNote}</p>
            </div>
          </>
        )}

        {sideTab === 'inv' && (
          <div className="space-y-3">
            <div className={'text-xs ' + theme.muted}>{t.invHint}</div>
            <div className="space-y-2">
              {activeCampaign.inventory.map((item) => (
                <div key={item.id} className={'p-2.5 rounded-xl border flex justify-between items-start gap-2 ' + theme.card}>
                  <div>
                    <div className="font-medium text-xs">
                      {item.name} <span className="text-indigo-400 font-bold">x{item.qty}</span>
                    </div>
                    {item.desc && <div className={'text-[11px] mt-0.5 ' + theme.muted}>{item.desc}</div>}
                  </div>
                  <button
                    onClick={() => {
                      const updated = {
                        ...activeCampaign,
                        inventory: activeCampaign.inventory.filter((i) => i.id !== item.id),
                      };
                      persistCampaign(updated);
                    }}
                    className="text-rose-400 hover:text-rose-300 p-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <div className={'p-3 rounded-xl border space-y-2 ' + theme.card}>
              <div className="text-xs font-semibold">{t.addItemHeader}</div>
              <input
                placeholder={t.itemNamePh}
                value={newItem.name}
                onChange={(e) => setNewItem({ ...newItem, name: e.target.value })}
                className={'w-full px-2.5 py-1.5 text-xs rounded-lg border ' + theme.card}
              />
              <button
                onClick={() => {
                  if (!newItem.name.trim()) return;
                  const updated = {
                    ...activeCampaign,
                    inventory: [
                      ...activeCampaign.inventory,
                      { id: 'item-' + Date.now(), name: newItem.name.trim(), qty: 1, desc: t.addedItemDesc },
                    ],
                  };
                  persistCampaign(updated);
                  setNewItem({ name: '', qty: 1, desc: '' });
                }}
                className={'w-full py-1.5 rounded-lg text-xs cursor-pointer ' + theme.accent}
              >
                {t.addToBagBtn}
              </button>
            </div>
          </div>
        )}

        {sideTab === 'lore' && (
          <div className="space-y-3">
            <div className={'text-xs ' + theme.muted}>{t.loreHint}</div>
            {(activeCampaign.storyCards || []).map((card) => (
              <div key={card.id} className={'p-3 rounded-xl border space-y-1 ' + theme.card}>
                <div className="flex justify-between items-center">
                  <span className="font-semibold text-xs">{card.name}</span>
                  <button
                    onClick={() => {
                      const updated = {
                        ...activeCampaign,
                        storyCards: activeCampaign.storyCards.filter((c) => c.id !== card.id),
                      };
                      persistCampaign(updated);
                    }}
                    className="text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="text-[11px] text-indigo-400">{t.triggersLabel} {card.triggers}</div>
                <p className={'text-xs ' + theme.muted}>{card.entry}</p>
              </div>
            ))}

            <div className={'p-3 rounded-xl border space-y-2 ' + theme.card}>
              <div className="text-xs font-semibold">{t.newCardHeader}</div>
              <input
                placeholder={t.cardNamePh}
                value={newCard.name}
                onChange={(e) => setNewCard({ ...newCard, name: e.target.value })}
                className={'w-full px-2.5 py-1.5 text-xs rounded-lg border ' + theme.card}
              />
              <input
                placeholder={t.cardTriggersPh}
                value={newCard.triggers}
                onChange={(e) => setNewCard({ ...newCard, triggers: e.target.value })}
                className={'w-full px-2.5 py-1.5 text-xs rounded-lg border ' + theme.card}
              />
              <textarea
                rows={2}
                placeholder={t.cardEntryPh}
                value={newCard.entry}
                onChange={(e) => setNewCard({ ...newCard, entry: e.target.value })}
                className={'w-full px-2.5 py-1.5 text-xs rounded-lg border ' + theme.card}
              />
              <button
                onClick={() => {
                  if (!newCard.name.trim() || !newCard.entry.trim()) return;
                  const updated = {
                    ...activeCampaign,
                    storyCards: [
                      ...(activeCampaign.storyCards || []),
                      { id: 'sc-' + Date.now(), ...newCard },
                    ],
                  };
                  persistCampaign(updated);
                  setNewCard({ name: '', triggers: '', entry: '' });
                }}
                className={'w-full py-1.5 rounded-lg text-xs cursor-pointer ' + theme.accent}
              >
                {t.saveCardBtn}
              </button>
            </div>
          </div>
        )}

        {sideTab === 'memory' && (
          <div className="space-y-3">
            <div className={'text-xs ' + theme.muted}>{t.memoryHint}</div>
            <label className={'flex flex-wrap items-center gap-2 text-xs ' + theme.muted}>
              <span>{t.chronicleIntervalPrefix}</span>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={chronicleIntervalValue}
                aria-label={`${t.chronicleIntervalPrefix} ${t.chronicleIntervalSuffix}`}
                onChange={(e) => setChronicleIntervalDraft({
                  campaignId: activeCampaign.id,
                  value: e.target.value.replace(/\D/g, ''),
                })}
                onBlur={() => {
                  const interval = positiveIntegerOrDefault(chronicleIntervalValue);
                  setChronicleIntervalDraft({ campaignId: activeCampaign.id, value: String(interval) });
                  if (interval !== activeCampaign.chronicleInterval) {
                    persistCampaign({ ...activeCampaign, chronicleInterval: interval });
                  }
                }}
                className={'w-20 px-2.5 py-1.5 text-xs rounded-lg border ' + theme.card}
              />
              <span>{t.chronicleIntervalSuffix}</span>
            </label>
            <div className={'text-[11px] ' + theme.muted}>{t.chronicleIntervalHint}</div>
            <textarea
              rows={10}
              value={activeCampaign.chronicle || ''}
              onChange={(e) => editChronicle(activeCampaign.id, e.target.value)}
              className={'w-full p-2.5 text-xs rounded-xl border leading-relaxed ' + theme.card}
            />
            <button
              onClick={() => refreshChronicle(activeCampaign)}
              disabled={isSummarizing}
              className={'w-full py-2 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer ' + theme.accent}
            >
              <RefreshCw className={'w-3.5 h-3.5' + (isSummarizing ? ' animate-spin' : '')} />
              {t.updateChronicleBtn}
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className={'mobile-game-screen h-screen flex flex-col ' + theme.bg + ' ' + theme.text + ' ' + theme.hudClass}>
      {renderHeader()}
      {session && syncError && (
        <div role="alert" className="mx-4 mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {t.syncErrorDetail}: {syncError}
        </div>
      )}
      {ttsError && (
        <div role="alert" className="mx-4 mt-2 flex items-start justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <span>{ttsError}</span>
          <button type="button" onClick={() => setTtsError('')} aria-label="Dismiss voice error" className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="flex-1 flex overflow-hidden relative">
        <div className="flex-1 flex flex-col min-w-0">
          <div className="hud-story-log flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
            <div className="max-w-3xl mx-auto space-y-5">
              {activeCampaign.messages.map((msg) => {
                const isPlayerMessage = msg.role === 'user' || msg.role === 'ooc_user';
                const isOocMessage = msg.role === 'ooc_user' || msg.role === 'ooc_ai';
                return (
                <div
                  key={msg.id}
                  className={'story-message rounded-2xl p-4 sm:p-5 border ' + (
                    isPlayerMessage
                      ? 'story-message--player ' + theme.accentBorder + ' ml-auto w-fit max-w-[94%] sm:max-w-[84%]'
                      : 'story-message--narrator ' + theme.card + ' mr-auto w-full max-w-[98%]'
                  ) + (isOocMessage ? ' story-message--ooc' : '')}
                >
                  <div className="story-message__header">
                    <span className={'story-message__avatar ' + (
                      isPlayerMessage
                        ? 'story-message__avatar--player'
                        : 'story-message__avatar--gm'
                    )}>
                      {isPlayerMessage
                        ? <Shield className="w-4 h-4" />
                        : <Sparkles className="w-4 h-4" />}
                    </span>
                    <span className="story-message__name">
                      {msg.role === 'user' ? t.playerTurnLabel
                        : msg.role === 'ooc_user' ? t.messageToGmLabel
                          : msg.role === 'ooc_ai' ? t.oocReplyLabel
                            : t.gameMasterLabel}
                    </span>
                  </div>

                  {msg.imageUrl && (
                    <img
                      src={msg.imageUrl}
                      alt="Scene"
                      className="story-message__art w-full object-contain rounded-xl mb-3 border border-white/10"
                    />
                  )}

                  <div className="story-message__text whitespace-pre-line text-sm sm:text-base leading-relaxed">
                    {msg.role === 'ai' ? renderNarration(msg.text) : msg.text}
                  </div>

                  {msg.role === 'ai' && (
                    <div className="story-message__toolbar">
                      <button
                        onClick={() => toggleSpeak(msg.id, msg.text)}
                        aria-pressed={speakingId === msg.id}
                        aria-busy={ttsLoadingId === msg.id}
                        className={'story-message__tool inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg border cursor-pointer ' + theme.card}
                      >
                        {ttsLoadingId === msg.id
                          ? <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          : speakingId === msg.id
                            ? <VolumeX className="w-3.5 h-3.5 text-rose-400" />
                            : <Volume2 className="w-3.5 h-3.5" />}
                        {ttsLoadingId === msg.id
                          ? t.ttsGenerating
                          : speakingId === msg.id ? t.stopBtn : t.speakBtn}
                      </button>

                      <button
                        disabled={generatingImgId === msg.id}
                        title={!cloudflareAccountId || !cloudflareApiToken ? t.imageCredentialsRequired : undefined}
                        onClick={() => handleManualImage(msg)}
                        className={'story-message__tool inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg border cursor-pointer ' + theme.card}
                      >
                        <ImageIcon className="w-3.5 h-3.5" />
                        {generatingImgId === msg.id ? t.drawingBtn : msg.imageUrl ? t.redrawBtn : t.drawBtn}
                      </button>
                    </div>
                  )}
                </div>
                );
              })}

              {isGenerating && (
                <div className={'story-thinking rounded-2xl p-4 border text-sm ' + theme.card + ' ' + theme.muted}>
                  <span className="story-thinking__icon"><Sparkles className="w-4 h-4" /></span>
                  <span>{isOocMode ? t.oocThinkingText : t.thinkingText}</span>
                  <span className="story-thinking__dots" aria-hidden="true"><i /><i /><i /></span>
                </div>
              )}
              <div ref={chatEndRef} />
            </div>
          </div>

          <div className={'hud-composer border-t p-3 sm:p-4 ' + theme.panel}>
            <div className="max-w-3xl mx-auto space-y-2.5">
              {!isGenerating && !isOocMode && lastAiMsg?.choices?.length > 0 && (
                <div className="hud-choices">
                  <div className="hud-choices__title">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{t.suggestedActionsLabel}</span>
                  </div>
                  <div className="grid gap-2">
                    {lastAiMsg.choices.map((choice, idx) => (
                      <button
                        key={idx}
                        onClick={() => handlePlayerTurn(choice)}
                        className={'hud-choice-button text-left text-xs sm:text-sm px-3.5 py-2 rounded-xl border cursor-pointer ' + theme.card}
                      >
                        <span className="hud-choice-number font-bold text-indigo-400">{String(idx + 1).padStart(2, '0')}</span>
                        <span className="hud-choice-text">{choice}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-pressed={!isOocMode}
                  disabled={isGenerating}
                  onClick={() => setIsOocMode(false)}
                  className={'px-3 py-1.5 rounded-lg border text-xs cursor-pointer disabled:opacity-50 ' + (!isOocMode ? theme.accent : theme.card)}
                >
                  {t.gameModeLabel}
                </button>
                <button
                  type="button"
                  aria-pressed={isOocMode}
                  disabled={isGenerating}
                  onClick={() => setIsOocMode(true)}
                  title={t.oocModeHint}
                  className={'px-3 py-1.5 rounded-lg border text-xs cursor-pointer disabled:opacity-50 ' + (isOocMode ? theme.accent : theme.card)}
                >
                  {t.oocModeLabel}
                </button>
                {isOocMode && <span className={'text-xs ' + theme.muted}>{t.oocModeHint}</span>}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (isOocMode) handleOutOfCharacterMessage(customInput);
                  else handlePlayerTurn(customInput);
                }}
                className="flex gap-2"
              >
                <input
                  disabled={isGenerating}
                  placeholder={isOocMode ? t.oocMessagePh : t.actionPh}
                  value={customInput}
                  onChange={(e) => setCustomInput(e.target.value)}
                  className={'flex-1 px-3.5 py-2.5 text-sm rounded-xl border focus:outline-none ' + theme.card}
                />
                <button
                  disabled={isGenerating || !customInput.trim()}
                  type="submit"
                  className={'px-4 py-2.5 rounded-xl font-medium inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer ' + theme.accent}
                >
                  <Send className="w-4 h-4" />
                  <span className="hidden sm:inline">{isOocMode ? t.sendMessageBtn : t.turnBtn}</span>
                </button>
              </form>
            </div>
          </div>
        </div>

        <aside className={'hud-sidebar hud-sidebar--' + sidebarPosition + ' hidden lg:block w-88 border-l ' + theme.panel}>
          {renderSidePanel()}
        </aside>

        {mobileDrawerOpen && (
          <div className={'hud-drawer hud-drawer--' + sidebarPosition + ' fixed inset-0 z-50 lg:hidden flex justify-end bg-black/60 backdrop-blur-xs'}>
            <div className={'hud-sidebar hud-sidebar--' + sidebarPosition + ' w-80 max-w-[88vw] h-full border-l flex flex-col ' + theme.panel}>
              <div className="p-3 border-b border-white/10 flex justify-between items-center">
                <span className="font-bold text-sm">{t.drawerTitle}</span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={toggleSidebarPosition}
                    title={sidebarPosition === 'left' ? t.moveSidebarRight : t.moveSidebarLeft}
                    aria-label={sidebarPosition === 'left' ? t.moveSidebarRight : t.moveSidebarLeft}
                    className="p-1"
                  >
                    <ArrowLeftRight className="w-4 h-4" />
                  </button>
                  <button onClick={() => setMobileDrawerOpen(false)} className="p-1">
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-hidden">
                {renderSidePanel()}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}