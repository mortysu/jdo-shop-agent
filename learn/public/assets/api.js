/** 把筛选对象编码为查询参数；空值不写入 URL。 */
export function filtersToQuery(filters) {
    const query = new URLSearchParams();
    if (filters.site)
        query.set("site", filters.site);
    if (filters.category)
        query.set("category", filters.category);
    if (filters.methodType)
        query.set("methodType", filters.methodType);
    if (filters.pageStatus)
        query.set("pageStatus", filters.pageStatus);
    if (filters.since)
        query.set("since", filters.since);
    if (filters.device)
        query.set("device", filters.device);
    if (filters.layout)
        query.set("layout", filters.layout);
    return query;
}
/** 读取 JSON 响应；非 2xx 时抛出带服务端消息的错误。 */
async function fetchJson(url) {
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
        let message = `请求失败（HTTP ${response.status}）`;
        if (payload && typeof payload === "object" && "error" in payload) {
            const error = payload.error;
            if (error && typeof error.message === "string")
                message = error.message;
        }
        throw new Error(message);
    }
    return payload;
}
/** 获取站点矩阵。 */
export function fetchMatrix(filters, source) {
    const query = filtersToQuery(filters);
    query.set("source", source);
    return fetchJson(`/api/matrix?${query.toString()}`);
}
/** 获取站点详情与运行列表。 */
export function fetchSiteDetail(site, source) {
    const query = new URLSearchParams({ source });
    return fetchJson(`/api/sites/${encodeURIComponent(site)}?${query.toString()}`);
}
/** 获取单次运行的完整回放数据。 */
export function fetchRun(runKey, source) {
    const query = new URLSearchParams({ source });
    return fetchJson(`/api/runs/${encodeURIComponent(String(runKey))}?${query.toString()}`);
}
