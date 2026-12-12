const MAX_PROMPT_LENGTH = 2048;

function jsonResponse(res, status, payload) {
  return res.status(status).json(payload);
}

function getSupabaseUrl() {
  const configuredUrl = (process.env.VITE_SUPABASE_URL || '').trim();
  if (!configuredUrl) return '';

  try {
    const url = new URL(configuredUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    url.pathname = url.pathname.replace(/\/rest\/v1\/?$/i, '').replace(/\/$/, '');
    return url.toString().replace(/\/$/, '');
  } catch {
    return '';
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return jsonResponse(res, 405, { error: 'Method not allowed' });
  }

  const isEn = req.body?.lang === 'en';
  const message = (ru, en) => (isEn ? en : ru);
  const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const apiToken = (process.env.CLOUDFLARE_API_TOKEN || '').trim();
  const supabaseUrl = getSupabaseUrl();
  const supabaseAnonKey = (process.env.VITE_SUPABASE_ANON_KEY || '').trim();

  if (!accountId || !apiToken) {
    return jsonResponse(res, 503, {
      error: message(
        'Генерация изображений ещё не настроена владельцем сайта в Vercel.',
        'The site owner has not configured image generation in Vercel yet.'
      ),
    });
  }
  if (!supabaseUrl || !supabaseAnonKey) {
    return jsonResponse(res, 503, {
      error: message(
        'Серверная авторизация не настроена. Проверьте переменные Supabase в Vercel.',
        'Server authentication is not configured. Check the Supabase variables in Vercel.'
      ),
    });
  }

  const authorization = req.headers.authorization || '';
  const accessToken = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) {
    return jsonResponse(res, 401, {
      error: message('Войдите в аккаунт, чтобы генерировать изображения.', 'Sign in to generate images.'),
    });
  }

  let prompt = req.body?.prompt;
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT_LENGTH) {
    return jsonResponse(res, 400, {
      error: message('Текст сцены должен содержать не более 2048 символов.', 'The scene prompt must be 2048 characters or fewer.'),
    });
  }
  prompt = prompt.trim();

  try {
    const authResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!authResponse.ok) {
      return jsonResponse(res, 401, {
        error: message('Сессия истекла. Войдите в аккаунт снова.', 'Your session expired. Please sign in again.'),
      });
    }

    const cloudflareResponse = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ prompt, steps: 4 }),
      }
    );
    const cloudflareData = await cloudflareResponse.json().catch(() => ({}));
    const image = cloudflareData?.result?.image;

    if (!cloudflareResponse.ok || typeof image !== 'string' || !image) {
      const providerError = cloudflareData?.errors
        ?.map((item) => item?.message)
        .filter(Boolean)
        .join('; ');
      return jsonResponse(res, cloudflareResponse.status === 429 ? 429 : 502, {
        error: providerError || message(
          'Cloudflare не смог создать изображение. Проверьте права API-токена и дневной бесплатный лимит.',
          'Cloudflare could not generate the image. Check the API token permissions and daily free limit.'
        ),
      });
    }

    return jsonResponse(res, 200, { image });
  } catch (error) {
    console.error('Scene image generation failed:', error);
    return jsonResponse(res, 502, {
      error: message('Не удалось связаться с сервисом генерации изображений.', 'Could not reach the image generation service.'),
    });
  }
}
