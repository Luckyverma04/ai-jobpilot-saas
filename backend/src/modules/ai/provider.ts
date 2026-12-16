import OpenAI from 'openai';
import { logger } from '../../config/logger.js';
const unavailableUntil = new Map<string, number>();
import { env } from '../../config/env.js';
const SHUTDOWN_GEMINI_MODELS = new Set([
  'gemini-2.0-flash',
  'gemini-2.0-flash-001',
  'gemini-2.0-flash-exp',
]);

export function selected() {
  const geminiModel = SHUTDOWN_GEMINI_MODELS.has(env.GEMINI_MODEL)
    ? 'gemini-3.6-flash'
    : env.GEMINI_MODEL;
  const options = [
    { vendor: 'openai', key: env.OPENAI_API_KEY, model: env.OPENAI_MODEL },
    { vendor: 'gemini', key: env.GEMINI_API_KEY, model: geminiModel },
    { vendor: 'groq', key: env.GROQ_API_KEY, model: env.GROQ_MODEL },
    { vendor: 'ollama', key: env.OLLAMA_BASE_URL, model: env.OLLAMA_MODEL },
  ];
  return options.find((o) => o.key && (env.AI_PROVIDER === 'auto' || env.AI_PROVIDER === o.vendor));
}
export const freeDraft = () => ['gemini', 'groq'].includes(selected()?.vendor ?? '');
type Messages = { role: 'system' | 'user'; content: string }[];
export async function structured(
  name: string,
  schema: Record<string, unknown>,
  messages: Messages,
  timeout = 20000,
): Promise<string | null> {
  const choice = selected();
  if (!choice) return null;
  const { vendor, key, model } = choice;
  const keyId = vendor + ':' + model;
  if ((unavailableUntil.get(keyId) ?? 0) > Date.now()) return null;
  try {
    if (vendor === 'openai') {
      const client = new OpenAI({ apiKey: key, timeout, maxRetries: 0 });
      const reply = await client.chat.completions.create({
        model,
        store: false,
        messages,
        response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } },
      });
      const c = reply.choices[0];
      return c?.finish_reason === 'stop' && !c.message.refusal ? c.message.content : null;
    }
    const post = async (url: string, headers: Record<string, string>, body: unknown) => {
      const r = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw Object.assign(new Error('Provider request failed'), { status: r.status });
      return r.json();
    };
    if (vendor === 'gemini') {
      const data = await post(
        'https://generativelanguage.googleapis.com/v1beta/models/' +
          encodeURIComponent(model) +
          ':generateContent',
        { 'x-goog-api-key': key! },
        {
          systemInstruction: { parts: [{ text: messages[0]!.content }] },
          contents: [{ role: 'user', parts: [{ text: messages[1]!.content }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseJsonSchema: schema,
            temperature: 0,
          },
        },
      );
      const c = data.candidates?.[0];
      const parts = Array.isArray(c?.content?.parts)
        ? (c.content.parts as { text?: string; thought?: boolean }[])
        : [];
      const textPart = parts.find((p) => !p.thought && typeof p.text === 'string');
      return c?.finishReason === 'STOP' ? (textPart?.text ?? null) : null;
    }
    if (vendor === 'groq') {
      const data = await post(
        'https://api.groq.com/openai/v1/chat/completions',
        { Authorization: 'Bearer ' + key },
        {
          model,
          messages: [
            {
              role: 'system',
              content: messages[0]!.content + ' Return JSON matching ' + JSON.stringify(schema),
            },
            messages[1],
          ],
          temperature: 0,
          response_format: { type: 'json_object' },
        },
      );
      const c = data.choices?.[0];
      return c?.finish_reason === 'stop' && !c.message.refusal ? c.message.content : null;
    }
    const data = await post(
      key + '/api/chat',
      {},
      { model, messages, stream: false, format: schema, options: { temperature: 0 } },
    );
    return data.done === false || data.done_reason === 'length' ? null : data.message.content;
  } catch (error) {
    const status =
      error instanceof Error && 'status' in error && typeof error.status === 'number'
        ? error.status
        : undefined;
    if (status === 404 || status === 410) unavailableUntil.set(keyId, Date.now() + 15 * 60_000);
    logger.warn({ vendor, status }, 'AI provider call failed. Using fallback.');
    return null;
  }
}
