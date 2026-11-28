import { useEffect, useRef } from "react";

/** The version's parsed text with the selected value's evidence highlighted via its stored offsets. */
export function EvidenceText({ text, highlight }: { text: string; highlight: { start: number; end: number } | null }) {
  const mark = useRef<HTMLElement>(null);
  useEffect(() => {
    mark.current?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [highlight?.start, highlight?.end]);

  const valid = highlight && highlight.start >= 0 && highlight.end <= text.length && highlight.start < highlight.end;
  if (!valid) return <pre className="source-text">{text}</pre>;
  return (
    <pre className="source-text">
      {text.slice(0, highlight.start)}
      <mark ref={mark}>{text.slice(highlight.start, highlight.end)}</mark>
      {text.slice(highlight.end)}
    </pre>
  );
}
