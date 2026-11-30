// Промпты для встроенного генератора картинок Codex. Один стиль пака на все ассеты.
import type { GenEntry, Pack } from "../library/pack.ts";

export type ImageSize = "1024x1024" | "1536x1024" | "1024x1536";

export function sizeFor(entry: GenEntry): ImageSize {
  if (entry.kind === "texture" || entry.kind === "wall") return "1024x1024";
  const [w, h] = entry.footprint ?? [1, 1];
  const ratio = w / h;
  if (ratio >= 1.3) return "1536x1024";
  if (ratio <= 1 / 1.3) return "1024x1536";
  return "1024x1024";
}

// Каждая лишняя фраза — токены в каждом запуске; каждое лишнее действие Codex (перегенерация из-за размера,
// проверка файла скриптом) — ещё десятки тысяч. Поэтому правила запрещают именно их.
const TOOL_RULES =
  "Use your built-in image generation tool (the subscription image_gen tool of this session). " +
  "Do NOT use the $imagegen CLI script, OPENAI_API_KEY, any API calls, code drawing or placeholders. " +
  "Generate each image exactly once. The pixel size is only a preference: if the tool returns another size, keep that image and never regenerate because of size. " +
  "Do not open, inspect, verify, resize, convert or post-process the files: only save each generated PNG into the current directory under its file name. " +
  "Reply with the file names only. If the image tool is unavailable, reply exactly IMAGEGEN_UNAVAILABLE.";

function clean(text: string) {
  return text.replace(/['‘’]/g, "").replace(/\s+/g, " ").trim();
}

export function subjectPrompt(pack: Pack, entry: GenEntry): string {
  const style = clean(pack.spec.style.prompt);
  const avoid = clean(pack.spec.style.avoid);
  const subject = clean(entry.prompt);
  switch (entry.kind) {
    case "texture":
    case "wall":
      return [
        `Seamless tileable square texture: ${subject}.`,
        "Flat top-down view filling the entire canvas edge to edge, evenly lit with no vignette and no hotspot, no single focal object, no perspective, consistent scale everywhere.",
        "The left edge must continue seamlessly into the right edge and the top edge into the bottom edge.",
        `Style: ${style}.`,
        "No text, no logos, no frame, no border."
      ].join(" ");
    case "decal":
      return [
        `${subject}, seen from directly above.`,
        "Isolated on a fully transparent background (real alpha channel), with soft irregular edges that fade out naturally, no ground or floor around it, nothing cut off by the canvas edge.",
        `Style: ${style}.`,
        `${avoid}.`
      ].join(" ");
    default: {
      const [w, h] = entry.footprint ?? [1, 1];
      const shape = w === h ? "roughly square outline" : `outline about ${w} by ${h} in width to height proportion, ${w > h ? "longer horizontally" : "longer vertically"}`;
      return [
        `A single ${subject}, seen strictly from directly above.`,
        `One isolated object centered on the canvas with a ${shape}, filling about 90 percent of the canvas, fully visible, nothing cut off.`,
        "Fully transparent background (real alpha channel PNG), no ground, no floor tiles, no cast shadow.",
        `Style: ${style}.`,
        `${avoid}.`
      ].join(" ");
    }
  }
}

export function sheetSubjectPrompt(pack: Pack, entries: GenEntry[]): string {
  const style = clean(pack.spec.style.prompt);
  const avoid = clean(pack.spec.style.avoid);
  const corners = ["top-left", "top-right", "bottom-left", "bottom-right"];
  return [
    "A 2 by 2 sprite sheet of four separate objects on a fully transparent background, each object centered in its own quadrant",
    "and filling about 80 percent of it, with empty transparent space around it, nothing crossing the quadrant borders.",
    ...entries.map((e, i) => `${corners[i]}: ${clean(e.prompt)}${e.kind === "decal" ? " (flat floor decal with soft fading edges)" : ""}, seen strictly from directly above.`),
    `All four share one consistent style: ${style}.`,
    `${avoid}.`
  ].join(" ");
}

export interface ImageRequest {
  subject: string;
  size: ImageSize;
  fileName: string;
}

/** Одна сессия Codex на несколько картинок: системный промпт и разогрев агента оплачиваются один раз. */
// Примеры задают стиль, ракурс и масштаб; копировать их нельзя — нужен новый предмет.
const REFERENCE_RULES = "The attached images are examples only: match their art style, strictly top-down view, line weight and scale, " +
  "but draw the requested object anew and never copy or trace an example.";

export function codexBatchInstruction(images: ImageRequest[], references = 0): string {
  const rules = references ? `${TOOL_RULES} ${REFERENCE_RULES}` : TOOL_RULES;
  if (images.length === 1) {
    const [img] = images;
    return `${rules}\nImage (${img.size}) → ${img.fileName}: ${img.subject}`;
  }
  return [
    `${rules} Make ${images.length} separate images, one tool call per image, in this order:`,
    ...images.map((img, i) => `Image ${i + 1} (${img.size}) → ${img.fileName}: ${img.subject}`)
  ].join("\n");
}

export function codexInstruction(subject: string, size: ImageSize, fileName: string): string {
  return codexBatchInstruction([{ subject, size, fileName }]);
}
