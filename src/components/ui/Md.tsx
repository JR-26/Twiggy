import { Fragment } from 'react';

/** Tiny, XSS-safe markdown: **bold**, line breaks, numbered and bulleted lines. */
export function Md({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <>
      {lines.map((line, i) => {
        const parts = line.split(/(\*\*[^*]+\*\*)/g).map((p, j) =>
          p.startsWith('**') && p.endsWith('**') ? (
            <strong key={j} className="font-semibold text-white">
              {p.slice(2, -2)}
            </strong>
          ) : (
            <Fragment key={j}>{p}</Fragment>
          ),
        );
        const isList = /^(\d+\.|•|-)\s/.test(line);
        return (
          <span key={i} className={isList ? 'block pl-2' : 'block min-h-[0.6em]'}>
            {parts}
          </span>
        );
      })}
    </>
  );
}

export const rupees = (n: number) => `₹${Number(n).toLocaleString('en-IN')}`;
