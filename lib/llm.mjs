// One function to call the AI. Uses Google Gemini when GEMINI_API_KEY is set, otherwise Claude.
import { config } from './config.mjs';

let geminiModel = null; // resolved once per function instance

async function pickGeminiModel(key) {
  if (geminiModel) return geminiModel;
  if (process.env.GEMINI_MODEL) return (geminiModel = process.env.GEMINI_MODEL);
  // Ask Google which models this key can use, and take the newest "flash" model (fast + free-tier friendly).
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key } });
    const j = await res.json();
    const flash = (j.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => m.name.replace(/^models\//, ''))
      .filter((n) => /^gemini-[\d.]+-flash$/.test(n))                 // stable flash models only (no -lite/-preview/-exp)
      .sort((a, b) => parseFloat(b.split('-')[1]) - parseFloat(a.split('-')[1]));
    geminiModel = flash[0] || 'gemini-flash-latest';
  } catch {
    geminiModel = 'gemini-flash-latest';
  }
  return geminiModel;
}

async function gemini(system, user, maxTokens, json) {
  const key = process.env.GEMINI_API_KEY;
  const model = await pickGeminiModel(key);
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0.3, ...(json ? { responseMimeType: 'application/json' } : {}) },
    }),
  });
  const j = await res.json();
  if (!res.ok) {
    if (res.status === 404) geminiModel = null; // model renamed/removed → pick again next time
    if (res.status === 429) throw new Error('AI error: Gemini free-tier limit reached; the email will be retried on the next run');
    throw new Error(`AI error (Gemini ${model}): ${JSON.stringify(j.error || j)}`);
  }
  const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
  if (!text) throw new Error(`AI error: Gemini returned no text (${j.candidates?.[0]?.finishReason || 'unknown'})`);
  return text;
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
