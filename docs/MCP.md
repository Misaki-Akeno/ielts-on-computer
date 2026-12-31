# Local IELTS tutor

The `ielts` MCP server provides question data, reading evidence and scoring. Your agent uses these tools to explain the reasoning in your preferred language. The server runs over stdio and can be used with the practice website stopped.

## Study workflow

Start with a question number, or find a question by a phrase in its prompt. For example, try these requests with your agent.

- “剑雅 20 Test 1 阅读第 7 题，先别看答案，告诉我定位词和可能的同义替换。”
- “我选了 FALSE，为什么答案是 NOT GIVEN？请核对全文，区分原文明确反驳和没有提及。”
- “找出剑雅 20 Test 3 听力地图题，结合图讲一下应该提前辨认哪些方位。”
- “用 review_answers 批改下面的作答，按题型统计，先讲最值得复盘的三道题。每题给出原文依据、我的选项哪里有问题、下次该注意什么。”

After submission, **Copy for agent** on the Results page copies a compact JSON object. Paste it into the agent along with the last request. Only the paper ID, question numbers and responses are copied. The button appears for sessions started with a library ID. Browser notes, highlights and the answer key stay out of this export.

## Tools

| Tool | Use |
| --- | --- |
| `list_papers` | Get exact paper IDs, optionally filtered by `type` of `reading` or `listening`. |
| `find_questions` | Supply `paperId` and optional `part`, `type` or case-insensitive prompt substring `query`. |
| `get_question` | Supply `paperId` and `n`. Ask for `revealAnswer` when checking the key, or `includeImage` for a diagram. |
| `get_passage` | Supply `paperId` and `part`. Optionally restrict to a list of 1-based paragraph `numbers`. |
| `review_answers` | Check a subset or a full paper against the installed answer key. Returns totals by type, incorrect items and normalized matches. |
| `get_active_session` | Inspect an unfinished in-progress exam from Neon and grade only completed parts (in single-part mode) or answered parts without spoiling remaining parts. |

A partial review can be supplied directly.

```json
{
  "paperId": "cambridge-20/test-1-reading",
  "answers": [
    { "n": 1, "answer": "FALSE" },
    { "n": 7, "answer": "" }
  ]
}
```

An empty answer is marked blank. Omitted questions are excluded. Linked multiple selections always count as a group. Pass comma-separated letters such as `A,C` at the first number. Only a complete 40-question paper receives an estimated band.

Keyword matches are starting points. Check the full passage for paraphrases and NOT GIVEN. For listening the server can locate a local audio file and attach a local map image. The current library has no transcripts. Listening evidence requires an agent that can access and process the recording. Imported keys and text can contain extraction errors.

## Connection

Run `npm ci` with development dependencies in the repository, then configure the client to launch Node with the absolute path to `mcp/start.mjs`. The client starts the process. No HTTP listener or model API key is required. For a new machine, run the relevant commands from the project root in PowerShell 7.

```powershell
$node = (Get-Command node.exe).Source
$entry = (Resolve-Path -LiteralPath mcp/start.mjs).Path
codex mcp add ielts -- $node $entry
agy mcp add ielts -- $node $entry
```

Use `codex mcp get ielts` and `agy mcp list` to inspect the entries. To remove them, run `codex mcp remove ielts` and `agy mcp remove ielts`. Other stdio clients can launch the same executable and entry file. Use `npm run --silent mcp` for a manual stdio process.

The tools read the same installed catalog as the website under `public/local-library`. With no installed reading papers, the bundled reading demo is available. Tools accept catalog IDs and never accept an arbitrary filesystem path. The MCP process makes no network requests and stores no attempt history. A globally registered client can access the installed papers from other workspaces. Text and images returned to the client may be sent to its model provider.
