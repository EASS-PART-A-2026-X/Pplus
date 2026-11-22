import { Fragment } from 'react';

/**
 * Text that may contain dimensions ("שקית אשפה 75×90 ס״מ"). In an RTL run the bidi algorithm
 * can render 75×90 as 90×75 — a silent w×h error (00 §3) — so every N×M is put in an LTR island.
 * Latin codes (LDPE, HD) are isolated too so neighbouring punctuation does not flip.
 */
const PATTERN = /(\d+(?:\.\d+)?\s*[×xX]\s*\d+(?:\.\d+)?|[A-Za-z][A-Za-z0-9-]*)/g;

export function BidiText({ text }: { text: string }) {
  const parts = text.split(PATTERN);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <span key={i} dir="ltr" className="tnum" style={{ unicodeBidi: 'isolate', whiteSpace: 'nowrap' }}>
            {/^\d/.test(p) ? p.replace(/\s*[xX×]\s*/, '×') : p}
          </span>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  );
}
