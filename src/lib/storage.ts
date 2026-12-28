import { DEFAULT_PROFILE } from '../types/copilot';
import type { UserProfile } from '../types/copilot';

const LEGACY_SETTINGS_KEY = 'copilot_ai_settings_v1';
const SETTINGS_STORAGE_KEY = 'copilot_ai_settings_v2';
const PARAGRAPH_MIGRATION_KEY = 'copilot_migrated_paragraph_v1';
const LITE_MODEL_MIGRATION_KEY = 'copilot_migrated_lite_v1';

export function loadUserProfile(): UserProfile {
  try {
    const rawV2 = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Partial<UserProfile>;
      let answerStyle = parsed.answerStyle || DEFAULT_PROFILE.answerStyle;
      if (!window.localStorage.getItem(PARAGRAPH_MIGRATION_KEY)) {
        window.localStorage.setItem(PARAGRAPH_MIGRATION_KEY, '1');
        if (answerStyle === 'Concise Bullets') {
          answerStyle = 'Natural Spoken';
        }
      }
      let model: UserProfile['model'] =
        parsed.model === 'gemini-4-hydrogen'
          ? 'gemini-4-hydrogen'
          : 'gemini-3.5-flash-lite';
      if (!window.localStorage.getItem(LITE_MODEL_MIGRATION_KEY)) {
        window.localStorage.setItem(LITE_MODEL_MIGRATION_KEY, '1');
        model = 'gemini-3.5-flash-lite';
      }
      return {
        model,
        targetRole:
          typeof parsed.targetRole === 'string'
            ? parsed.targetRole
            : DEFAULT_PROFILE.targetRole,
        targetCompany:
          typeof parsed.targetCompany === 'string'
            ? parsed.targetCompany
            : DEFAULT_PROFILE.targetCompany,
        language: parsed.language || DEFAULT_PROFILE.language,
        answerStyle,
        resumeText: typeof parsed.resumeText === 'string' ? parsed.resumeText : '',
        referenceDocumentsText:
          typeof parsed.referenceDocumentsText === 'string'
            ? parsed.referenceDocumentsText
            : '',
        customInstructions:
          typeof parsed.customInstructions === 'string'
            ? parsed.customInstructions
            : '',
        jobDescription:
          typeof parsed.jobDescription === 'string' ? parsed.jobDescription : '',
      };
    }

    // Migrate user resume/role/JD from v1 while resetting speed & English defaults
    const rawV1 = window.localStorage.getItem(LEGACY_SETTINGS_KEY);
    if (rawV1) {
      const legacy = JSON.parse(rawV1) as Partial<UserProfile>;
      const migrated: UserProfile = {
        model: 'gemini-3.5-flash-lite',
        targetRole:
          typeof legacy.targetRole === 'string'
            ? legacy.targetRole
            : DEFAULT_PROFILE.targetRole,
        targetCompany:
          typeof legacy.targetCompany === 'string'
            ? legacy.targetCompany
            : DEFAULT_PROFILE.targetCompany,
        language: 'English',
        answerStyle: legacy.answerStyle || DEFAULT_PROFILE.answerStyle,
        resumeText: typeof legacy.resumeText === 'string' ? legacy.resumeText : '',
        referenceDocumentsText: '',
        customInstructions: '',
        jobDescription:
          typeof legacy.jobDescription === 'string' ? legacy.jobDescription : '',
      };
      saveUserProfile(migrated);
      return migrated;
    }

    return DEFAULT_PROFILE;
  } catch {
    return DEFAULT_PROFILE;
  }
}

export function saveUserProfile(profile: UserProfile): void {
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota errors gracefully
  }
}
