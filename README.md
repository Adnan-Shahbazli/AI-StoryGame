<div align="center">


# ⚔️ AI StoryGame


**Адаптивная текстовая RPG на базе Google Gemini API**  
*Adaptive AI-Powered Text RPG Platform*


![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black) ![Vite](https://img.shields.io/badge/Vite-8-646CFF?style=for-the-badge&logo=vite&logoColor=white) ![Tailwind](https://img.shields.io/badge/Tailwind_CSS-4-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white) ![Supabase](https://img.shields.io/badge/Supabase-Sync-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white) ![Gemini](https://img.shields.io/badge/Gemini_3.5-Flash--Lite-8E75B2?style=for-the-badge&logo=google&logoColor=white)


🇷🇺 [Русский](#-русский) • 🇬🇧 [English](#-english)


</div>


---


## 🇷🇺 Русский


**AI StoryGame** — веб-платформа для интерактивных текстовых RPG с адаптивным ИИ-мастером. Создавайте собственные миры с нуля без шаблонов, управляйте характеристиками и инвентарём, генерируйте иллюстрации сцен и синхронизируйте прогресс между ПК и смартфоном.


### ✨ Ключевые возможности


| Функция | Описание |
| :--- | :--- |
| 🧠 **ИИ-Мастер (Gemini 3.5 Flash-Lite)** | Живое повествование, три разных контекстных действия и реальные последствия без «сюжетной брони» |
| 📊 **RPG-система** | Автоматическое и ручное управление HP, выносливостью, кошельком, 12 статами (0–10) и рюкзаком |
| 🗂️ **3-слойная память** | Ядро мира + карточки лора по триггер-словам + авто-летопись каждые 6 ходов (настраивается) |
| 🎨 **Арты сцен (Cloudflare FLUX.1 Schnell)** | Генерация иллюстраций по описанию сцены; серверная интеграция через Vercel |
| 🌐 **RU / EN и ИИ-озвучка** | Gemini 3.8 Flash TTS с выбором выразительного голоса; используется Gemini API Key, бесплатная квота ограничена |
| ☁️ **Облако + Офлайн** | Синхронизация между устройствами через **Supabase** или локальная работа в `localStorage` |


### 🚀 Быстрый запуск


1. **Клонируйте проект и установите зависимости:**
   ```bash
   git clone https://github.com/Adnan-Shahbazli/AI-StoryGame.git
   cd AI-StoryGame && npm install
   ```
Для облачной синхронизации скопируйте `.env.example` в `.env.local` и заполните переменные Supabase. Тесты: `npm test`.

2. **Запустите сервер разработки:**
   ```bash
   npm run dev
   ```
3. При первом входе вставьте свой бесплатный ключ **Google Gemini API** (из Google AI Studio).

### 🖼️ Бесплатная генерация изображений

Каждый пользователь указывает собственные Cloudflare **Account ID** и **API Token** в настройках приложения. Account ID — это 32-символьный идентификатор, а не секрет. Откройте [Cloudflare Account Home](https://dash.cloudflare.com/?to=/:account/home), нажмите поиск или `Ctrl+K`, введите **Copy account ID** и выберите результат. Также ID можно скопировать в **Workers & Pages → Account Details**. Чтобы создать токен, откройте [страницу Cloudflare API Tokens](https://dash.cloudflare.com/profile/api-tokens), задайте ему имя, выберите **Workers AI → Edit**, ограничьте токен своим аккаунтом, задайте срок действия и оставьте IP-фильтр пустым. Не выбирайте широкие права вроде **Edit Cloudflare Workers** или **Read all resources**. Создайте токен и сразу скопируйте его: Cloudflare покажет секрет только один раз.

Токен хранится только в браузере пользователя, не синхронизируется с Supabase и передаётся серверному endpoint только для выполнения запроса генерации. Не используйте основной токен аккаунта. Для этих значений не нужно добавлять поля в Supabase SQL-схему.

Workers AI предоставляет бесплатную квоту 10 000 Neurons в день на каждый аккаунт Cloudflare. Когда квота исчерпана, генерация остановится до её ежедневного сброса; пользователи расходуют квоту своих аккаунтов, а не общую квоту сайта.


<details>
<summary>🗄️ <b>SQL-схема для облачной синхронизации в Supabase (опционально)</b></summary>


```sql
create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  gemini_api_key text default '',
  ui_theme text default 'aether',
  updated_at timestamptz default now()
);
create table if not exists public.campaigns (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  data jsonb not null,
  updated_at timestamptz default now()
);
alter table public.user_settings enable row level security;
alter table public.campaigns enable row level security;
grant usage on schema public to authenticated;
grant select, insert, update on public.user_settings to authenticated;
grant select, insert, update, delete on public.campaigns to authenticated;
create policy "Users manage own settings" on public.user_settings for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users manage own campaigns" on public.campaigns for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
```


</details>


---


## 🇬🇧 English


**AI StoryGame** is an interactive web-based RPG platform powered by **Google Gemini API**. Build custom worlds from scratch without rigid templates, manage dynamic attributes and inventory, generate AI scene illustrations, and sync your progress across desktop and mobile.


### ✨ Key Features


| Feature | Description |
| :--- | :--- |
| 🧠 **Adaptive AI GM** | Structured storytelling via Gemini 3.5 Flash-Lite with three distinct, scene-aware actions and dynamic consequences |
| 📊 **Dynamic RPG System** | Real-time AI and manual tracking for HP, stamina, currency, 12 attributes (0–10), and inventory |
| 🗂️ **3-Layer Memory** | Core world context + keyword-triggered Lorebook cards + Auto-Chronicle every 6 turns (configurable) |
| 🎨 **Scene Art (Cloudflare FLUX.1 Schnell)** | On-demand scene illustrations through a Vercel API proxy |
| 🌐 **Bilingual & AI voice** | Gemini 3.8 Flash TTS with selectable expressive voices; uses your Gemini API key and its limited free quota |
| ☁️ **Cloud + Offline** | Cross-device sync via **Supabase** with full offline fallback via `localStorage` |


### 🚀 Quick Start


1. **Clone & install:**
   ```bash
   git clone https://github.com/Adnan-Shahbazli/AI-StoryGame.git
   cd AI-StoryGame && npm install
   ```
2. **Run locally:**
   ```bash
   npm run dev
   ```
3. Enter your free **Google Gemini API** key (from Google AI Studio) on first launch.