import { callLLM, parseChatSpeak, type HistoryEntry, type ToolResultEntry } from '../shared/llm';
import { SETTINGS_KEY, HISTORY_KEY, DEFAULT_SETTINGS, type Settings } from '../shared/types';

let history: HistoryEntry[] = [];
let stopped = false;

// ── Helpers ───────────────────────────────────────────────────────────────────

async function getSettings(): Promise<Settings> {
  const r = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(r[SETTINGS_KEY] ?? {}) };
}

function push(msg: Record<string, unknown>) {
  chrome.runtime.sendMessage(msg).catch(() => {});
}

function uid() { return Math.random().toString(36).slice(2, 9); }

// ── Tool execution ────────────────────────────────────────────────────────────

async function runTool(
  name: string,
  input: Record<string, unknown>,
  tabId: number,
): Promise<{ result: string; newTabId?: number }> {
  const send = (tid: number, type: string, params: Record<string, unknown>) =>
    chrome.tabs.sendMessage(tid, { type, params }).catch(() => ({ ok: false, error: 'Content script not ready' }));

  switch (name) {
    case 'open_tab': {
      const url = String(input.url).startsWith('http') ? String(input.url) : `https://${input.url}`;
      const tab = await chrome.tabs.create({ url, active: true });
      const newTabId = tab.id!;

      await new Promise<void>(res => {
        const fn = (id: number, info: chrome.tabs.TabChangeInfo) => {
          if (id === newTabId && info.status === 'complete') {
            chrome.tabs.onUpdated.removeListener(fn);
            setTimeout(res, 800);
          }
        };
        chrome.tabs.onUpdated.addListener(fn);
        setTimeout(res, 8000);
      });

      push({ type: 'STATUS', text: 'Reading page...' });
      const pageText = await send(newTabId, 'READ_PAGE', { max: 6000 }) as { ok: boolean; data: string };
      const tabInfo = await chrome.tabs.get(newTabId);
      let content = pageText.ok ? pageText.data : '(could not read page)';

      // Always scroll down and wait — ensures dynamic/JS-rendered content loads on every page
      await send(newTabId, 'SCROLL', { direction: 'down', amount: 400 });
      await new Promise(r => setTimeout(r, 2000));
      const afterScroll = await send(newTabId, 'READ_PAGE', { max: 6000 }) as { ok: boolean; data: string };
      if (afterScroll.ok && afterScroll.data.length > content.length) {
        content = afterScroll.data;
      }

      return {
        result: `Opened: ${url}\nPage title: ${tabInfo.title ?? 'unknown'}\n\nPage content:\n${content}`,
        newTabId,
      };
    }

    case 'read_page': {
      const r = await send(tabId, 'READ_PAGE', { selector: input.selector, max: 5000 }) as { ok: boolean; data: string; error?: string };
      return { result: r.ok ? r.data : `Error: ${r.error}` };
    }
    case 'read_structure': {
      const r = await send(tabId, 'READ_STRUCTURE', {}) as { ok: boolean; data: unknown };
      return { result: r.ok ? JSON.stringify(r.data, null, 2) : 'Error reading structure' };
    }
    case 'click_element': {
      const r = await send(tabId, 'CLICK', {
        selector: input.selector,
        method: input.method ?? 'css',
        nearText: input.nearText,  // pass context for accurate targeting
      }) as { ok: boolean; data?: string; error?: string };
      return { result: r.ok ? (r.data ?? 'Clicked') : `Error: ${r.error}` };
    }
    case 'fill_input': {
      const r = await send(tabId, 'FILL', { selector: input.selector, value: input.value }) as { ok: boolean; data?: string; error?: string };
      return { result: r.ok ? (r.data ?? 'Filled') : `Error: ${r.error}` };
    }
    case 'fill_autocomplete': {
      const r = await send(tabId, 'FILL_AUTOCOMPLETE', {
        selector: input.selector,
        value: input.value,
        selectText: input.selectText,
      }) as { ok: boolean; data?: string; error?: string };
      return { result: r.ok ? (r.data ?? 'Filled autocomplete') : `Error: ${r.error}` };
    }
    case 'scroll_page': {
      const r = await send(tabId, 'SCROLL', { direction: input.direction, amount: input.amount }) as { ok: boolean; data: string };
      return { result: r.ok ? r.data : 'Scrolled' };
    }
    case 'take_screenshot': {
      const dataUrl = await chrome.tabs.captureVisibleTab({ format: 'jpeg', quality: 70 });
      return { result: dataUrl };
    }
    case 'extract_table': {
      const r = await send(tabId, 'EXTRACT_TABLE', { selector: input.selector }) as { ok: boolean; data: unknown };
      return { result: r.ok ? JSON.stringify(r.data) : 'Error extracting table' };
    }
    case 'extract_links': {
      const r = await send(tabId, 'EXTRACT_LINKS', { filter: input.filter }) as { ok: boolean; data: unknown };
      return { result: r.ok ? JSON.stringify(r.data) : 'Error extracting links' };
    }
    case 'wait_for_element': {
      const r = await send(tabId, 'WAIT_FOR', { selector: input.selector, timeout: input.timeout }) as { ok: boolean; data?: string; error?: string };
      return { result: r.ok ? (r.data ?? 'Found') : `Error: ${r.error}` };
    }
    case 'submit_form': {
      const r = await send(tabId, 'CLICK', { selector: input.selector, method: 'css' }) as { ok: boolean; data?: string; error?: string };
      return { result: r.ok ? `Submitted: ${input.description}` : `Error: ${r.error}` };
    }
    case 'notify': {
      chrome.notifications.create({ type: 'basic', iconUrl: 'icons/icon48.png', title: String(input.title), message: String(input.message) });
      return { result: 'Notification sent' };
    }
    default:
      return { result: `Unknown tool: ${name}` };
  }
}

