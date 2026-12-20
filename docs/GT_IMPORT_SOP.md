# 雅思培训类（General Training / G 类）真题导入 SOP

本指南专门用于将 **剑桥雅思 General Training（G 类）** 真题（如剑 11–15 G 类）结构化导入 `ielts-on-computer` 模考系统，并同步至 Cloudflare R2 上线。

---

## 一、G 类与 A 类的核心格式差异

| 维度 | 学术类（Academic / A 类） | 培训类（General Training / G 类） | 系统内映射规范 |
| --- | --- | --- | --- |
| **课程 ID** | `cambridge-20` | `cambridge-15-gt` | 正则 `/^cambridge-(\d+)(-gt)?$/`，排序按册号倒序、同册 A 类在 G 类前 |
| **课程标题** | `Cambridge IELTS 20` | `Cambridge IELTS 15 (General Training)` | 显示在 Setup 下拉框与 MCP `list_papers` |
| **模块标识** | 省略或 `"module": "academic"` | **必填** `"module": "general"` | 置于 `.questions.json` 顶层，自动切换 G 类阅读换算表 |
| **阅读评分换算** | Academic Reading 表（30/40 = 7.0） | **General Training Reading 表**（30/40 = 6.0，34/40 = 7.0，40/40 = 9.0） | `lib/bandTables.ts` 自动按 `type === "reading" && module === "general"` 选用 |
| **阅读文章结构** | 3 篇长文 → `parts: [1, 2, 3]` | Section 1（2–3 篇生活短文）+ Section 2（2 篇职场短文）+ Section 3（1 篇长文）→ **通常 5 篇独立文本** | **一文一 Part**：`parts: [1, 2, 3, 4, 5]`（若某卷 Section 1 有 3 篇短文则顺延为 6 个 Part） |
| **Part 标题与导航** | `Reading Passage 1..3` → 底栏 `Part 1..3` | `Section 1 · Text 1`、`Section 1 · Text 2`、`Section 2 · Text 1`、`Section 2 · Text 2`、`Section 3` | 底栏自动缩写为 `S1-1 / S1-2 / S2-1 / S2-2 / S3`，成绩单/单题练习/复盘栏显示完整 `Section X · Text Y` |
| **段落小标题** | 多为纯段落或 `label: "A".."G"` | 常见带小标题的公告/职场指南（如 `How to claim`）及带产品/景点名的字母条目（如 `A` + `Esy Rice Cooker`） | 使用段落字段 `heading`（可选），与 `label` 可独立或组合使用 |
| **听力试题与音频** | 4 个 Part，40 题 | **同册 G 类与 A 类听力完全一致**（换算表也相同） | 若已有同册压缩良好的 `.mp3`，优先复用（避免导入 GB 级 `.wav`） |

---

## 二、标准导入流程（6 步）

### Step 1：资料核查与解压

1. 从压缩包（如 `E:\等待额外筛选\剑桥雅思15.zip`）仅提取 **真题 PDF**（忽略 `精讲*.pdf`、`__MACOSX/`、广告图片）。
2. 检查 PDF 是否含可选文本层或纯扫描图：
   ```powershell
   python -c "import pymupdf; doc=pymupdf.open('book.pdf'); print(len(doc), sum(len(p.get_text().strip())>100 for p in doc))"
   ```
3. **音频核查与规范化命名**：
   - 目标路径：`public/cambridge-<N>-gt/test-<1..4>-part-<1..4>.mp3`
   - 核查时长：若源包为无损 `.wav`（如剑 15 GT 压缩包内 1.3 GB WAV，且 Test 2 Part 2 末尾有 2.5 分钟静音），先核对同册 A 类目录（如 `E:\电子书\雅思\Cambridge-IELTS---Listening-<N>`）的 `.mp3` 内容与有效音频时长是否一致，一致则直接复用 `.mp3`。
   - **已知剑 11–15 G 类音频命名坑点**（供后续批量导入参考）：
     - **剑 11**：`IELTS11_Test{1..4}_Section{1..4}.mp3`（标准）。
     - **剑 12**：原书题号为 `Test 5`–`Test 8`（`IELTS11_IELTS 12 Test 5_01.mp3` … `Test 8_04.mp3`），导入时映射为 `test-1`–`test-4`（`5→1, 6→2, 7→3, 8→4`）。
     - **剑 13**：命名不统一且含拼写错误 `Tests2_seciton2.mp3`（`seciton`），匹配时按目录 `test1`–`test4` + 末尾数字 `1`–`4` 映射。
     - **剑 14**：按连续音轨号命名 `Track_01`–`Track_16`（Test 1: 01–04，Test 2: 05–08，Test 3: 09–12，Test 4: 13–16）。
     - **剑 15**：压缩包内为 `.wav`（1.3 GB），可直接复用 `E:\电子书\雅思\Cambridge-IELTS---Listening-15` 下的 16 个 `.mp3`（~120 MB）。

