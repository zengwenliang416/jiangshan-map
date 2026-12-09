# data/study-geo · 学习用开放地理图层

真地图盲图练习用的自然地理图层：地形区、山脉、山峰、海域、水系河口、干湿地区与等值线、教材界线，以及农作物主产省事实。本目录是唯一可编辑来源；`js/study-geo/` 由它生成，不要手改。

## 文件

| 路径 | 内容 | 谁写 |
| :-- | :-- | :-- |
| `curation.json` | 图层定义、来源与许可、要素清单（上游 ID、中文名）、界线构造方法、预算 | 手工维护 |
| `inputs.lock.json` | 上游文件的 URL、字节数、SHA-256；CHELSA 读取的 COG 瓦片偏移与窗口数组哈希 | `fetch_study_geo.py fetch --relock` |
| `extracts/wikidata.json` | 用到的 Wikidata 条目修订号、标签、坐标（P625）、海拔（P2044）、河口（P403） | `fetch_study_geo.py refresh-wikidata` |
| `extracts/nbs.json` | 农作物主产省排序及所据统计表的 SHA-256（不含任何统计数值） | `fetch_study_geo.py refresh-nbs` |
| `layers/<layer>.geojson` | 每层一个 FeatureCollection，一行一个要素，便于审阅 | `fetch_study_geo.py derive` |

## 运行时包

`js/study-geo/index.js` 是 ES module：

```js
const { layers, sources, StudyGeoLoadError } = await import('./js/study-geo/index.js');
const fc = await layers['mountain-ranges'].load(); // 按需 fetch ./layers/mountain-ranges.json?v=<sha8>
```

- `layers[id]`：`label`、`description`、`crs`（EPSG:4326，经纬度，RFC 7946 环向）、`geometry`（允许的几何类型，`null` 表示无几何）、`visual`、`derivation`（`source` / `derived` / `schematic` / `reference`）、`schematic`、`grading`、`precisionKm`、`sources`（含许可与署名）、`featureCount`、`featureIds`、`bytes`、`gzipBytes`、`url`、`load()`。
- `load()` 每次调用都 fetch 一次，不缓存；HTTP 失败抛出 `StudyGeoLoadError`（`code: 'STUDY_GEO_LOAD_FAILED'`、`layerId`、`status`）。
- 要素 `id` 是全包唯一、不含冒号的小写短横线 slug。引用写作 `<layer-id>:<feature-id>`，如 `mountain-ranges:qinling`，在第一个冒号处拆分。
- 每个要素的 `properties`：`name`、`kind`、`schematic`、`derivation`、`grading`（`region` / `proximity` / `none`，非 `none` 时带 `toleranceKm`）、`precisionKm`、`source`（`id` 指向 `sources`，`upstreamId` 指回上游记录，Wikidata 另带 `revision`）。
- 无几何或 `schematic: true` 的要素一律 `grading.mode: 'none'`，只作示意，不作精确判分。
- 引用既有要素而不复制几何：河流 `properties.hydroRefs[]` 给出 `window.HYDRO_DATA.rivers` 的下标、名称、`appear` / `vanish` 和内容指纹 `fp`；农作物 `properties.provinceCodes` 是 `window.PROVINCE_OUTLINES` 的 `code`；界线 `properties.refs` / `anchors[].ref` 和河流 `receives` 是包内引用。
- 底图河段一旦改动，指纹不符，`--check` 失败，需重跑 `derive`。

## 图层

| id | 几何 | 派生 | 判分 | 说明 |
| :-- | :-- | :-- | :-- | :-- |
| `terrain-regions` | 面 | source | region 50 km | 四大高原、四大盆地、东北/华北平原、塔克拉玛干、毛乌素、河西走廊、半岛、海南/台湾岛、长江三峡、雅鲁藏布大峡谷 |
| `mountain-ranges` | 面或点 | source | 面 region 50 km，点 proximity 80 km | 有 Natural Earth 多边形的 17 条给面，其余 16 条给 Wikidata 代表点 |
| `peaks` | 点 | source | proximity 15 km | 珠峰、乔戈里峰、贡嘎山等高峰，五岳、佛教四大名山、黄山、庐山、武当山 |
| `seas` | 面 | source | region 50 km | 渤海、黄海、东海、南海、台湾海峡、琼州海峡、北部湾、杭州湾；只是标注区，不表示海域划界 |
| `rivers` | 点或无 | reference | 河口 proximity（30 km + 底图河端到海域的间距），出境/内流河 none | 15 条河，几何为境内河口点 |
| `climate-isolines` | 多线 | derived | none | 800/400/200 毫米年等降水量线、1 月 0 ℃ 等温线 |
| `moisture-zones` | 面 | derived | region 100 km | 湿润/半湿润/半干旱/干旱区，四区互不重叠、拼满陆地 |
| `boundary-lines` | 线或无 | schematic | none | 秦岭—淮河一线（仅引用）、三级阶梯两条界线、季风区界线、黑河—腾冲线 |
| `crop-facts` | 无 | reference | none | 2025 年粮食、夏粮、早稻、棉花产量居前的省份，配合既有省界高亮 |

## 来源与许可

