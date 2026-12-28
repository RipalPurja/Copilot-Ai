import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface CodeBlockProps {
  language: string;
  code: string;
}

function CodeBlock({ language, code }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback ignored
    }
  };

  return (
    <div className="my-4 overflow-hidden rounded-xl border border-white/10 bg-[#070b14]">
      <div className="flex items-center justify-between border-b border-white/[0.07] bg-white/[0.03] px-3.5 py-2">
        <span className="font-mono text-xs font-medium text-slate-400">
          {language || 'code'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.09] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 whitespace-nowrap shrink-0"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-400" />
              <span className="text-emerald-300">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5 text-slate-400" />
              <span>Copy Code</span>
            </>
          )}
        </button>
      </div>
      <pre className="thin-scrollbar overflow-x-auto p-4 font-mono text-[13px] leading-6 text-slate-100">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderInline(text: string): React.ReactNode[] {
  const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g);
  return tokens.map((token, idx) => {
    if (!token) return null;
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      return (
        <code
          key={idx}
          className="rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[12.5px] text-indigo-200"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      return (
        <strong key={idx} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>
      );
    }
    if (token.startsWith('*') && token.endsWith('*') && token.length >= 2) {
      return (
        <em key={idx} className="italic text-slate-200">
          {token.slice(1, -1)}
        </em>
      );
    }
    return <React.Fragment key={idx}>{token}</React.Fragment>;
  });
}

type BlockSegment =
  | { type: 'code'; language: string; content: string }
  | { type: 'text'; content: string };

function splitCodeBlocks(markdown: string): BlockSegment[] {
  const lines = markdown.split('\n');
  const segments: BlockSegment[] = [];
  let textBuf: string[] = [];
  let inCode = false;
  let codeLang = '';
  let codeBuf: string[] = [];

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!inCode && trimmed.startsWith('```')) {
      if (textBuf.length > 0) {
        segments.push({ type: 'text', content: textBuf.join('\n') });
        textBuf = [];
      }
      inCode = true;
      codeLang = trimmed.slice(3).trim();
      codeBuf = [];
      continue;
    }

    if (inCode && trimmed.startsWith('```')) {
      segments.push({
        type: 'code',
        language: codeLang,
        content: codeBuf.join('\n'),
      });
      inCode = false;
      codeLang = '';
      codeBuf = [];
      continue;
    }

    if (inCode) {
      codeBuf.push(line);
    } else {
      textBuf.push(line);
    }
  }

  if (inCode) {
    segments.push({
      type: 'code',
      language: codeLang,
      content: codeBuf.join('\n'),
    });
  } else if (textBuf.length > 0) {
    segments.push({ type: 'text', content: textBuf.join('\n') });
  }

  return segments;
}

function TextSection({ content }: { content: string }) {
  const lines = content.split('\n');
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('### ')) {
      elements.push(
        <h3 key={`h3-${i}`} className="mt-5 mb-2 text-sm font-semibold tracking-wide text-indigo-300">
          {renderInline(trimmed.slice(4))}
        </h3>
      );
      i += 1;
      continue;
    }

    if (trimmed.startsWith('## ')) {
      elements.push(
        <h2 key={`h2-${i}`} className="mt-6 mb-2.5 text-base font-semibold text-white first:mt-0">
          {renderInline(trimmed.slice(3))}
        </h2>
      );
      i += 1;
      continue;
    }

    if (trimmed.startsWith('# ')) {
      elements.push(
        <h1 key={`h1-${i}`} className="mt-6 mb-3 text-lg font-semibold text-white first:mt-0">
          {renderInline(trimmed.slice(2))}
        </h1>
      );
      i += 1;
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const listItems: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        listItems.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i += 1;
      }
      elements.push(
        <ul key={`ul-${i}`} className="my-2.5 space-y-2 pl-1">
          {listItems.map((item, idx) => (
            <li key={idx} className="flex items-start gap-2.5 text-[14.5px] leading-relaxed text-slate-200">
              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400" aria-hidden="true" />
              <span className="min-w-0 flex-1">{renderInline(item)}</span>
            </li>
          ))}
        </ul>
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const orderedItems: Array<{ num: string; text: string }> = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        const match = lines[i].trim().match(/^(\d+)\.\s+(.*)$/);
        if (match) {
          orderedItems.push({ num: match[1], text: match[2] });
        }
        i += 1;
      }
      elements.push(
        <ol key={`ol-${i}`} className="my-2.5 space-y-2 pl-1">
          {orderedItems.map((item, idx) => (
            <li key={idx} className="flex items-start gap-2.5 text-[14.5px] leading-relaxed text-slate-200">
              <span className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-emerald-400">
                {item.num}.
              </span>
              <span className="min-w-0 flex-1">{renderInline(item.text)}</span>
            </li>
          ))}
        </ol>
      );
      continue;
    }

    if (trimmed.startsWith('> ')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('> ')) {
        quoteLines.push(lines[i].trim().slice(2));
        i += 1;
      }
      elements.push(
        <blockquote
          key={`bq-${i}`}
          className="my-3 rounded-lg border border-white/10 bg-white/[0.03] px-4 py-2.5 text-[14px] leading-relaxed text-slate-300"
        >
          {renderInline(quoteLines.join(' '))}
        </blockquote>
      );
      continue;
    }

    // Paragraph grouping
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('> ') &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }

    elements.push(
      <p key={`p-${i}`} className="my-2.5 text-[14.5px] leading-7 text-slate-200 first:mt-0">
        {renderInline(paraLines.join(' '))}
      </p>
    );
  }

  return <>{elements}</>;
}

interface MarkdownRendererProps {
  content: string;
  isStreaming?: boolean;
}

export function MarkdownRenderer({ content, isStreaming }: MarkdownRendererProps) {
  const segments = splitCodeBlocks(content);

  return (
    <div className="max-w-none break-words">
      {segments.map((segment, index) =>
        segment.type === 'code' ? (
          <CodeBlock key={index} language={segment.language} code={segment.content} />
        ) : (
          <TextSection key={index} content={segment.content} />
        )
      )}
      {isStreaming && (
        <span
          className="ml-1 inline-block h-4 w-2 translate-y-0.5 rounded-xs bg-indigo-400 align-middle animate-pulse"
          aria-hidden="true"
        />
      )}
    </div>
  );
}