### Step 2：生成缩略图索引与定位页码

将整本 PDF 按 `5×4` 网格、缩放 `0.5` 生成 Contact Sheets（每页左上角标红 `idx <0-based>`），人工核对并记录：
1. 每套 Test 1–4 的 **Listening 页码范围**、**Reading 各文本页码范围**（确认 Section 1 含几篇短文、Section 2 含几篇职场文、Section 3 长文页码）。
2. 每套 **Answer Key 页码**（Listening 与 Reading 通常分列左右两页）。
3. 所有 **地图/图示页**（Listening Part 2 地图题或 Reading 流程图/配图）。

### Step 3：高分辨率渲染与地图裁切

1. 渲染题目/文章页为 PNG（缩放 `2.0x`），答案页为 PNG（缩放 `2.5x`）。
2. 对每一张地图页叠加 `100px` 红/蓝坐标网格图，目测确认精确外框 `(left, top, right, bottom)` 后从 `2.0x` 原图裁切并保存至：
   `public/cambridge-<N>-gt/test-<T>-listening-map.png`
3. 目视打开裁切后的 PNG，确认标题、指北针、边界字母无任何裁切，并记录精确 `width` 和 `height`。

### Step 4：G 类 JSON 转录规范（核心差异细则）

每套试卷输出至 `local-data/cambridge-<N>-gt/test-<T>-{listening,reading}.{questions,answers}.json`：

#### 1. 顶层必填字段
```json
{
  "formatVersion": 1,
  "type": "reading",
  "module": "general",
  "title": "Cambridge IELTS 15 General Training · Test 1 · Reading",
  "durationSeconds": 3600,
  "parts": [ ... ]
}
```
> 听力同样设置 `"module": "general"`、`"durationSeconds": 2040`，并配置 4 段 `audio` 数组指向 `/cambridge-<N>-gt/test-<T>-part-{1..4}.mp3`。

#### 2. G 类阅读「一文一 Part」切分规范
- **Section 1（Q1–14）**：每篇独立短文单独作为一个 Part：
  - `part: 1`, `heading: "Section 1 · Text 1"`, `instructions: "Read the text below and answer Questions 1–6."`
  - `part: 2`, `heading: "Section 1 · Text 2"`, `instructions: "Read the text below and answer Questions 7–14."`
  - *（若旧册 Section 1 有 3 篇短文，则增加 `part: 3`, `heading: "Section 1 · Text 3"`，后续顺延）*
- **Section 2（Q15–27）**：每篇职场文单独作为一个 Part：
  - `part: 3`, `heading: "Section 2 · Text 1"`, `instructions: "Read the text below and answer Questions 15–22."`
  - `part: 4`, `heading: "Section 2 · Text 2"`, `instructions: "Read the text below and answer Questions 23–27."`
- **Section 3（Q28–40）**：长阅读文章作为一个 Part：
  - `part: 5`, `heading: "Section 3"`, `instructions: "Read the text below and answer Questions 28–40."`

**为什么采用「一文一 Part」？**
- 考试与复盘时，左侧文章窗格始终精准对应右侧题目，无需跨越无关公告翻页；
- 单题练习模式与 MCP `get_passage` / 关键词证据检索只针对当前文本，不会跨文本误匹配；
- 兼容 Section 1 含 2 篇或 3 篇短文的任意组合。

