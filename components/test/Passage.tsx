import type { Passage as PassageData } from "@/lib/schema";

export function Passage({ passage }: { passage: PassageData }) {
  return (
    <article className="passage-body">
      <header>
        <h2>{passage.title}</h2>
        {passage.subtitle && <p className="font-semibold italic">{passage.subtitle}</p>}
      </header>
      {passage.paragraphs.map((paragraph, i) => (
        <p key={i} className="flex">
          {paragraph.label && <strong className="mr-3 shrink-0">{paragraph.label}</strong>}
          <span>{paragraph.text}</span>
        </p>
      ))}
    </article>
  );
}
