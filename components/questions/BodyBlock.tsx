"use client";

import { Fragment } from "react";
import type { Body } from "@/lib/schema";
import { GapInput } from "./parts";

/**
 * Renders a body block, turning every `{{n}}` placeholder into an inline
 * answer input. This is what lets notes, tables and flow charts reuse the
 * `gap` group type instead of needing one group type each.
 */
export function BodyBlock({ body, slot }: { body: Body; slot?: (n: number) => React.ReactNode }) {
  switch (body.kind) {
    case "text":
      return (
        <div className="space-y-3">
          {body.lines.map((line, i) => (
            <p key={i} className="leading-loose">
              <Interpolated text={line} />
            </p>
          ))}
        </div>
      );

    case "list":
      return body.ordered ? (
        <ol className="list-decimal space-y-2 pl-6 leading-loose">
          {body.items.map((item, i) => (
            <li key={i}>
              <Interpolated text={item} />
            </li>
          ))}
        </ol>
      ) : (
        <ul className="list-disc space-y-2 pl-6 leading-loose">
          {body.items.map((item, i) => (
            <li key={i}>
              <Interpolated text={item} />
            </li>
          ))}
        </ul>
      );

    case "notes":
      return (
        <div className="note-body">
          {body.heading && <p className="note-heading">{body.heading}</p>}
          <ul className="note-items">
            {body.items.map((item, i) => (
              <li key={i} style={{ paddingLeft: `${item.indent * 1.5}rem` }}>
                {item.indent > 0 && <span aria-hidden className="mr-2">•</span>}
                <Interpolated text={item.text} slot={slot} />
              </li>
            ))}
          </ul>
        </div>
      );

    case "table": {
      const columns = body.rows.reduce((count, row) => Math.max(count, row.length), body.headers.length);
      const stackable = body.headers.every((header) => !/\{\{\d+\}\}/.test(header));
      return (
        <div className="answer-table-container">
          <table
            role="table"
            className={"answer-table w-full table-fixed border-collapse text-left" + (stackable ? " answer-table--stackable" : "")}
          >
            {columns > body.headers.length && <colgroup><col span={columns} /></colgroup>}
            <thead role="rowgroup">
              <tr role="row">
                {body.headers.map((h, i) => (
                  <th
                    key={i}
                    role="columnheader"
                    scope="col"
                    className="border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-2 font-bold"
                  >
                    <Interpolated text={h} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody role="rowgroup">
              {body.rows.map((row, r) => (
                <tr key={r} role="row">
                  {row.map((cell, c) => (
                    <td
                      key={c}
                      role="cell"
                      className="border border-[var(--border)] px-3 py-3 align-top leading-relaxed"
                    >
                      {stackable && body.headers[c] && (
                        <span className="answer-table__label" aria-hidden="true">
                          {body.headers[c]}
                        </span>
                      )}
                      <Interpolated text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
  }
}

/**
 * Splits text on `{{n}}` and newlines, substituting inputs and line breaks.
 * Everything else renders verbatim.
 */
function Interpolated({ text, slot }: { text: string; slot?: (n: number) => React.ReactNode }) {
  const source = slot ? text.replace(/\[(\d+)\]\s*_+/g, "{{$1}}") : text;
  const withGaps = source.split(/(\{\{\d+\}\})/g);

  return (
    <>
      {withGaps.map((chunk, i) => {
        const gap = chunk.match(/^\{\{(\d+)\}\}$/);
        if (gap && slot) return <Fragment key={i}>{slot(Number(gap[1]))}</Fragment>;
        if (gap) {
          return <GapInput key={i} n={Number(gap[1])} inline />;
        }
        // Preserve authored line breaks inside a single cell or note item.
        return (
          <Fragment key={i}>
            {chunk.split("\n").map((line, j, all) => (
              <Fragment key={j}>
                {line}
                {j < all.length - 1 && <br />}
              </Fragment>
            ))}
          </Fragment>
        );
      })}
    </>
  );
}
