const taskUrl = "/api/learning-tasks?source=sqlite";
const trialUrl = "/api/trials?source=sqlite";
export function trialHistory(taskId) {
    return fetchJson(trialUrl + "&taskId=" + encodeURIComponent(taskId));
}
export function startTrial(input) {
    return fetchJson(trialUrl, input);
}
export function listLearningTasks() { return fetchJson(taskUrl); }
export function getLearningTask(id) {
    return fetchJson(taskUrl + "&id=" + encodeURIComponent(id));
}
export function taskReferences(site) {
    return fetchJson(taskUrl + "&reference=" + encodeURIComponent(site));
}
export function saveLearningTask(command) {
    return fetchJson(taskUrl, command);
}
export function reviewRun(run, body) {
    return fetchJson("/api/attribution?source=sqlite&run=" + encodeURIComponent(run), body);
}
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
async function fetchJson(url, body) {
    const response = await fetch(url, body === undefined ? { headers: { Accept: "application/json" } } : {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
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
export async function fetchMatrix(filters, source) {
    const query = filtersToQuery(filters);
    query.set("source", source);
    return normalizeMatrix(await fetchJson(`/api/matrix?${query.toString()}`));
}
export async function fetchSiteDetail(site, source) {
    const query = new URLSearchParams({ source });
    const data = await fetchJson(`/api/sites/${encodeURIComponent(site)}?${query.toString()}`);
    return {
        ...data,
        selectedChainId: idTextOrNull(data.selectedChainId),
        runs: data.runs.map((run) => ({ ...run, chainId: idText(run.chainId) })),
    };
}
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
export async function fetchChainCatalog(source) {
    return fetchJson(`/api/chains?source=${encodeURIComponent(source)}`);
}
export async function fetchChainSlice(chainCode, source, filter = {}) {
    const query = new URLSearchParams({ source });
    if (filter.site)
        query.set("site", filter.site);
    if (filter.function)
        query.set("function", filter.function);
    return fetchJson(`/api/chains/${encodeURIComponent(chainCode)}?${query.toString()}`);
}
