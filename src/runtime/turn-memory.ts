import type { Message } from "@earendil-works/pi-ai";
import { userTextsOf } from "../harness/context.js";
import { selectionMarker } from "./study.js";

const files = "\n\n[attached files]\n";
const quote = /「[^\n]*」笔记\r?\n/;
const followUp = /^(上次|那首|之前|那段|刚才|这个|这里|它|那.*呢|what about|that one|last time)/i;

// Keep the raw selection payload with the model, never in the search terms.
export function questionOf(text: string) {
  return text.split(selectionMarker, 1)[0].split(files, 1)[0].split(quote, 1)[0].trim();
}

export function localQuery(text: string, history: Message[], song?: string) {
  const q = questionOf(text);
  const sources: string[] = [];
  const selection = text.split(selectionMarker)[1]?.split(files, 1)[0];
  if (selection) {
    try {
      const refs = JSON.parse(selection);
      if (Array.isArray(refs)) for (const ref of refs.slice(0, 4)) {
        if (typeof ref?.source === "string") sources.push(ref.source.slice(0, 120));
      }
    } catch { /* Never retrieve on raw attachment metadata. */ }
  }
  const title = song?.match(/^open song: \S+ ("(?:[^"\\]|\\.)*")/)?.[1];
  if (title) sources.push(title.slice(0, 120));
  if (!sources.length && q.length < 20 && followUp.test(q)) {
    const previous = userTextsOf(history.slice(-16)).reverse().map(questionOf)
      .find(line => line && line !== q && !followUp.test(line) && !line.startsWith("/"));
    if (previous) sources.push(previous.slice(0, 200));
  }
  return [q.slice(0, 1000), ...new Set(sources)].join(" ").trim();
}
