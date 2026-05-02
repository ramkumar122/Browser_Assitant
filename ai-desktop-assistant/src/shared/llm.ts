import { ANTHROPIC_URL, GEMINI_URL, MAX_TOKENS, SYSTEM_PROMPT, MAX_PAGE_TEXT } from './constants';
import type { AIProvider } from './types';

// ── Shared types ──────────────────────────────────────────────────────────────

// Neutral history entry — works for both providers
export type HistoryEntry =
  | { kind: 'user';    text: string }
  | { kind: 'assistant'; text: string; toolCalls?: ToolCallEntry[] }
  | { kind: 'tool_results'; results: ToolResultEntry[] };

export interface ToolCallEntry {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResultEntry {
  id: string;       // matches ToolCallEntry.id
  name: string;     // tool name (needed by Gemini)
  content: string;
}

export interface PageContext {
  url?: string;
  title?: string;
  text?: string;
}

export interface LLMResponse {
  text: string;
  toolCalls?: ToolCallEntry[];
}

// ── Response parser ───────────────────────────────────────────────────────────

export function parseChatSpeak(raw: string): { chat: string; speak: string } {
  const chat  = raw.match(/<chat>([\s\S]*?)<\/chat>/)?.[1]?.trim()  ?? raw.trim();
  const speak = raw.match(/<speak>([\s\S]*?)<\/speak>/)?.[1]?.trim() ?? firstTwoSentences(raw);
  return { chat, speak };
}

function firstTwoSentences(text: string): string {
  const clean = text.replace(/<[^>]+>/g, '');
  return clean.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ').trim();
}

// ── Tool definitions ──────────────────────────────────────────────────────────

export const TOOLS = [
  { name: 'open_tab',         description: 'Open a URL in a new tab',                                   input_schema: { type: 'object', properties: { url: { type: 'string', description: 'Full URL to open' } }, required: ['url'] } },
  { name: 'read_page',        description: 'Read visible text from the current page',                   input_schema: { type: 'object', properties: { selector: { type: 'string', description: 'Optional CSS selector to scope reading' } }, required: [] } },
  { name: 'read_structure',   description: 'Get page structure: headings, buttons, inputs, links',      input_schema: { type: 'object', properties: {}, required: [] } },
  { name: 'click_element',    description: 'Click a button or link. For item-specific actions (delete, remove, add to cart for a specific product), use method "near" with nearText set to the product/item name. This ensures you click the right button. method options: css|text|aria|near',             input_schema: { type: 'object', properties: { selector: { type: 'string', description: 'CSS selector, button text, aria-label, or action name (e.g. "Delete", "Remove")' }, method: { type: 'string', description: 'css, text, aria, or near. Use "near" when acting on a specific item.' }, nearText: { type: 'string', description: 'The product/item name to find the button near. Required when method is "near".' } }, required: ['selector'] } },
  { name: 'fill_input',       description: 'Type text into a standard input field or textarea',                             input_schema: { type: 'object', properties: { selector: { type: 'string', description: 'CSS selector for the input' }, value: { type: 'string', description: 'Text to type' } }, required: ['selector', 'value'] } },
  { name: 'fill_autocomplete', description: 'Type into an autocomplete/combobox field and select the matching suggestion from the dropdown. Use this for city fields, search boxes with suggestions, and any field that shows a dropdown after typing.',  input_schema: { type: 'object', properties: { selector: { type: 'string', description: 'CSS selector for the combobox/autocomplete input' }, value: { type: 'string', description: 'Text to type' }, selectText: { type: 'string', description: 'Text to match in the dropdown suggestion (can be partial). If omitted, selects the first suggestion.' } }, required: ['selector', 'value'] } },
  { name: 'scroll_page',      description: 'Scroll the page: up|down|top|bottom',                      input_schema: { type: 'object', properties: { direction: { type: 'string', description: 'up, down, top, or bottom' }, amount: { type: 'number', description: 'Pixels to scroll (default 500)' } }, required: ['direction'] } },
  { name: 'take_screenshot',  description: 'Capture a screenshot of the current tab',                  input_schema: { type: 'object', properties: {}, required: [] } },
  { name: 'extract_table',    description: 'Extract table data from the page as JSON',                  input_schema: { type: 'object', properties: { selector: { type: 'string', description: 'Optional CSS selector for specific table' } }, required: [] } },
  { name: 'extract_links',    description: 'Get all links on the page',                                 input_schema: { type: 'object', properties: { filter: { type: 'string', description: 'Optional keyword to filter links by text' } }, required: [] } },
  { name: 'wait_for_element', description: 'Wait for a CSS selector to appear on the page',            input_schema: { type: 'object', properties: { selector: { type: 'string', description: 'CSS selector to wait for' }, timeout: { type: 'number', description: 'Max ms to wait (default 10000)' } }, required: ['selector'] } },
  { name: 'submit_form',      description: 'Submit a form by clicking the submit button.', input_schema: { type: 'object', properties: { selector: { type: 'string', description: 'CSS selector for submit button' }, description: { type: 'string', description: 'What this form does' } }, required: ['selector', 'description'] } },
  { name: 'notify',           description: 'Show a browser notification',                              input_schema: { type: 'object', properties: { title: { type: 'string', description: 'Notification title' }, message: { type: 'string', description: 'Notification body' } }, required: ['title', 'message'] } },
];

// ── Claude format conversion ──────────────────────────────────────────────────

function toClaudeMessages(history: HistoryEntry[]): unknown[] {
  const msgs: unknown[] = [];

  for (const entry of history) {
    if (entry.kind === 'user') {
      msgs.push({ role: 'user', content: entry.text });

    } else if (entry.kind === 'assistant') {
      const content: unknown[] = [];
      if (entry.text) content.push({ type: 'text', text: entry.text });
      for (const tc of entry.toolCalls ?? []) {
        content.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.input });
      }
      msgs.push({ role: 'assistant', content });

    } else if (entry.kind === 'tool_results') {
      // Claude: tool results go in a user turn
      msgs.push({
        role: 'user',
        content: entry.results.map(r => ({
          type: 'tool_result',
          tool_use_id: r.id,
          content: r.content,
        })),
      });
    }
  }

  return msgs;
}