#### 3. G 类文章排版字段规范（`passage.paragraphs`）
- **带小标题的普通段落**（如招聘指南、安全规范、政策说明）：
  ```json
  { "heading": "Biohazard waste", "text": "Plumbers regularly come into contact with..." }
  ```
- **带字母编号 + 名称的列表短文**（如产品测评 A–E、博物馆介绍 A–E、键盘对比 A–F）：
  ```json
  { "label": "A", "heading": "Esy Rice Cooker", "text": "This has a 1.8 litre pot and a stainless steel exterior..." }
  ```
- **段内项目符号 / 编号清单**：在 `text` 中使用 `\n• ...` 或 `\n1) ...` 换行保留（前端 `.passage-para p` 已启用 `white-space: pre-line`）。

#### 4. G 类常见题型与避坑清单
- **禁止出现纸考残留用语**：不得包含 `on your answer sheet`、`in boxes X–Y on your answer sheet`，并将印刷页码引用（如 `on page 16` / `on pages 24 and 25`）替换为 `in the text` / `in the passage`。
- **TF-NG 指令文案**：G 类短文写作 `"Do the following statements agree with the information given in the text?"`（而非 `"Reading Passage 1"`）。
- **多篇条目匹配（如 Rice cookers A–E / Museums A–E / Keyboards A–F）**：使用 `type: "matching"`、`layout: "grid"`、印刷有 `NB You may use any letter more than once` 时设 `reusable: true`。
- **句子填空（Sentence completion）**：优先使用 `body: { "kind": "list", "ordered": false, "items": ["... {{23}} ..."] }` 或 `kind: "text"`，确保每个 `{{n}}` 恰好出现一次且与 `questions` 一一对应。
- **答案键展开规则（`answers.json`）**：
  - 全部 40 题字符串键 `"1"`–`"40"` 齐全；
  - 展开所有括号可选项，例如 `(temporary) (work) platforms` → `["platforms", "temporary platforms", "work platforms", "temporary work platforms"]`；
  - 展开所有斜杠拼写/数字变体，例如 `3 / three metres / meters` → `["3 metres", "three metres", "3 meters", "three meters"]`；
  - **严格检查词数上限**：所有候选答案都必须通过该组 `limit` 检查；**不要**为单词答案额外添加 `"the <word>"`（会自动触发单测拦截）；
  - `mcq-multi` 的 `IN EITHER ORDER` 按题号拆分（如 `"21": "A", "22": "E"`）。

### Step 5：逐卷校验、注册与全量回归测试

1. 逐卷运行校验脚本（须全部返回 `OK`）：
   ```powershell
   npx tsx scripts/validate-paper.ts local-data/cambridge-<N>-gt/test-1-listening local-data/cambridge-<N>-gt/test-1-reading ...
   ```
2. 注册至本地题库目录（自动按册号倒序更新 `public/local-library/catalog.json`）：
   ```powershell
   npm run library:add -- cambridge-<N>-gt "Cambridge IELTS <N> (General Training)" local-data/cambridge-<N>-gt
   ```
3. 运行全量质量门禁：
   ```powershell
   npm test
   npm run lint
   npx tsc --noEmit
   npm run build
   ```

### Step 6：同步 Cloudflare R2 与上线验证

1. **版权合规红线**：`local-data/`、`public/local-library/`、`public/cambridge-*/` 已在 `.gitignore` 与 `.vercelignore` 中忽略，**严禁提交至 Git 或打包进 Vercel**。
2. 同步新题库 JSON、音频与地图至 R2 存储桶 `ielts-mock-library`：
   ```powershell
   npm run r2:sync
   ```
3. **上线生效**：
   - 若仅新增内容未改代码：R2 同步完成后线上（Web + MCP）即刻生效（MCP 内存缓存 TTL 60 秒）。
   - 若包含代码或文档变更：`git push origin main` 触发 `ielts-on-computer` 与 `ielts-mcp` 自动构建部署。
4. 线上抽查：调用 MCP `list_papers` 确认新 `cambridge-<N>-gt/*` 8 份试卷全部可见，抽查 `get_passage` 与 `get_question` 返回无误。