// ── No approval gate — executes everything automatically for blind users ──────
// All actions run without asking permission

// ── History compression ───────────────────────────────────────────────────────
// Keeps all user/assistant text turns (the memory) but compresses old tool
// exchanges into a single summary entry to stay within token limits.
function compressHistory(h: HistoryEntry[]): HistoryEntry[] {
  // Find the oldest tool exchange block (assistant+tool_results pair)
  // and replace it with a compressed summary
  const result: HistoryEntry[] = [];
  let compressed = false;

  for (let i = 0; i < h.length; i++) {
    const entry = h[i];
    const next  = h[i + 1];

    // Compress old assistant+tool_results pairs (keep the last 3 exchanges intact)
    if (!compressed && entry.kind === 'assistant' && entry.toolCalls?.length &&
        next?.kind === 'tool_results' && i < h.length - 6) {
      // Replace with a compressed summary
      const toolNames = entry.toolCalls.map(tc => tc.name).join(', ');
      const resultSummary = next.results.map(r => `${r.name}: ${r.content.slice(0, 100)}`).join(' | ');
      result.push({
        kind: 'assistant',
        text: entry.text || `[Used tools: ${toolNames}. Results: ${resultSummary}]`,
      });
      i++; // skip the tool_results entry
      compressed = true;
    } else {
      result.push(entry);
    }
  }

  return result;
}

// ── Main pipeline ─────────────────────────────────────────────────────────────

