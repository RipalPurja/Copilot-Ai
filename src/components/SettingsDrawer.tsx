import { useRef, useState } from 'react';
import {
  BookOpen,
  FileText,
  Loader2,
  RotateCcw,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import type {
  AnswerStyle,
  GeminiModel,
  SpokenLanguage,
  UserProfile,
} from '../types/copilot';
import { DEFAULT_PROFILE } from '../types/copilot';

interface SettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  profile: UserProfile;
  onUpdateProfile: (next: UserProfile) => void;
}

const MODELS: Array<{ value: GeminiModel; label: string; hint: string }> = [
  {
    value: 'gemini-4-hydrogen',
    label: 'gemini-4-hydrogen',
    hint: 'Balanced high-intelligence streaming for live answers, coding & vision',
  },
  {
    value: 'gemini-3.5-flash-lite',
    label: 'gemini-3.5-flash-lite',
    hint: 'Ultra-low latency lightweight model for instant bullet responses',
  },
];

const LANGUAGES: SpokenLanguage[] = [
  'English',
  'Indian English',
  'Hindi',
  'Gujarati',
  'Marathi',
  'Tamil',
  'Telugu',
  'Bengali',
  'Spanish',
  'French',
  'German',
  'Japanese',
  'Korean',
  'Arabic',
  'Multilingual',
  'Auto-Detect (52+ Languages)',
];

const ANSWER_STYLES: AnswerStyle[] = [
  'Concise Bullets',
  'Natural Spoken',
  'STAR Method',
  'Deep Technical',
  'Glance Diagram',
];

type DocumentField = 'resumeText' | 'referenceDocumentsText';

