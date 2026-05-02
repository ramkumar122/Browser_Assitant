export interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  steps?: Step[];
  isTyping?: boolean;
}

export interface Step {
  id: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  detail?: string;
  screenshot?: string;
}

export type AIProvider = 'claude' | 'gemini';

export interface Settings {
  // Provider selection
  provider: AIProvider;

  // Claude
  claudeApiKey: string;
  claudeModel: string;

  // Gemini
  geminiApiKey: string;
  geminiModel: string;

  // Voice
  voiceOutputEnabled: boolean;
  speechRate: number;
  speechVolume: number;
  silenceMs: number;

  // Behavior
  autoApproveLow: boolean;
  autoApproveMedium: boolean;
  maxSteps: number;
}

export const DEFAULT_SETTINGS: Settings = {
  provider: 'claude',
  claudeApiKey: '',
  claudeModel: 'claude-sonnet-4-20250514',
  geminiApiKey: '',
  geminiModel: 'gemini-2.5-flash',
  voiceOutputEnabled: true,
  speechRate: 1.0,
  speechVolume: 0.85,
  silenceMs: 1500,
  autoApproveLow: true,
  autoApproveMedium: false,
  maxSteps: 30,
};

export const SETTINGS_KEY = 'ai_assistant_settings';
export const HISTORY_KEY  = 'ai_assistant_history';
