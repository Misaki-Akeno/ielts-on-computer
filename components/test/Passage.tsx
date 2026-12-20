import type { Passage as PassageData } from "@/lib/schema";

export function Passage({ passage }: { passage: PassageData }) {
  return (
    <article className="passage-body">
      <header>
        <h2>{passage.title}</h2>
        {passage.subtitle && <p className="font-semibold italic">{passage.subtitle}</p>}
      </header>
      {passage.paragraphs.map((paragraph, i) => (
        <div key={i} className="passage-para">
          {paragraph.heading && !paragraph.label && <h3>{paragraph.heading}</h3>}
          <p className="flex">
            {paragraph.label && <strong className="mr-3 shrink-0">{paragraph.label}</strong>}
            <span>
              {paragraph.heading && paragraph.label && (
                <strong className="mb-1 block">{paragraph.heading}</strong>
              )}
              {paragraph.text}
            </span>
          </p>
        </div>
      ))}
    </article>
  );
}