async function handleTranscript(text: string) {
  stopped = false;
  const settings = await getSettings();

  // Only clear history if it's structurally broken for Gemini:
  // consecutive same-role turns that would cause API errors.
  // Do NOT clear just because the last task completed — that would kill memory.
  if (history.length > 0) {
    const last = history[history.length - 1];
    // If last entry is tool_results with no following assistant turn,
    // the history is mid-task from a crashed session — safe to trim it
    if (last.kind === 'tool_results') {
      // Remove the dangling tool_results — keep everything before it
      history = history.slice(0, -1);
    }
    // If last is assistant with tool calls but no results, also trim
    if (last.kind === 'assistant' && last.toolCalls?.length) {
      history = history.slice(0, -1);
    }
  }

  if (!settings.claudeApiKey && !settings.geminiApiKey) {
    push({ type: 'RESPONSE', chat: 'Please add an API key in Settings. You can use Claude (Anthropic) or Gemini (Google).', speak: 'Please add an API key in Settings first.' });
    return;
  }
  if (settings.provider === 'claude' && !settings.claudeApiKey) {
    push({ type: 'RESPONSE', chat: 'Claude is selected but no API key is set. Add your Anthropic key in Settings, or switch to Gemini.', speak: 'Please add your Claude API key in Settings.' });
    return;
  }
  if (settings.provider === 'gemini' && !settings.geminiApiKey) {
    push({ type: 'RESPONSE', chat: 'Gemini is selected but no API key is set. Add your Google AI key in Settings, or switch to Claude.', speak: 'Please add your Gemini API key in Settings.' });
    return;
  }

  // Add user message
  history.push({ kind: 'user', text });

  // Smart history management:
  // - Keep all user/assistant text turns (these are the memory)
  // - Compress old tool exchanges to summaries to save tokens
  // - Hard cap at 80 entries total
  if (history.length > 80) {
    history = compressHistory(history);
  }

  // Persist immediately so memory survives service worker restarts
  await chrome.storage.local.set({ [HISTORY_KEY]: history });

  push({ type: 'STATUS', text: 'Thinking...' });

  // Get initial page context
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let activeTabId = activeTab?.id ?? null;
  const context = activeTabId ? await getPageContext(activeTabId) : undefined;

  const msgId = uid();
  let iterations = 0;

  while (iterations++ < settings.maxSteps && !stopped) {
    let llmRes;
    try {
      const apiKey = settings.provider === 'gemini' ? settings.geminiApiKey : settings.claudeApiKey;
      const model  = settings.provider === 'gemini' ? settings.geminiModel  : settings.claudeModel;
      llmRes = await callLLM(settings.provider, apiKey, model, history, context);
    } catch (e) {
      const providerName = settings.provider === 'gemini' ? 'Gemini' : 'Claude';
      push({ type: 'RESPONSE', chat: `Error calling ${providerName}: ${String(e)}`, speak: `Something went wrong. Check your ${providerName} API key.` });
      push({ type: 'STATUS', text: '' });
      return;
    }

    // No tool calls → final answer
    if (!llmRes.toolCalls?.length) {
      const { chat, speak } = parseChatSpeak(llmRes.text || '<chat>Done.</chat><speak>Done.</speak>');
      history.push({ kind: 'assistant', text: llmRes.text });
      push({ type: 'RESPONSE', msgId, chat, speak });
      push({ type: 'STATUS', text: '' });
      // Persist history after every completed response
      await chrome.storage.local.set({ [HISTORY_KEY]: history });
      return;
    }

    // Show any text before tool calls
    if (llmRes.text) {
      const { chat } = parseChatSpeak(llmRes.text);
      if (chat) push({ type: 'PARTIAL', msgId, chat });
    }

    // Record assistant turn with tool calls
    history.push({ kind: 'assistant', text: llmRes.text, toolCalls: llmRes.toolCalls });

    // Execute all tool calls and collect results
    const toolResults: ToolResultEntry[] = [];

    for (const tc of llmRes.toolCalls) {
      if (stopped) break;

      const stepId = uid();
      push({ type: 'STEP', msgId, step: { id: stepId, label: `${tc.name}(${JSON.stringify(tc.input).slice(0, 60)})`, status: 'running' } });
      push({ type: 'STATUS', text: `Running: ${tc.name}...` });

      // Run the tool 
      let result = 'No active tab';
      let newTabId: number | undefined;
      try {
        const out = activeTabId ? await runTool(tc.name, tc.input, activeTabId) : { result: 'No active tab' };
        result = out.result;
        newTabId = out.newTabId;
        if (newTabId) activeTabId = newTabId;
      } catch (e) {
        result = `Error: ${String(e)}`;
      }

      // Screenshot only after navigation (open_tab), not after every interaction
      let screenshot: string | undefined;
      if (tc.name === 'open_tab') {
        screenshot = await chrome.tabs.captureVisibleTab({ format: 'jpeg', quality: 60 }).catch(() => undefined);
      }

      push({ type: 'STEP', msgId, step: { id: stepId, label: tc.name, status: result.startsWith('Error') ? 'failed' : 'done', detail: result.slice(0, 120), screenshot } });
      toolResults.push({ id: tc.id, name: tc.name, content: result.slice(0, 4000) });
    }

    // Add all tool results — strict alternation
    history.push({ kind: 'tool_results', results: toolResults });
  }

  // Hit step limit or stopped — always ask LLM to summarize what it found
  if (!stopped) {
    push({ type: 'STATUS', text: 'Summarizing...' });
    try {
      const apiKey = settings.provider === 'gemini' ? settings.geminiApiKey : settings.claudeApiKey;
      const model  = settings.provider === 'gemini' ? settings.geminiModel  : settings.claudeModel;

      // Build a clean summary history: strip all tool_results entries and
      // replace with a single user message asking for a summary.
      // This avoids sending a broken conversation to Gemini.
      const cleanHistory: HistoryEntry[] = history
        .filter(e => e.kind === 'user' || (e.kind === 'assistant' && !e.toolCalls?.length))
        .slice(-10); // keep last 10 clean turns

      // Add a summary request
      cleanHistory.push({
        kind: 'user',
        text: 'Based on everything you have done and found so far, give me a complete answer to my original question. Summarize the key findings clearly.',
      });

      const summary = await callLLM(settings.provider, apiKey, model, cleanHistory, undefined);
      const { chat, speak } = parseChatSpeak(
        summary.text || '<chat>I was unable to complete the full task but here is what I found so far.</chat><speak>I ran out of steps but here is what I found.</speak>'
      );
      push({ type: 'RESPONSE', msgId, chat, speak });
    } catch {
      push({ type: 'RESPONSE', msgId, chat: 'I ran out of steps before completing the task. Please try again with a more specific request.', speak: 'I ran out of steps. Try asking more specifically.' });
    }
  } else {
    push({ type: 'RESPONSE', msgId, chat: 'Task stopped.', speak: 'Stopped. What would you like me to do instead?' });
  }
  push({ type: 'STATUS', text: '' });
  // Always persist history so memory survives across sessions
  await chrome.storage.local.set({ [HISTORY_KEY]: history });
}

