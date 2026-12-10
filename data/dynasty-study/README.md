# 朝代脉络数据

`js/dynasty-study/`（朝代脉络视图）的唯一可编辑来源。网站运行时不读取本目录：`node scripts/build_dynasty_study.js` 校验后生成 `js/dynasty-study/data.json`，把 `data.json` 与 `style.css` 的内容指纹写进 `js/dynasty-study/index.js` 的 `ASSET_VERSIONS` 一行，并重写 [`REVIEW.md`](REVIEW.md)（覆盖表与待核清单）。

```bash
node scripts/build_dynasty_study.js           # 校验并生成
node scripts/build_dynasty_study.js --check   # 只校验；产物过期时失败
node scripts/test_dynasty_study.js            # 数据与界面行为测试（需要本机 Chrome/Chromium，可用 CHROME_BIN 指定）
NODE_USE_ENV_PROXY=1 node scripts/verify_dynasty_study_pages.js   # 联网核实卷页，更新 pages.json（只在本地跑）
```

## 文件

| 文件 | 内容 |
| --- | --- |
| `regimes.json` | 政权：稳定 `id`、起止、纪年口径 `calendar`、收录口径 `inclusion` / `inclusionNote`、出处 `cite` |
| `persons.json` | 人物（君主与摄政者）：稳定 `id`、本名、通称、庙号、谥号、年号、别称、事迹 |
| `successions.json` | 帝位交接事件：引用政权与人物的 id，不复制其内容 |
| `periods.json` | 分期（界面上的朝代入口）：所含政权、通行起止 `span`、可选 `mapKey`、概述、本期待核与出处 |
| `items.json` | 都城、改革、人物、战役·事件、制度、文化、典籍、成语、考点、易混等条目 |
| `works.json` | 只登记 `data/sources/works.json` 里没有的书目；同名 id 会被拒绝 |
| `reviewed.json` | 已逐一核对的帝系：核对依据，以及按顺序列出的节点（年份、本名、是否复位）。它独立于 `successions.json` 维护，构建时逐项比对 |
| `pages.json` | 由 `verify_dynasty_study_pages.js` 写入：每个维基文库卷页的 HTTP 状态、规范地址、页面标题和在页面里找到的卷名 |

## 约定

- **年份**：公元前为负数，没有公元 0 年。日期对象为 `{ year, precision, calendar?, shifted? }`。`precision` 取 `exact`（确年）、`approx`（约数）、`proposed`（断代工程等拟定年）或 `traditional`（只知传世次序，`year` 为 `null`）。`calendar` 记原历日。`year` 一律是折算年份（公元纪年），`shifted: true` 表示原历日在农历岁末、折算年份已入次年，与按农历年编排的年表（如《资治通鉴》）可能差一年。写到具体日子时一律注明儒略历（干支日按连续日推算），不写“公历”，例如唐高宗止于弘道元年十二月丁巳（儒略历683年12月27日），中宗起于同月甲子（儒略历684年1月3日）。前一任止年与后一任起年因此差一年时，两头都要写 `calendar`，构建会检查。
- **交接顺序**：`line` 是交接所在的帝系线，通常等于 `regime`；武周这类插在别国世系中的政权，其交接事件挂在母政权的线上（`regime: "wuzhou"`, `line: "tang"`）。同一条线上的事件按文件顺序排列，`order` 从 1 连续编号，`id` 为 `<line>:<order>`。同年交接靠这个顺序区分，不靠日期排序。
- **交接性质** `kind`：`accession`（即位）、`restoration`（复位，须在同线上有此人更早的一次在位）、`proclaim`（已在位者称帝或建新国号）、`irregular`（短暂拥立、篡立、并立自立）、`regency`（摄政、称制、监国）。
- **收录口径** `inclusion`：`continuous` 表示按通行年表收录，各次在位的年份首尾相接、覆盖政权起止。构建只检查年份有没有断档，查不出同一年内被漏掉的短暂在位者，所以它不等于名单已核实完整。`selected` 只收考点君主，`span` 只画起止、不收君主。
- **已核帝系**：只有列在 `reviewed.json` 的帝系（目前是唐）算逐一核对过；界面上标“已逐一核对 N 个节点”，其余标“连续收录（按通行年表，未逐一核对）”或“择要收录”“仅列起止”。
- **年号**：`eras: null` 表示汉武帝以前、年号制度尚未出现；`[]` 表示此人未另立年号。
- **地图定位**：条目上的 `map: { year, refs }` 用题卡同一套引用（`settlement` 如 `"tang:长安"`，`milestone` 如 `"tang:626"`，`event`、`gazetteer`、`pass`）。构建时会对照 `js/map_data.js`、`js/lore_core.js`、`js/lore_detail.js` 检查引用是否存在、该年是否在地图上。没有 `map` 的条目不显示定位按钮。
- **地图时期**：`mapKey` 只在明确等同于 `DYNASTY_DATA[].key` 时填写，并立政权（辽、西夏、金、蜀汉等）不填，也不按年份推断。
- **出处**：`cite` 每项为 `{ w, loc, url?, note? }`，`w` 必须登记在 `data/sources/works.json` 或本目录的 `works.json`。`items.json` 的条目大多沿用整理稿，出处只到分期一级（`periods.json` 的 `sources`）；逐条核对过的条目才写 `cite`。
- **卷页链接**：维基文库的卷页地址（`…/wiki/新唐書/卷003`）必须在 `pages.json` 里有 200 记录、规范地址就是它本身，并且页面里找到了出处所写的卷名（`loc` 中卷次之后的篇名，或分期出处标题里“·”“：”之后的篇名；标题写的是概括而不是篇名时，用 `chapter` 字段写页面上的篇名）。同一部书在 `data/sources/` 里卷页编号用 `卷003` 还是 `卷3`，本目录必须一致。这些检查都读本地文件，不联网。没有核实卷页的出处不写 `url`，界面标“卷页未核”，书名链接只作为“全书目录”单独列出。
- **待核**：有争议、约数或尚未核对的地方写进 `verify`（政权、交接事件、人物上为一句话，分期上为列表），界面会照样显示出来。
