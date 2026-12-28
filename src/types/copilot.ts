export type GeminiModel = 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite';

export type SpokenLanguage =
  | 'English'
  | 'Indian English'
  | 'Hindi'
  | 'Gujarati'
  | 'Marathi'
  | 'Tamil'
  | 'Telugu'
  | 'Bengali'
  | 'Spanish'
  | 'French'
  | 'German'
  | 'Japanese'
  | 'Korean'
  | 'Arabic'
  | 'Multilingual'
  | 'Auto-Detect (52+ Languages)';

export type AnswerStyle =
  | 'Concise Bullets'
  | 'Natural Spoken'
  | 'STAR Method'
  | 'Deep Technical'
  | 'Glance Diagram';

export type AudioSourceMode = 'mic' | 'screen-and-mic';

export type CopilotStatus = 'idle' | 'listening' | 'thinking';

export type WorkspaceTab = 'live-answer' | 'screen-solver' | 'followup-chat';

export interface UserProfile {
  model: GeminiModel;
  targetRole: string;
  targetCompany: string;
  language: SpokenLanguage;
  answerStyle: AnswerStyle;
  resumeText: string;
  referenceDocumentsText: string;
  customInstructions: string;
  jobDescription: string;
}

export interface TranscriptLine {
  id: string;
  text: string;
  timestamp: string;
  createdAt: number;
  source: 'mic' | 'tab-audio' | 'mock' | 'manual';
}

export interface FollowUpMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
}

export interface CompanionStatePayload {
  status: CopilotStatus;
  activeTab: WorkspaceTab;
  transcript: TranscriptLine[];
  interimText: string;
  liveAnswer: string;
  liveQuestionLabel: string;
  isStreamingLive: boolean;
  screenSolution: string;
  isStreamingScreen: boolean;
  followUpMessages: FollowUpMessage[];
  isStreamingFollowUp: boolean;
  isListening?: boolean;
  autoAnswerOnPause?: boolean;
  audioSource?: AudioSourceMode;
  hasTabAudioTrack?: boolean;
  audioError?: string | null;
  profile?: UserProfile;
  updatedAt: number;
}

export type CompanionCommandType =
  | 'answer-latest'
  | 'solve-screen'
  | 'solve-image'
  | 'followup'
  | 'select-line'
  | 'toggle-listening'
  | 'toggle-auto-answer'
  | 'stop-streaming';

export interface CompanionCommand {
  id: string;
  type: CompanionCommandType;
  prompt?: string;
  lineId?: string;
  imageDataUrl?: string;
}

export const DEFAULT_PROFILE: UserProfile = {
  model: 'gemini-3.5-flash-lite',
  targetRole: 'Senior Software Engineer',
  targetCompany: '',
  language: 'English',
  answerStyle: 'Natural Spoken',
  resumeText: '',
  referenceDocumentsText: '',
  customInstructions: '',
  jobDescription: '',
};
