# 学习模式题库（`data/study/`）

行测常识学习模式的题卡。题卡只写地图数据里没有的东西（题干、选项、答案、解析、易错点、出处），地图上的点、线、面一律引用 repo 现有数据的 id。网站不直接读取这些文件；部署用的懒加载文件由平台从这里生成，题库以本目录为唯一来源。

| 文件 | 内容 |
| --- | --- |
| `geo.json` | 地理盲图（id 前缀 `geo-`） |
| `history.json` | 历史时空，含党史（`hist-`） |
| `poetry.json` | 诗词节令（`poe-`） |
| `policy.json` | 区域政策与重大工程（`pol-`） |
| `candidates.md` | 未能核实、暂不进入题库的候选题 |

## 规则

- **只有核实过的题可做。** 每张题卡 `verified` 必须为 `true`：题干、选项、答案、解析、易错点里的每个事实，都能在 `sources` 的页面里找到。找不到出处的说法要删掉，或者整张题写进 `candidates.md`，说明缺哪一项证据。
- **用自己的话写。** 题干、解析、易错点和出处说明都用原创表述。古籍、诗文可以引原文；现代报道、科普和网页只摘取事实，确需引用的官方表述加引号、注明出自哪份文件，不整句照搬。
- **精度和争议写进 `verifyNote`。** 史书记载不一、遗址位置有争议、坐标只是示意，都写明边界；计分答案只落在没有争议的部分。
- **原创题干。** 回忆卷和题库只用来判断考点方向，不复制措辞，也不把题卡称为真题。
- **id 提交后不改。** 错题本和进度按 id 记录；删题后 id 不复用。

## 题卡字段

每个文件是题卡数组，条目的 `module` 与文件名一致。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | `<前缀>-<三位序号>`，全局唯一 |
| `module` | 是 | `geo` / `history` / `poetry` / `policy` |
| `type` | 是 | `locate` / `choice` / `order` / `match` / `card`，决定 `options` 与 `answer` 的形状 |
| `stem` | 是 | 题干；`card` 为卡片正面 |
| `options`、`answer` | 视题型 | 见下表 |
| `explanation` | 是 | 解析：结论与依据，60–150 字为宜 |
| `trap` | 是 | 易错点：常见错法以及怎么区分 |
| `examPoint` | 是 | 考点路径，至少两级，如 `地理/水文/河口与三角洲` |
| `difficulty` | 是 | 1 基础、2 中等、3 较难 |
| `map` | 否 | 地图联动；不填则只在侧栏作答 |
| `sources` | 是 | 出处，见下文 |
| `verified` | 是 | 必须为 `true` |
| `verifyNote` | 否 | 精度、口径或史实争议的边界 |
| `poem` | 否 | `{ title, author, dynasty, text }`，诗文出处写进 `sources` |
| `term` | 否 | `{ name, index, longitudeDeg }`：立春为 1、黄经 315°，此后每个节气加 15° |
| `asOf` | policy 必填 | `YYYY-MM`，事实的核对月份；超过 12 个月未复查会告警 |

| `type` | `options` | `answer` |
| --- | --- | --- |
| `choice` | 2–4 项 `{ key, text }`，文本互不相同 | 一个选项 key（单选） |
| `order` | ≥3 项 `{ key, text, sortLabel?, ref? }`；`text` 里不能出现自己的 `sortLabel` | 全部 key 的一个排列 |
| `match` | `{ left: [...], right: [...] }`，两边数量相同 | 左 key → 右 key 的双射 |
| `locate` | 不出现 | `{ coord: [经度, 纬度], label, modern?, radiusKm }` |
| `card` | 不出现 | 不出现 |

## 地图字段 `map`

`{ year?, focus?: { center, zoom }, highlight?: [...] }`。`year` 不填即当代图层（取 `prc` 的 `focusYear`），填写时须在时间轴范围内。

`highlight[]` 每项 `{ kind, ref, stops?, when?, role?, label? }`；`when` 为 `before`（作答前显示）或 `after`（默认）；`role` 为 `answer`、`context`（默认）或 `distractor`。

| `kind` | `ref` | 数据 |
| --- | --- | --- |
| `province` | 6 位区划码（数字） | `PROVINCE_OUTLINES[].code` |
| `milestone` | `<朝代>:<年>` | `DYNASTY_DATA[].milestones` |
| `event` | 地标事件 id | `PLACE_LANDMARK_EVENTS[].id` |
| `gazetteer` | 名称 | `PLACE_GAZETTEER[].name` |
| `settlement` | `<朝代>:<古名>` | `DYNASTY_DATA[].settlements`；对应多个点位的键不得引用 |
| `pass` | key | `STRATEGIC_PASSES[].key` |
| `journey`、`story` | key，可加 `stops: [下标]` | `HISTORICAL_JOURNEYS`、`PERSON_PROFILES`（`isStory`） |
| `label` | 中文名去空格 | `HYDRO_DATA.labels`，须在 `map.year` 时有效 |
| `river`、`lake` | 英文名 | `HYDRO_DATA.rivers` / `lakes`，须在 `map.year` 时有效 |
| `topic` | slug | `data/topics/featured_topics.json` |
| `point` | 不写 `ref`，写 `coord` 与 `label` | 只用于 repo 里没有的地点；坐标出处写进 `sources` |

