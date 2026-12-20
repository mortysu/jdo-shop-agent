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
/** 运行/步骤主键在新接口中一律是 TEXT 字符串。旧预览进程可能仍返回历史数字，
 * 在接口边界统一转为字符串（不做数值解析）；新接口返回字符串时为恒等转换。 */
function idText(value) {
    return typeof value === "string" ? value : String(value ?? "");
}
function idTextOrNull(value) {
    return value === null || value === undefined ? null : idText(value);
}
function normalizeMatrix(data) {
    return {
        ...data,
        rows: data.rows.map((row) => ({
            ...row,
            recentIssueChainId: idTextOrNull(row.recentIssueChainId),
            pages: {
                home: { ...row.pages.home, observedChainId: idTextOrNull(row.pages.home.observedChainId) },
                list: { ...row.pages.list, observedChainId: idTextOrNull(row.pages.list.observedChainId) },
                detail: { ...row.pages.detail, observedChainId: idTextOrNull(row.pages.detail.observedChainId) },
            },
        })),
        ...(data.testRuns ? { testRuns: data.testRuns.map((item) => ({ ...item, chainId: idText(item.chainId) })) } : {}),
    };
}
/** 获取站点矩阵。 */
export async function fetchMatrix(filters, source) {
    const query = filtersToQuery(filters);
    query.set("source", source);
    return normalizeMatrix(await fetchJson(`/api/matrix?${query.toString()}`));
}
/** 获取站点详情与运行列表。 */
export async function fetchSiteDetail(site, source) {
    const query = new URLSearchParams({ source });
    const data = await fetchJson(`/api/sites/${encodeURIComponent(site)}?${query.toString()}`);
    return {
        ...data,
        selectedChainId: idTextOrNull(data.selectedChainId),
        runs: data.runs.map((run) => ({ ...run, chainId: idText(run.chainId) })),
    };
}
/** 获取单次运行的完整回放数据。 */
export async function fetchRun(runKey, source) {
    const query = new URLSearchParams({ source });
    const data = await fetchJson(`/api/runs/${encodeURIComponent(runKey)}?${query.toString()}`);
    return {
        ...data,
        run: {
            ...data.run,
            chainId: idText(data.run.chainId),
            history: data.run.history.map((item) => ({ ...item, chainId: idText(item.chainId) })),
        },
    };
}
/** 获取链路目录；旧库/演示数据返回 available=false 与原因，不伪造链路。 */
export async function fetchChainCatalog(source) {
    return fetchJson(`/api/chains?source=${encodeURIComponent(source)}`);
}
/** 获取指定链路的动态切片：显式传递 chain_code、站点与功能筛选（只取已归属 bound 运行）。 */
export async function fetchChainSlice(chainCode, source, filter = {}) {
    const query = new URLSearchParams({ source });
    if (filter.site)
        query.set("site", filter.site);
    if (filter.function)
        query.set("function", filter.function);
    return fetchJson(`/api/chains/${encodeURIComponent(chainCode)}?${query.toString()}`);
}