| 来源 | 版本 | 许可 | 用途 |
| :-- | :-- | :-- | :-- |
| [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) | v5.1.2（`nvkelso/natural-earth-vector` 标签） | 公有领域 | 地形区、山脉面、海域、陆地掩膜、山峰交叉核对 |
| [CHELSA V2.1](https://doi.org/10.16904/envidat.228.v2.1) | 2.1，1981–2010 气候态 | CC0-1.0（EnviDat 包 `chelsa-climatologies`） | `bio12` 年降水、`tas_01` 1 月均温 |
| [Wikidata](https://www.wikidata.org/) | 逐条修订号见 `extracts/wikidata.json` | CC0-1.0 | 山峰与山脉代表点、海拔、河流河口核对、黑河/腾冲坐标 |
| 本仓库底图 `js/china_geo_data.js` | 按内容指纹引用 | 河流为公有领域数据；省界受 DataV GeoAtlas 条款约束 | 只引用，不复制几何 |
| [国家统计局](https://www.stats.gov.cn/wzgl/202302/t20230217_1912857.html) 2025 年产量公告 | 4 个公告页 | 网站服务条款：引用须注明“国家统计局网站 www.stats.gov.cn”，不是开放许可 | 只取排序；包内文字由本项目改写，统计事实来自国家统计局，不随本仓库 GPL-3.0 再许可 |
| 本项目构造 | `curation.json` | GPL-3.0 | 示意界线的折线和文字 |

署名要求与修改说明写在 `curation.json` 每个来源的 `attribution` / `modifications`，并随 `index.js` 的 `sources` 发布。CHELSA 引用：Karger, D.N. et al. (2017) *Scientific Data* 4, 170122；Karger, D.N. et al. (2021) EnviDat, doi:10.16904/envidat.228.v2.1。

## 重建与校验

```bash
node scripts/build_study_geo.js            # 校验 data/study-geo 并重新生成 js/study-geo
node scripts/build_study_geo.js --check    # 校验并在 js/study-geo 过期时失败（零依赖，无需网络）
node --test scripts/tests/study_geo.test.js

# 维护者刷新上游（需网络、Python 3.10+、numpy、shapely>=2、contourpy；缓存默认在 ~/.cache/jiangshan-study-geo）
python3 scripts/fetch_study_geo.py fetch          # 与 inputs.lock.json 不符即失败；核对后加 --relock
python3 scripts/fetch_study_geo.py refresh-wikidata
python3 scripts/fetch_study_geo.py refresh-nbs
python3 scripts/fetch_study_geo.py derive
```

`fetch` 不下载全球大文件：Natural Earth 取 4 个约 10 MB 的 GeoJSON；CHELSA 用 HTTP Range 只读覆盖 `buildBbox` 的 COG 概览瓦片（约 2 MB，而整幅栅格约 0.5 GB）。

校验项：坐标有限、在 `studyBbox` 内、小数位不超过本层 `coordDecimals`；环闭合、外环逆时针内环顺时针、无自交、多面各部分不相互包含；几何类型符合本层声明；要素 ID 唯一且为 slug；每层与每个来源的许可、署名、版本、文件齐全；要素来源属于本层来源，并能回溯到上游 ID，Wikidata 修订号与摘录一致；包内引用可解析且无环；河流指纹与底图一致；省级代码存在；无几何或示意要素不得精确判分；农作物要素除年份外不得含数字；单层与总量体积不超过 `budget`（单层 160 KB，总计 600 KB，gzip 200 KB）。

## 缺口与不能精判的部分

- **GMBA 山地多边形未纳入。** GMBA Mountain Inventory v2.0 的许可（CC BY 4.0）已核实，但下载主机 data.earthenv.org 在构建时对脚本请求返回 Cloudflare 质询（HTTP 403），且找不到可核验的镜像。因此长白山、燕山、大巴山、横断山、岷山、邛崃山、唐古拉山、冈底斯—念青唐古拉、巴颜喀拉山、罗霄山、贺兰山、巫山、雪峰山、六盘山、武陵山、台湾山脉只有 Wikidata 代表点，按 80 km 邻近判分。换成 GMBA 多边形时，要素 ID 不变。
- **教材界线只是示意。** 三级阶梯界线和季风区界线没有可再分发的原始形状，只按教材所列山脉的代表点连成折线（精度约 150–200 km）；秦岭—淮河一线只引用既有要素；黑河—腾冲线是两城之间的经纬度直线。全部不判分。
- **干湿地区用年降水近似。** 教材按降水与蒸发的对比划分，此处用年降水 800/400/200 毫米阈值，且经 0.17° 平滑；等降水量线、等温线来自 1981–2010 气候态，与教材示意线位置不完全一致，不判分。
- **温度带和气候类型未覆盖。** CHELSA 的 `gdd10` 是 10 ℃ 以上的度日（Σ(T−10)），换算成教材的 ≥10 ℃ 积温要再加 10 × `ngd10`；按 1/15° 网格算，北京约 4590、郑州约 5010，都高于教材暖温带上限 4500，会把暖温带与亚热带的分界画到秦岭—淮河以北，所以不发布。CHELSA 的 Köppen 分类（`kg0`–`kg5`）与教材气候类型体系不同，也不发布。
- **农作物只到省级排序。** 没有找到许可清楚、可再分发的作物种植分布数据；包内只有主产省排序与既有省界高亮，不代表省内分布。国家统计局公告的数值不入包。
- **其他未覆盖：** 3000 米等高线（青藏地区界线）、四大地理区域界线、湖泊、长江/黄河分段（上中下游分界点）。
- **范围：** 图层覆盖 `buildBbox`（东经 73–136°、北纬 17–54°），不裁剪也不含任何国界；前端沿用站点既有边界显示裁剪。蒙古高原、喜马拉雅等跨境要素的境外部分由前端隐藏。