- 所有坐标落在地图投影范围内（`js/app.js` 的 `MercatorProjector`：东经 66°–142°、北纬 14°–55°）。超出范围的地点（东南亚、中亚大部、南海诸岛南部）不填 `map`，只在侧栏作答，也不能出 `locate` 题。
- 作答前不泄题：`when: "before"` 的高亮不能是 `role: "answer"`，也不能与答案高亮引用同一要素；`locate` 题作答前不能在满分半径内画任何点，`before` 标签也不能写出答案名。
- `locate` 题的 `role: "answer"` 高亮必须落在 `answer.coord` 的满分半径内；满分半径不小于 20 公里。
- 满分半径内只能有答案本身：
  - 题卡里作答后显示的其他点状高亮，不论 `role` 是 `context`、`distractor` 还是不填，都不能落在圈内。
  - `map.year` 那一年底图上的城邑和关隘也不能落在圈内，即使题卡没有画出它们。只有两种算答案本身：`role: "answer"` 高亮按 id 引用的那个城邑（完整的 `<朝代>:<古名>`）或关隘（`key`），以及坐标与某个答案高亮解析出的坐标完全相同的点。名称不算身份：同名而坐标不同的两个点（比如地名条目“崖山”和南宋城邑“崖山”相距 29 公里）是两个地点，别名、今名、上级政区更不算。要以底图城邑为答案，就直接引用它的 `settlement` id。
  - 河流、山脉、湖泊标签和省界这类非点状背景不受此限。
- 落针题只用于能在盲图上粗定位的目标，并在 `verifyNote` 写明粗定位口径：答案点从哪来，满分半径代表多大范围，排除了哪些地点。具体的山峰、古城或设施，如果没有可靠的范围出处，也没有可区分的负例能检验满分圈，就不出落针题，改出有出处的单选，地图只作揭晓示意。满分圈会把圈内所有真实地点都判为答对，包括不在任何图层上的地点。比如珠峰 80 公里的圈里有 3 公里外的洛子峰，潮州 80 公里的圈里有福建诏安。审计看不到这类地点，只能靠题型避开。
- 圈内有别的地点时，能缩小半径把它排除在外就缩小（不低于 20 公里）。分不开时（比如相距十几公里的州城与古渡、隔江相望的两座城），改出选择题或配对题，题卡 `id` 不变。
- 地图只显示一个年份：城邑、关隘须在 `map.year` 时存在。
- 大事、地标事件、行迹和沙盘站点若不是 `map.year` 那一年的，`label` 要说清它所引用的那条记录：
  - 写出记录的地点。引用了 `stops` 的，写出每个站点的地名，古名可以只写前两个字，如“大宛”；今名要写全。引用整条路线的，写路线名。
  - 写出记录的年份，用“数字＋年”的形式，如“虎门销烟（1839年）”“第一次出使：大宛、康居、大月氏（前129—前128年）”。“762米”这样不带“年”的数字不算年份。
  - 不写记录年份以外的年份。
  - 标签里的事件只写这条记录本身说的事。地点、人物或年份对不上时，删掉这个高亮，或换成有出处支持同一事实的记录。不要把整组名称或别的年份套上去。
- 别的朝代的城邑：当代城邑标“今…”；其他城邑写出名称，并写明它所在时期以内的年份。
- 排序题选项的 `ref` 必须指向与 `sortLabel` 同年的记录。
- 新的图层引用（如地理线将提供的要素图层）要等审计脚本能对照源数据解析后才能使用；在此之前审计会拒绝未知的 `kind`，不要写占位引用。示意性、空几何或不支持判分的要素不能作 `locate` 答案。

## 出处 `sources[]`

- 书目：`{ w, loc, url, note, checked }`。`w` 为 `data/sources/works.json` 中登记的 id；维基文库链接必须是该书的卷页。
- 其他：`{ kind, title, loc, url, note, checked }`。`kind` 为 `official`（政府、部委、党史文献）、`media`（新华社、人民网等）、`primary`（未登记的古籍）、`textbook`（教材，可不填 `url`）、`encyclopedia`（百科，只作辅证或坐标出处）。`title` 写明发布日期，如 `（2024-12-12）`。
- 每条出处都要写三项核验信息：
  - `loc` 原文定位：卷次篇名、条目日期、文件章节，必要时加几个检索词，如 `卷126 河渠志一 黄河 咸丰五年六月；检索“決蘭陽銅瓦廂”`，60 字以内。
  - `note` 事实说明：用自己的话写这条出处支撑题卡里的哪些事实，80 字以内。
  - `checked` 核对日期：最后一次对照原文核对这张题卡的日期，`YYYY-MM-DD`。
- `loc`、`note`、`title` 里的引号内文字不超过 16 字；出处里不放原文摘录集。
- 每张题卡至少一条带链接的书目、`official`、`media` 或 `primary` 出处。
- policy 题卡：题干或解析写明政策、工程的年份与适用范围；`official` / `media` 出处标题必须带日期。

## 命令

```bash
node scripts/audit_study.js                      # 审计题库（有错误时退出码 1）
node scripts/audit_study.js --report             # 另列各模块考点分布
node scripts/audit_study.js --dir <目录>          # 审计同样结构的草稿目录
node scripts/tests/audit_study.test.js           # 审计规则的反例测试
NODE_USE_ENV_PROXY=1 node scripts/audit_study.js --online [id …]   # 逐个请求出处链接，只报告页面是否还能打开（不进 CI）
```

`--online` 后面写的 id 只要有一个不存在，或者所选题卡没有任何带链接的出处，就直接以退出码 1 结束，不会报告“0/0 可访问”。

`--online` 只说明链接还在，不说明页面支持题卡的说法；页面是否支持题卡，要有人按 `loc` 找到原文、对照 `note` 读过之后才能更新 `checked`。
