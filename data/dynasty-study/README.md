# 朝代脉络数据

`js/dynasty-study/`（朝代脉络视图）的唯一可编辑来源。网站运行时不读取本目录：`node scripts/build_dynasty_study.js` 校验后生成 `js/dynasty-study/data.json`，把 `data.json` 与 `style.css` 的内容指纹写进 `js/dynasty-study/index.js` 的 `ASSET_VERSIONS` 一行，并重写 [`REVIEW.md`](REVIEW.md)（覆盖表与待核清单）。

```bash
node scripts/build_dynasty_study.js           # 校验并生成
node scripts/build_dynasty_study.js --check   # 只校验；产物过期时失败
node scripts/test_dynasty_study.js            # 数据与界面行为测试（需要本机 Chrome/Chromium，可用 CHROME_BIN 指定）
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

## 约定

- **年份**：公元前为负数，没有公元 0 年。日期对象为 `{ year, precision, calendar?, shifted? }`。`precision` 取 `exact`（确年）、`approx`（约数）、`proposed`（断代工程等拟定年）或 `traditional`（只知传世次序，`year` 为 `null`）。`calendar` 记原历日；`shifted: true` 表示 `year` 是把岁末日期折算成公历后的年份，与通行年表的写法可能差一年。
- **交接顺序**：`line` 是交接所在的帝系线，通常等于 `regime`；武周这类插在别国世系中的政权，其交接事件挂在母政权的线上（`regime: "wuzhou"`, `line: "tang"`）。同一条线上的事件按文件顺序排列，`order` 从 1 连续编号，`id` 为 `<line>:<order>`。同年交接靠这个顺序区分，不靠日期排序。
- **交接性质** `kind`：`accession`（即位）、`restoration`（复位，须在同线上有此人更早的一次在位）、`proclaim`（已在位者称帝或建新国号）、`irregular`（短暂拥立、篡立、并立自立）、`regency`（摄政、称制、监国）。
- **收录口径**：`complete` 的政权，构建脚本会检查交接事件从起年连续覆盖到止年，中间缺人即失败；`selected` 只收考点君主；`span` 只画起止、不收君主。
- **年号**：`eras: null` 表示汉武帝以前、年号制度尚未出现；`[]` 表示此人未另立年号。
- **地图定位**：条目上的 `map: { year, refs }` 用题卡同一套引用（`settlement` 如 `"tang:长安"`，`milestone` 如 `"tang:626"`，`event`、`gazetteer`、`pass`）。构建时会对照 `js/map_data.js`、`js/lore_core.js`、`js/lore_detail.js` 检查引用是否存在、该年是否在地图上。没有 `map` 的条目不显示定位按钮。
- **地图时期**：`mapKey` 只在明确等同于 `DYNASTY_DATA[].key` 时填写，并立政权（辽、西夏、金、蜀汉等）不填，也不按年份推断。
- **出处**：`cite` 每项为 `{ w, loc, url?, note? }`，`w` 必须登记在 `data/sources/works.json` 或本目录的 `works.json`。`items.json` 的条目大多沿用整理稿，出处只到分期一级（`periods.json` 的 `sources`）；逐条核对过的条目才写 `cite`。
- **待核**：有争议、约数或尚未核对的地方写进 `verify`（政权、交接事件、人物上为一句话，分期上为列表），界面会照样显示出来。