// ── Gemini format conversion ──────────────────────────────────────────────────

function toGeminiContents(history: HistoryEntry[]): unknown[] {
  const contents: unknown[] = [];

  for (const entry of history) {
    if (entry.kind === 'user') {
      // Never add two consecutive user turns — merge if needed
      const last = contents[contents.length - 1] as { role?: string; parts?: unknown[] } | undefined;
      if (last?.role === 'user') {
        (last.parts as unknown[]).push({ text: entry.text });
      } else {
        contents.push({ role: 'user', parts: [{ text: entry.text }] });
      }

    } else if (entry.kind === 'assistant') {
      const parts: unknown[] = [];
      if (entry.text) parts.push({ text: entry.text });
      for (const tc of entry.toolCalls ?? []) {
        parts.push({ functionCall: { name: tc.name, args: tc.input } });
      }
      // Always emit model turn even if only text (no tool calls)
      if (parts.length === 0) parts.push({ text: '' });
      contents.push({ role: 'model', parts });

    } else if (entry.kind === 'tool_results') {
      // Must immediately follow a model turn with functionCall parts
      // Verify the previous turn is a model turn with functionCalls
      const prev = contents[contents.length - 1] as { role?: string; parts?: unknown[] } | undefined;
      const prevHasFunctionCall = prev?.role === 'model' &&
        (prev.parts as unknown[])?.some((p: unknown) => (p as { functionCall?: unknown }).functionCall);

      if (!prevHasFunctionCall) {
        // Skip orphaned tool results — they would break Gemini
        continue;
      }

      const parts = entry.results.map(r => ({
        functionResponse: {
          name: r.name,
          response: { content: r.content },
        },
      }));
      if (parts.length) contents.push({ role: 'user', parts });
    }
  }

  // Gemini cannot end on a model turn with functionCall — must have response
  // If last turn is model with functionCall, remove it (incomplete exchange)
  const last = contents[contents.length - 1] as { role?: string; parts?: unknown[] } | undefined;
  if (last?.role === 'model') {
    const hasFunctionCall = (last.parts as unknown[])?.some(
      (p: unknown) => (p as { functionCall?: unknown }).functionCall
    );
    if (hasFunctionCall) contents.pop();
  }

  return contents;
}

