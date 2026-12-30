import React, { useMemo } from 'react';
import type { PluginFile } from '../data/pluginSources';

interface SyntaxHighlighterProps {
  code: string;
  language: PluginFile['language'];
  searchTerm?: string;
}

const C_KEYWORDS = new Set([
  'if', 'else', 'for', 'while', 'return', 'struct', 'typedef', 'enum', 'const',
  'static', 'extern', 'inline', 'void', 'switch', 'case', 'default', 'break',
  'sizeof', 'class', 'public', 'private', 'namespace', 'using', 'constexpr',
  'noexcept', 'alignas', 'nullptr', 'true', 'false', 'auto', 'new', 'delete',
  'volatile', 'unsigned', 'signed', 'char', 'int', 'float', 'double', 'long',
  'size_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'int8_t', 'int16_t',
  'int32_t', 'int64_t', 'static_assert', 'explicit', 'override', 'template',
]);

const SWIFT_KEYWORDS = new Set([
  'import', 'public', 'private', 'final', 'class', 'struct', 'func', 'var', 'let',
  'guard', 'if', 'else', 'return', 'try', 'catch', 'do', 'throw', 'throws', 'nil',
  'self', 'weak', 'init', 'deinit', 'true', 'false', 'in', 'where', 'for', 'as',
  'UInt32', 'Int32', 'Int', 'Double', 'Float', 'String', 'Bool', 'Void', 'OSStatus',
]);

const KOTLIN_KEYWORDS = new Set([
  'package', 'import', 'class', 'object', 'fun', 'val', 'var', 'private', 'override',
  'external', 'return', 'if', 'else', 'while', 'for', 'in', 'until', 'null', 'true',
  'false', 'try', 'catch', 'apply', 'init', 'Int', 'Long', 'Float', 'String', 'Boolean',
  'Unit', 'FloatArray', 'List', 'ByteArray',
]);

type TokenKind = 'plain' | 'comment' | 'string' | 'keyword' | 'preprocessor' | 'number';

interface Token {
  kind: TokenKind;
  text: string;
}

function getKeywordSet(lang: PluginFile['language']): Set<string> {
  if (lang === 'swift') return SWIFT_KEYWORDS;
  if (lang === 'kotlin') return KOTLIN_KEYWORDS;
  return C_KEYWORDS;
}

function tokenizeLine(line: string, lang: PluginFile['language'], inBlockComment: boolean): {
  tokens: Token[];
  inBlockComment: boolean;
} {
  const tokens: Token[] = [];
  const trimmed = line.trimStart();

  if (lang === 'ini' && trimmed.startsWith(';')) {
    return { tokens: [{ kind: 'comment', text: line }], inBlockComment: false };
  }
  if ((lang === 'makefile' || lang === 'cmake') && trimmed.startsWith('#')) {
    return { tokens: [{ kind: 'comment', text: line }], inBlockComment: false };
  }
  if (lang === 'markdown') {
    if (trimmed.startsWith('#')) {
      return { tokens: [{ kind: 'keyword', text: line }], inBlockComment: false };
    }
    if (trimmed.startsWith('```')) {
      return { tokens: [{ kind: 'preprocessor', text: line }], inBlockComment: false };
    }
    return { tokens: [{ kind: 'plain', text: line }], inBlockComment: false };
  }
  if (lang === 'xml') {
    if (trimmed.startsWith('<!--')) {
      return { tokens: [{ kind: 'comment', text: line }], inBlockComment: false };
    }
  }

  const keywords = getKeywordSet(lang);
  let i = 0;
  let blockComment = inBlockComment;

  while (i < line.length) {
    if (blockComment) {
      const end = line.indexOf('*/', i);
      if (end === -1) {
        tokens.push({ kind: 'comment', text: line.slice(i) });
        return { tokens, inBlockComment: true };
      }
      tokens.push({ kind: 'comment', text: line.slice(i, end + 2) });
      i = end + 2;
      blockComment = false;
      continue;
    }

    const ch = line[i];
    const next = line[i + 1];

    // Preprocessor directive at line start (C/C++/Swift)
    if (ch === '#' && line.slice(0, i).trim() === '' && (lang === 'c' || lang === 'cpp' || lang === 'swift')) {
      tokens.push({ kind: 'preprocessor', text: line.slice(i) });
      break;
    }

    // Line comment
    if (ch === '/' && next === '/' && lang !== 'xml') {
      tokens.push({ kind: 'comment', text: line.slice(i) });
      break;
    }

    // Block comment start
    if (ch === '/' && next === '*' && lang !== 'xml') {
      const end = line.indexOf('*/', i + 2);
      if (end === -1) {
        tokens.push({ kind: 'comment', text: line.slice(i) });
        return { tokens, inBlockComment: true };
      }
      tokens.push({ kind: 'comment', text: line.slice(i, end + 2) });
      i = end + 2;
      continue;
    }

    // String literal
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      tokens.push({ kind: 'string', text: line.slice(i, j) });
      i = j;
      continue;
    }

    // Number literal (hex or decimal)
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z_]/.test(line[i - 1]))) {
      let j = i + 1;
      while (j < line.length && /[0-9a-fA-FxXuUlL._]/.test(line[j])) j += 1;
      tokens.push({ kind: 'number', text: line.slice(i, j) });
      i = j;
      continue;
    }

    // Identifier / keyword
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j += 1;
      const word = line.slice(i, j);
      if (keywords.has(word)) {
        tokens.push({ kind: 'keyword', text: word });
      } else {
        tokens.push({ kind: 'plain', text: word });
      }
      i = j;
      continue;
    }

    // Plain character run
    tokens.push({ kind: 'plain', text: ch });
    i += 1;
  }

  return { tokens, inBlockComment: blockComment };
}

const TOKEN_CLASSES: Record<TokenKind, string> = {
  plain: 'text-[#D6DEEB]',
  comment: 'text-[#63748C] italic',
  string: 'text-[#86E1A8]',
  keyword: 'text-[#7AB8FF]',
  preprocessor: 'text-[#E5B567]',
  number: 'text-[#F09D78]',
};

export const SyntaxHighlighter: React.FC<SyntaxHighlighterProps> = ({
  code,
  language,
  searchTerm = '',
}) => {
  const tokenizedLines = useMemo(() => {
    const rawLines = code.split('\n');
    let inBlockComment = false;
    return rawLines.map((line) => {
      const result = tokenizeLine(line, language, inBlockComment);
      inBlockComment = result.inBlockComment;
      return { raw: line, tokens: result.tokens };
    });
  }, [code, language]);

  const normalizedQuery = searchTerm.trim().toLowerCase();

  return (
    <div className="overflow-x-auto bg-[#0B0F16] font-mono text-[13px] leading-[1.65]">
      <table className="w-full border-collapse">
        <tbody>
          {tokenizedLines.map((line, index) => {
            const matches =
              normalizedQuery.length > 0 && line.raw.toLowerCase().includes(normalizedQuery);
            return (
              <tr
                key={index}
                className={matches ? 'bg-[#2E8BFF]/15' : 'hover:bg-[#131A26]/70'}
              >
                <td
                  aria-hidden="true"
                  className="select-none w-[52px] pr-4 pl-4 text-right align-top text-[#475569] tabular-nums"
                >
                  {index + 1}
                </td>
                <td className="pr-6 whitespace-pre">
                  {line.tokens.length === 0 ? (
                    '\u00A0'
                  ) : (
                    line.tokens.map((tok, tIdx) => (
                      <span key={tIdx} className={TOKEN_CLASSES[tok.kind]}>
                        {tok.text}
                      </span>
                    ))
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
