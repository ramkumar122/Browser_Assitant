# AI Desktop Assistant — Chrome Extension

A voice-first Chrome extension where you speak natural language commands and the AI agent controls your browser to execute them, speaks back results, and shows a real-time transcript.

> "Open LinkedIn and search for backend jobs in Phoenix" → AI does it, speaks the results.

## Features

- **Voice-first** — speak commands, hear responses. Live transcript as you talk.
- **Silence detection** — auto-submits after 1.5s of silence (configurable)
- **Real-time step log** — see every action the AI takes as it happens
- **Approval system** — high-risk actions (form submit, purchases) pause for your OK
- **Voice approvals** — say "yes" or "no" to approve/deny without clicking
- **Continuous conversation** — mic auto-reactivates after AI finishes speaking (opt-in)
- **Element highlighting** — purple overlay shows exactly what the AI is clicking
- **Screenshot capture** — see what the page looked like after each action
- **Dual response format** — full detail in chat, short summary spoken aloud

## Tech Stack

| Layer | Technology |
|---|---|
| Extension | Chrome MV3 |
| UI | React 18 + TypeScript + Tailwind CSS |
| Build | Vite + CRXJS |
| LLM | Anthropic Claude API |
| STT | Web Speech API (free, built into Chrome) |
| TTS | Web Speech API (free) or ElevenLabs (optional) |
| State | Zustand |

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Build the extension

```bash
npm run build
```

For development with watch mode:
```bash
npm run dev
```

### 3. Load in Chrome

1. Open `chrome://extensions`
2. Enable **Developer mode** (top right toggle)
3. Click **Load unpacked**
4. Select the `dist/` folder

### 4. Configure API key

1. Click the extension icon → side panel opens
2. Click the **Settings** gear icon
3. Paste your **Anthropic API key** (`sk-ant-...`)
4. Click **Save Settings**

Get an API key at [console.anthropic.com](https://console.anthropic.com)

## Usage

### Voice commands
- Press **Ctrl+Shift+V** or click the mic button
- Speak your command
- Stop speaking — auto-submits after 1.5 seconds
- AI responds in chat and speaks a summary

### Example commands
- `"Search Google for React interview questions"`
- `"Find the cheapest flights from Phoenix to NYC for June 15"`
- `"What's on this page? Give me a 3-bullet summary"`
- `"Go to Amazon and find mechanical keyboards under $50"`
- `"Fill in this form with name John Smith, email john@example.com"`

### Approval flow
When the AI wants to submit a form or take a high-risk action:
- An approval card appears in chat
- AI speaks: *"Should I submit this form?"*
- Click **Approve** / **Deny**, or say **"yes"** / **"no"**

### Voice commands during tasks
| Say | Effect |
|---|---|
| "yes" / "go ahead" / "do it" | Approve pending action |
| "no" / "stop" / "cancel" | Deny pending action |
| "stop" | Halt current task immediately |
| "repeat" / "say again" | Re-speak last AI response |

## Project Structure

```
src/
├── sidepanel/          # React UI (chat, voice, settings)
│   ├── components/     # ChatWindow, MessageBubble, VoiceButton, etc.
│   ├── hooks/          # useVoiceInput, useVoiceOutput, useAgent
│   └── App.tsx
├── background/         # Service worker + AI orchestrator
│   ├── orchestrator.ts # Agentic loop: LLM → tools → results
│   ├── tool-executor.ts
│   └── tools/          # tab-manager, page-reader, dom-interactor, etc.
├── content/            # Injected into every page
│   ├── dom-actions.ts  # Click, fill, scroll, extract
│   ├── page-parser.ts  # DOM structure reader
│   └── highlighter.ts  # Purple overlay on AI-interacted elements
└── shared/
    ├── types.ts
    ├── constants.ts    # System prompt, API URLs
    ├── llm-client.ts   # Claude API client
    ├── permissions.ts  # Risk levels + approval rules
    └── voice/          # Voice command matching
```

## Settings

| Setting | Default | Description |
|---|---|---|
| Auto-approve low-risk | ON | Reading, scrolling, opening tabs |
| Auto-approve medium-risk | OFF | Clicking, filling inputs |
| Max steps per task | 20 | Prevents runaway loops |
| Silence timeout | 1.5s | How long to wait before auto-submit |
| Continuous conversation | OFF | Auto-reactivate mic after AI speaks |
| TTS provider | Browser | Switch to ElevenLabs for natural voice |

## Security

Actions the AI will **never** perform regardless of instructions:
- Enter passwords
- Enter credit card numbers
- Enter SSNs or government IDs

Actions that **always** require your approval:
- Submitting forms
- Sending messages / emails
- Making purchases
- Deleting content
- Posting publicly

## ElevenLabs (Optional)

For more natural voice output:
1. Get an API key at [elevenlabs.io](https://elevenlabs.io)
2. Settings → TTS Provider → ElevenLabs
3. Paste your API key
4. Save

## Development

The extension uses CRXJS for hot-reload during development. After `npm run dev`, reload the extension in `chrome://extensions` once, then changes auto-reload.
