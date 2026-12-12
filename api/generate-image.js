const MAX_PROMPT_LENGTH = 2048;
const MAX_TOKEN_LENGTH = 4096;

function jsonResponse(res, status, payload) {
  res.setHeader?.('Cache-Control', 'no-store');
  return res.status(status).json(payload);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return jsonResponse(res, 405, { error: 'Method not allowed' });
  }

  const isEn = req.body?.lang === 'en';
  const message = (ru, en) => (isEn ? en : ru);
  const accountId = typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : '';
  const apiToken = typeof req.body?.apiToken === 'string' ? req.body.apiToken.trim() : '';
  const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';

  if (!/^[a-f\d]{32}$/i.test(accountId)) {
    return jsonResponse(res, 400, {
      error: message('Проверьте Cloudflare Account ID: нужен 32-символьный ID аккаунта.', 'Check the Cloudflare Account ID: it must be the 32-character account ID.'),
    });
  }
  if (!apiToken) {
    return jsonResponse(res, 400, {
      error: message('Укажи Cloudflare API Token.', 'Enter your Cloudflare API Token.'),
    });
  }
  if (apiToken.length > MAX_TOKEN_LENGTH) {
    return jsonResponse(res, 400, {
      error: message('API Token слишком длинный.', 'The API Token is too long.'),
    });
  }
  if (!prompt || prompt.length > MAX_PROMPT_LENGTH) {
    return jsonResponse(res, 400, {
      error: message('Текст сцены должен содержать не более 2048 символов.', 'The scene prompt must be 2048 characters or fewer.'),
    });
  }

  try {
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
