// One function to call the AI. Uses Google Gemini when GEMINI_API_KEY is set, otherwise Claude.
import { config } from './config.mjs';

let geminiModels = null; // candidate models, best first (resolved once per function instance)

async function listGeminiModels(key) {
  if (geminiModels) return geminiModels;
  const preferred = process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : [];
  let flash = [];
  try {
    // Ask Google which models this key can use; keep stable "flash" models (fast + free-tier friendly), newest first.
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(3000) });
    const j = await res.json();
    flash = (j.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => m.name.replace(/^models\//, ''))
      .filter((n) => /^gemini-[\d.]+-flash(-lite)?$/.test(n))
      .sort((a, b) => parseFloat(b.split('-')[1]) - parseFloat(a.split('-')[1]));
    // Fastest first: "flash-lite" models, then "flash". Email replies don't need the slower, deeper models.
    flash = [...flash.filter((n) => n.endsWith('-lite')).slice(0, 2), ...flash.filter((n) => !n.endsWith('-lite')).slice(0, 2)];
  } catch { /* fall back below */ }
  geminiModels = [...new Set([...preferred, ...flash, 'gemini-flash-lite-latest', 'gemini-flash-latest'])];
  return geminiModels;
}

const BUSY = [429, 500, 503, 504];

async function gemini(system, user, maxTokens, json, budgetMs) {
  const key = process.env.GEMINI_API_KEY;
  const models = await listGeminiModels(key);
  const started = Date.now();
  let lastErr;
  // Try each model; on "busy / limit" errors wait briefly, retry once, then move to the next model.
  for (const [i, model] of models.entries()) {
    const remainingModels = models.length - i;
    // Newer Gemini models "think" before answering, which is slow. Keep thinking minimal for email replies.
    const ver = parseFloat(model.split('-')[1]) || 0;
    let thinking = ver >= 3 ? { thinkingLevel: 'low' } : ver >= 2.5 ? { thinkingBudget: 0 } : null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const total = budgetMs - (Date.now() - started);
      if (total < 1200) break; // stay inside Netlify's time limit
      const left = remainingModels > 1 ? Math.max(1500, Math.floor(total * 0.6)) : total; // leave time for the next model
      let res;
      try {
        res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          signal: AbortSignal.timeout(left),
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts: [{ text: user }] }],
            generationConfig: {
              maxOutputTokens: maxTokens, temperature: 0.3,
              ...(json ? { responseMimeType: 'application/json' } : {}),
              ...(thinking ? { thinkingConfig: thinking } : {}),
            },
          }),
        });
      } catch (e) {
        lastErr = new Error(`AI error (Gemini ${model}): no answer in time`);
        geminiModels = [...models.filter((m) => m !== model), model]; // try it last next time
        break; // too slow → next model
      }
      const j = await res.json().catch(() => ({}));
      if (res.ok) {
        const text = (j.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('').trim();
        if (text) return text;
        lastErr = new Error(`AI error: Gemini returned no text (${j.candidates?.[0]?.finishReason || 'unknown'})`);
        break;
      }
      lastErr = new Error(`AI error (Gemini ${model}): ${JSON.stringify(j.error || j)}`);
      if (res.status === 400 && thinking && /thinking/i.test(JSON.stringify(j))) { thinking = null; continue; } // model doesn't accept that setting
      if (res.status === 404) break;                 // model not available for this key → next model
      if (!BUSY.includes(res.status)) throw lastErr; // real error (bad key etc.) → stop
      break;                                         // busy → go straight to the next model
    }
  }
  throw new Error(`All Gemini models are busy right now; the email will be retried on the next run. Last error: ${lastErr?.message}`);
}

async function claude(system, user, maxTokens) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': config.ai.apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: config.ai.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`AI error: ${JSON.stringify(j)}`);
  return j.content.map((c) => c.text || '').join('').trim();
}

export const aiProvider = () => (process.env.GEMINI_API_KEY ? 'gemini' : 'claude');

export async function askAI(system, user, { maxTokens = 1200, json = false, budgetMs = 4500 } = {}) {
  return aiProvider() === 'gemini' ? gemini(system, user, maxTokens, json, budgetMs) : claude(system, user, maxTokens);
}