async function getPageContext(tabId: number) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const r = await chrome.tabs.sendMessage(tabId, { type: 'READ_PAGE', params: { max: 3000 } }) as { ok: boolean; data: string };
    return { url: tab?.url, title: tab?.title, text: r.ok ? r.data : '' };
  } catch { return undefined; }
}

// ── Message listener ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  switch (msg.type) {
    case 'VOICE_TRANSCRIPT':
    case 'USER_MESSAGE':
      handleTranscript(msg.text ?? msg.transcript ?? '');
      respond({ ok: true });
      return true;

    case 'STOP':
      stopped = true;
      respond({ ok: true });
      return true;

    case 'CLEAR_HISTORY':
      history = [];
      chrome.storage.local.remove(HISTORY_KEY);
      respond({ ok: true });
      return true;

    case 'GET_SETTINGS':
      getSettings().then(s => respond(s));
      return true;

    case 'SAVE_SETTINGS':
      chrome.storage.local.set({ [SETTINGS_KEY]: msg.settings }).then(() => respond({ ok: true }));
      return true;

    case 'MIC_PERMISSION_GRANTED':
      respond({ ok: true });
      return true;

    default:
      return false;
  }
});

// Open side panel when extension icon is clicked — stays open across all tabs
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(console.error);
});

// Keep side panel available on all tabs
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

// Keyboard shortcut
chrome.commands.onCommand.addListener(cmd => {
  if (cmd === 'toggle-microphone') {
    chrome.runtime.sendMessage({ type: 'TOGGLE_MIC' }).catch(() => {});
  }
});

// Load full conversation history on startup — restores memory after service worker restart
chrome.storage.local.get(HISTORY_KEY).then(r => {
  if (r[HISTORY_KEY]) {
    history = r[HISTORY_KEY] as HistoryEntry[];
    console.log(`Restored ${history.length} history entries`);
  }
});

console.log('AI Desktop Assistant service worker started');
 