// One function to call the AI. Uses Google Gemini when GEMINI_API_KEY is set, otherwise Claude.
import { config } from './config.mjs';

let geminiModels = null; // candidate models, best first (resolved once per function instance)

async function listGeminiModels(key) {
  if (geminiModels) return geminiModels;
  const preferred = process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : [];
  let flash = [];
  try {
    // Ask Google which models this key can use; keep stable "flash" models (fast + free-tier friendly), newest first.
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key } });
    const j = await res.json();
    flash = (j.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => m.name.replace(/^models\//, ''))
      .filter((n) => /^gemini-[\d.]+-flash$/.test(n))
      .sort((a, b) => parseFloat(b.split('-')[1]) - parseFloat(a.split('-')[1]));
  } catch { /* fall back below */ }
  geminiModels = [...new Set([...preferred, ...flash.slice(0, 3), 'gemini-flash-latest'])];
  return geminiModels;
}

const BUSY = [429, 500, 503, 504];

async function gemini(system, user, maxTokens, json) {
  const key = process.env.GEMINI_API_KEY;
  const models = await listGeminiModels(key);
  const started = Date.now();
  let lastErr;
  // Try each model; on "busy / limit" errors wait briefly, retry once, then move to the next model.
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (Date.now() - started > 6000) break; // stay well inside Netlify's time limit
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: { maxOutputTokens: maxTokens, temperature: 0.3, ...(json ? { responseMimeType: 'application/json' } : {}) },
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok) {
        const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
        if (text) return text;
        lastErr = new Error(`AI error: Gemini returned no text (${j.candidates?.[0]?.finishReason || 'unknown'})`);
        break;
      }
      lastErr = new Error(`AI error (Gemini ${model}): ${JSON.stringify(j.error || j)}`);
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

export async function askAI(system, user, { maxTokens = 1200, json = false } = {}) {
  return aiProvider() === 'gemini' ? gemini(system, user, maxTokens, json) : claude(system, user, maxTokens);
}
