# 阅评说与推书君接口

不需要密钥的两个刮削源（ADR 0009）。接口没有文档，以下是 2026-12-15 的实测；字段变了以实测为准，并更新这里和 `apps/server/src/free-sources.ts`。

两站都只从服务端调用，User-Agent 与 DaoSearch 相同，超时 8 秒。请求做对冲（#313）：1.5 秒、3.5 秒时还没有回应就再发一个，先回来的用，其余取消，总时长仍是 8 秒。原因是从 Workers 边缘请求阅评说时建连接偶尔丢包，单个请求按 1、2、4 秒退避，会拖过 8 秒。DaoSearch 按次扣点，不做对冲。封面下载（所有刮削源）也做对冲（#315）：1.5、4、8 秒补发，总时长 15 秒；起点的封面图床从边缘请求时同样偶尔卡住，阅评说的图床（与接口同一台服务器）首次建连实测要 6 秒。仍然下载失败时只跳过封面，其余字段照常写入、原封面保留，响应带 `coverFailed: true`，日志 `scrape cover download failed` 记下主机名与原因（`timeout`、`network`、`http_<状态码>`、`too_large`、`empty`、`not_image`、`not_https`）（#346）。响应缓存在 `scrape_cache`，键带刮削源前缀（`ypshuo:`、`tuishujun:`）：搜索 1 天，详情 7 天；「作品不存在」与出错的响应不缓存。HTTP 404 当作接口不可用，「不存在」只看响应体。不消耗点数。

两站的搜索只认书名中连续的字，搜索词多一个字（如文件名带的「补全」）就搜不到；DaoSearch 是模糊搜索。所以聚合搜索时，DaoSearch 有结果、而这两站结果为空（不是出错）时，用 DaoSearch 前两个结果的中文书名依次补搜，搜到即停；不含汉字的书名、与搜索词或彼此规范化后相同的书名跳过；补搜出错只写日志，不记为这个源失败（#344）。DaoSearch 不补搜。

## 阅评说（ypshuo）

| 接口 | 说明 |
|---|---|
| `GET https://m.ypshuo.com/api/novel/search?keyword=<词>&searchType=1&page=1` | `{code:"00", data:{page, pageAll, data:[novel]}}`；没有结果时 `data.data` 为空数组 |
| `GET https://m.ypshuo.com/api/novel/getInfo?novelId=<id>` | `{code:"00", data:novel}`；不存在时 `data` 为 null。比搜索多 `novel_category.cate_name` |

novel 的字段：`id`、`novel_name`、`author_name`、`novel_img`（常为 http 的起点或 QQ 阅读图片，换成 https 可下载）、`synopsis`、`tags`（逗号分隔）、`impression`（印象标签，可能为 null）、`word_number`、`update_status`（0 连载，1 完结）、`source`（JSON 字符串 `[{bookId, siteName, bookPage}]`）、`score`、`scorer`。书页 `https://www.ypshuo.com/novel/<id>.html`。robots.txt 允许抓取，`Crawl-delay: 5`。

## 推书君（tuishujun）

| 接口 | 说明 |
|---|---|
| `GET https://pre-api.tuishujun.com/api/searchBook?search_value=<词>&page=1&pageSize=20` | `{code:200, data:{data:[book], total}}` |
| `GET https://pre-api.tuishujun.com/api/getBookDetail?book_id=<id>` | `{code:200, data:book}`；不存在时 HTTP 200、`{code:400, message:"小说不存在"}` |

book 的字段：`book_id`、`title`、`author_nickname`、`cover`（推书君图床 https）、`info`（可能含 `&lt;br/&gt;`）、`word_number`、`process_name`（连载、完结）、`tag`（用户标签，较杂）、`second_type_name`、`third_type_name`、`source_name`（如「起点」）、`source_url`。正式域名 `api.tuishujun.com` 连不上，网站显示「站点已暂停」，所以候选链接用源站页面。