export function SettingsDrawer({
  isOpen,
  onClose,
  profile,
  onUpdateProfile,
}: SettingsDrawerProps) {
  const resumeFileInputRef = useRef<HTMLInputElement | null>(null);
  const referenceFileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingField, setUploadingField] = useState<DocumentField | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleDocumentUpload = async (file: File, targetField: DocumentField) => {
    setUploadError(null);
    setUploadingField(targetField);

    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.txt') || lower.endsWith('.md')) {
        const text = await file.text();
        if (targetField === 'referenceDocumentsText' && profile.referenceDocumentsText.trim()) {
          onUpdateProfile({
            ...profile,
            referenceDocumentsText: `${profile.referenceDocumentsText.trim()}\n\n--- ${file.name} ---\n${text.trim()}`,
          });
        } else {
          onUpdateProfile({
            ...profile,
            [targetField]: text,
          });
        }
        return;
      }

      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            resolve(reader.result);
          } else {
            reject(new Error('Could not read selected file.'));
          }
        };
        reader.onerror = () => reject(new Error('Failed to read selected file.'));
        reader.readAsDataURL(file);
      });

      const res = await fetch('/api/parse-document', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileBase64: dataUrl,
          fileName: file.name,
          mimeType: file.type,
        }),
      });

      const parsed = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
      if (!res.ok || !parsed.text?.trim()) {
        throw new Error(parsed.error || `Could not extract text from ${file.name}.`);
      }

      if (targetField === 'referenceDocumentsText' && profile.referenceDocumentsText.trim()) {
        onUpdateProfile({
          ...profile,
          referenceDocumentsText: `${profile.referenceDocumentsText.trim()}\n\n--- ${file.name} ---\n${parsed.text.trim()}`,
        });
      } else {
        onUpdateProfile({
          ...profile,
          [targetField]: parsed.text.trim(),
        });
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Document parsing failed.');
    } finally {
      setUploadingField(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Settings and Resume Profile"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-lg flex-col border-l border-white/10 bg-[#0d1320] shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-white">Settings, Resume &amp; Context</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Automatically saved locally for instant session recall
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-slate-300 transition-colors hover:bg-white/[0.1] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Content */}
        <div className="thin-scrollbar flex-1 space-y-5 overflow-y-auto p-6">
          {uploadError && (
            <div className="flex items-start justify-between gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              <span>{uploadError}</span>
              <button
                type="button"
                onClick={() => setUploadError(null)}
                className="shrink-0 text-rose-300 hover:text-white"
              >
                ×
              </button>
            </div>
          )}

          {/* Gemini Model */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-200">
              Gemini Model
            </label>
            <div className="grid grid-cols-1 gap-2">
              {MODELS.map((option) => {
                const active = profile.model === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => onUpdateProfile({ ...profile, model: option.value })}
                    className={`rounded-xl border p-3 text-left transition-colors ${
                      active
                        ? 'border-indigo-400/50 bg-indigo-500/15'
                        : 'border-white/10 bg-[#090d16]/70 hover:border-white/20'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-semibold text-white">
                        {option.label}
                      </span>
                      {active && (
                        <span className="text-[11px] font-medium text-indigo-300">
                          Active
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-400">{option.hint}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Target Role & Target Company */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="target-role" className="block text-xs font-semibold text-slate-200">
                Target Job Role
              </label>
              <input
                id="target-role"
                type="text"
                value={profile.targetRole}
                onChange={(e) =>
                  onUpdateProfile({ ...profile, targetRole: e.target.value })
                }
                placeholder="e.g. Senior Frontend Engineer"
                className="h-10 w-full rounded-lg border border-white/10 bg-[#090d16] px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="target-company" className="block text-xs font-semibold text-slate-200">
                Target Company
              </label>
              <input
                id="target-company"
                type="text"
                value={profile.targetCompany}
                onChange={(e) =>
                  onUpdateProfile({ ...profile, targetCompany: e.target.value })
                }
                placeholder="e.g. Stripe, Google"
                className="h-10 w-full rounded-lg border border-white/10 bg-[#090d16] px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
              />
            </div>
          </div>

          {/* Language & Answer Style */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="spoken-language" className="block text-xs font-semibold text-slate-200">
                Spoken Language (52+ Supported)
              </label>
              <select
                id="spoken-language"
                value={profile.language}
                onChange={(e) =>
                  onUpdateProfile({
                    ...profile,
                    language: e.target.value as SpokenLanguage,
                  })
                }
                className="h-10 w-full rounded-lg border border-white/10 bg-[#090d16] px-3 text-sm text-slate-100 focus:border-indigo-400 focus:outline-none"
              >
                {LANGUAGES.map((lang) => (
                  <option key={lang} value={lang}>
                    {lang}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="answer-style" className="block text-xs font-semibold text-slate-200">
                Answer Style
              </label>
              <select
                id="answer-style"
                value={profile.answerStyle}
                onChange={(e) =>
                  onUpdateProfile({
                    ...profile,
                    answerStyle: e.target.value as AnswerStyle,
                  })
                }
                className="h-10 w-full rounded-lg border border-white/10 bg-[#090d16] px-3 text-sm text-slate-100 focus:border-indigo-400 focus:outline-none"
              >
                {ANSWER_STYLES.map((style) => (
                  <option key={style} value={style}>
                    {style}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Resume Textarea + PDF / DOCX / TXT / MD Upload */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="resume-text" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <FileText className="h-3.5 w-3.5 text-indigo-300" />
                <span>Resume &amp; Experience Context</span>
              </label>

              <button
                type="button"
                disabled={uploadingField !== null}
                onClick={() => resumeFileInputRef.current?.click()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/12 bg-white/[0.05] px-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.1] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {uploadingField === 'resumeText' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-300" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>{uploadingField === 'resumeText' ? 'Parsing...' : 'Upload PDF / DOCX / TXT'}</span>
              </button>

              <input
                ref={resumeFileInputRef}
                type="file"
                accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleDocumentUpload(file, 'resumeText');
                  e.target.value = '';
                }}
              />
            </div>

            <textarea
              id="resume-text"
              rows={7}
              value={profile.resumeText}
              onChange={(e) =>
                onUpdateProfile({ ...profile, resumeText: e.target.value })
              }
              placeholder="Upload PDF/DOCX or paste your resume, key projects, impact metrics, and technical skills here so every AI answer is grounded in your real experience..."
              className="thin-scrollbar w-full rounded-xl border border-white/10 bg-[#090d16] p-3.5 text-xs leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
            />
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Used to tailor live answers, STAR stories, and mock questions</span>
              <span className="font-mono tabular-nums">
                {profile.resumeText.length.toLocaleString()} chars
              </span>
            </div>
          </div>

          {/* Reference Documents & Notes */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="reference-docs" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <BookOpen className="h-3.5 w-3.5 text-emerald-300" />
                <span>Reference Documents &amp; Notes (Optional)</span>
              </label>

              <button
                type="button"
                disabled={uploadingField !== null}
                onClick={() => referenceFileInputRef.current?.click()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/12 bg-white/[0.05] px-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.1] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {uploadingField === 'referenceDocumentsText' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-300" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>{uploadingField === 'referenceDocumentsText' ? 'Parsing...' : 'Add PDF / DOCX / TXT'}</span>
              </button>

              <input
                ref={referenceFileInputRef}
                type="file"
                accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleDocumentUpload(file, 'referenceDocumentsText');
                  e.target.value = '';
                }}
              />
            </div>

            <textarea
              id="reference-docs"
              rows={4}
              value={profile.referenceDocumentsText}
              onChange={(e) =>
                onUpdateProfile({ ...profile, referenceDocumentsText: e.target.value })
              }
              placeholder="Upload architecture briefs, project deep-dives, company research, or domain cheat-sheets..."
              className="thin-scrollbar w-full rounded-xl border border-white/10 bg-[#090d16] p-3 text-xs leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
            />
          </div>

          {/* Custom Instructions */}
          <div className="space-y-1.5">
            <label htmlFor="custom-instructions" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200">
              <SlidersHorizontal className="h-3.5 w-3.5 text-amber-300" />
              <span>Custom Instructions (Optional)</span>
            </label>
            <textarea
              id="custom-instructions"
              rows={3}
              value={profile.customInstructions}
              onChange={(e) =>
                onUpdateProfile({ ...profile, customInstructions: e.target.value })
              }
              placeholder='e.g. "Keep answers under 80 words, use Desi conversational tone, always mention TypeScript/AWS latency metrics..."'
              className="thin-scrollbar w-full rounded-xl border border-white/10 bg-[#090d16] p-3 text-xs leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
            />
          </div>

          {/* Job Description */}
          <div className="space-y-1.5">
            <label htmlFor="job-description" className="block text-xs font-semibold text-slate-200">
              Target Job Description (Optional)
            </label>
            <textarea
              id="job-description"
              rows={4}
              value={profile.jobDescription}
              onChange={(e) =>
                onUpdateProfile({ ...profile, jobDescription: e.target.value })
              }
              placeholder="Paste the job requirements or tech stack from the JD so AI mirrors the exact keywords..."
              className="thin-scrollbar w-full rounded-xl border border-white/10 bg-[#090d16] p-3 text-xs leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-white/[0.08] px-6 py-4">
          <button
            type="button"
            onClick={() => onUpdateProfile(DEFAULT_PROFILE)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.08] hover:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset Defaults</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 items-center rounded-lg bg-indigo-600 px-5 text-xs font-semibold text-white transition-colors hover:bg-indigo-500"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