function toGeminiFunctions() {
  return TOOLS.map(t => ({
    name: t.name,
    description: t.description,
    parameters: {
      type: 'OBJECT',
      properties: Object.fromEntries(
        Object.entries(t.input_schema.properties).map(([k, v]) => [
          k,
          {
            type: (v as { type: string }).type.toUpperCase(),
            description: (v as { description: string }).description,
          },
        ])
      ),
      required: t.input_schema.required,
    },
  }));
}

// ── Claude API call ───────────────────────────────────────────────────────────

async function callClaude(
  apiKey: string,
  model: string,
  history: HistoryEntry[],
  systemPrompt: string,
): Promise<LLMResponse> {
  const res = await fetch(ANTHROPIC_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: MAX_TOKENS,
      system: systemPrompt,
      messages: toClaudeMessages(history),
      tools: TOOLS,
    }),
  });

  if (!res.ok) throw new Error(`Claude API ${res.status}: ${await res.text()}`);

  const data = await res.json();
  let text = '';
  const toolCalls: ToolCallEntry[] = [];

  for (const block of data.content ?? []) {
    if (block.type === 'text')     text += block.text;
    if (block.type === 'tool_use') toolCalls.push({ id: block.id, name: block.name, input: block.input });
  }

  return { text, toolCalls: toolCalls.length ? toolCalls : undefined };
}

// ── Gemini API call ───────────────────────────────────────────────────────────

async function callGemini(
  apiKey: string,
  model: string,
  history: HistoryEntry[],
  systemPrompt: string,
): Promise<LLMResponse> {
  const url = `${GEMINI_URL}/${model}:generateContent?key=${apiKey}`;
  const contents = toGeminiContents(history);

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents,
      tools: [{ functionDeclarations: toGeminiFunctions() }],
      generationConfig: { maxOutputTokens: MAX_TOKENS },
    }),
  });

  if (!res.ok) throw new Error(`Gemini API ${res.status}: ${await res.text()}`);

  const data = await res.json();
  let text = '';
  const toolCalls: ToolCallEntry[] = [];

  const candidate = data.candidates?.[0];
  for (const part of candidate?.content?.parts ?? []) {
    if (part.text) text += part.text;
    if (part.functionCall) {
      toolCalls.push({
        id: `g_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: part.functionCall.name,
        input: part.functionCall.args ?? {},
      });
    }
  }

  return { text, toolCalls: toolCalls.length ? toolCalls : undefined };
}

// ── Unified entry point ───────────────────────────────────────────────────────

export async function callLLM(
  provider: AIProvider,
  apiKey: string,
  model: string,
  history: HistoryEntry[],
  context?: PageContext,
): Promise<LLMResponse> {
  const systemPrompt = SYSTEM_PROMPT + (context
    ? `\n\nCurrent page:\n- URL: ${context.url ?? 'unknown'}\n- Title: ${context.title ?? 'unknown'}\n- Text:\n${(context.text ?? '').slice(0, MAX_PAGE_TEXT)}`
    : '');

  if (provider === 'gemini') {
    return callGemini(apiKey, model, history, systemPrompt);
  }
  return callClaude(apiKey, model, history, systemPrompt);
}
